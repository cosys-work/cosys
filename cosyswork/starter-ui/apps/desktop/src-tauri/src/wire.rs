//! WebSockets, for `packages/host-tauri`: the ones this app opens, and the ones other devices open to it.
use std::collections::HashMap;
use std::net::{IpAddr, UdpSocket};
use std::sync::Mutex;
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use tauri::ipc::{Channel, InvokeBody, InvokeResponseBody, Request};
use tauri::{AppHandle, Manager, State};
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::net::TcpListener;
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::protocol::WebSocketConfig;
use tokio_tungstenite::tungstenite::{Bytes, Message};
use tokio_tungstenite::{WebSocketStream, accept_async_with_config, connect_async_with_config};

const MAX_MESSAGE: usize = 8 * 1024 * 1024;
const MAX_WIRES: usize = 64;
const TAKE_WITHIN: Duration = Duration::from_secs(10);

/// What a page hears on a connection: a message, or null when it ends.
type Heard = Channel<InvokeResponseBody>;
type Outgoing = mpsc::Sender<Message>;

#[derive(Default)]
pub struct Wires {
    last: AtomicU32,
    open: Mutex<HashMap<u32, Outgoing>>,
    /// Connections that arrived, and wait for the page to say where it listens.
    arrived: Mutex<HashMap<u32, tokio::sync::oneshot::Sender<Heard>>>,
}

fn config() -> WebSocketConfig {
    WebSocketConfig::default().max_message_size(Some(MAX_MESSAGE)).max_frame_size(Some(MAX_MESSAGE))
}

/// Carries messages both ways until either side is done.
async fn carry<S>(app: AppHandle, id: u32, socket: WebSocketStream<S>, heard: Heard, mut outgoing: mpsc::Receiver<Message>)
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    let (mut write, mut read) = socket.split();
    loop {
        tokio::select! {
            message = read.next() => {
                let body = match message {
                    Some(Ok(Message::Binary(bytes))) => InvokeResponseBody::Raw(bytes.to_vec()),
                    Some(Ok(Message::Text(text))) => InvokeResponseBody::Json(serde_json::json!(text.as_str()).to_string()),
                    Some(Ok(Message::Close(_)) | Err(_)) | None => break,
                    Some(Ok(_)) => continue,
                };
                if heard.send(body).is_err() { break; }
            }
            message = outgoing.recv() => match message {
                Some(message) => if write.send(message).await.is_err() { break; },
                None => break,
            },
        }
    }
    let _ = write.close().await;
    app.state::<Wires>().open.lock().unwrap().remove(&id);
    let _ = heard.send(InvokeResponseBody::Json("null".into()));
}

fn begin(wires: &Wires) -> (u32, mpsc::Receiver<Message>) {
    let id = wires.last.fetch_add(1, Ordering::Relaxed) + 1;
    let (send, receive) = mpsc::channel(16);
    wires.open.lock().unwrap().insert(id, send);
    (id, receive)
}

#[tauri::command]
pub async fn wire_dial(app: AppHandle, url: String, heard: Heard) -> Result<u32, String> {
    let (socket, _) = connect_async_with_config(&url, Some(config()), true).await.map_err(|error| format!("no answer from {url}: {error}"))?;
    let (id, outgoing) = begin(&app.state::<Wires>());
    tauri::async_runtime::spawn(carry(app, id, socket, heard, outgoing));
    Ok(id)
}

/// The message is the body of the call, and the headers say where it goes and which sort it is.
#[tauri::command]
pub async fn wire_send(app: AppHandle, request: Request<'_>) -> Result<(), String> {
    let header = |name: &str| request.headers().get(name).and_then(|value| value.to_str().ok());
    let id: u32 = header("wire").and_then(|id| id.parse().ok()).ok_or("which connection?")?;
    let InvokeBody::Raw(bytes) = request.body() else { return Err("a message is bytes".into()) };
    let message = if header("kind") == Some("text") {
        Message::text(String::from_utf8(bytes.clone()).map_err(|error| error.to_string())?)
    } else {
        Message::Binary(Bytes::from(bytes.clone()))
    };
    let outgoing = app.state::<Wires>().open.lock().unwrap().get(&id).cloned().ok_or("the connection is closed")?;
    outgoing.send(message).await.map_err(|_| "the connection is closed".into())
}

#[tauri::command]
pub fn wire_close(wires: State<'_, Wires>, wire: u32) {
    wires.open.lock().unwrap().remove(&wire);
}

/// Says where the page listens to a connection that arrived.
#[tauri::command]
pub fn wire_take(wires: State<'_, Wires>, wire: u32, heard: Heard) -> Result<(), String> {
    let page = wires.arrived.lock().unwrap().remove(&wire).ok_or("the connection is closed")?;
    page.send(heard).map_err(|_| "the connection is closed".into())
}

/// Answers other devices for as long as the app runs, and gives the addresses they can reach it at.
#[tauri::command]
pub async fn wire_listen(app: AppHandle, arrived: Channel<u32>) -> Result<Vec<String>, String> {
    // The same port each time if it is free, so that addresses people already hold stay right.
    let port = app.state::<Mutex<crate::rows::Rows>>().lock().unwrap().note("port")?.and_then(|port| port.parse().ok()).unwrap_or(0);
    let listener = match TcpListener::bind(("0.0.0.0", port)).await {
        Ok(listener) => listener,
        Err(_) => TcpListener::bind(("0.0.0.0", 0)).await.map_err(|error| error.to_string())?,
    };
    let port = listener.local_addr().map_err(|error| error.to_string())?.port();
    app.state::<Mutex<crate::rows::Rows>>().lock().unwrap().keep_note("port", &port.to_string())?;
    tauri::async_runtime::spawn(async move {
        loop {
            let Ok((stream, _)) = listener.accept().await else {
                tokio::time::sleep(Duration::from_millis(100)).await;
                continue;
            };
            if app.state::<Wires>().open.lock().unwrap().len() >= MAX_WIRES { continue; }
            let (app, arrived) = (app.clone(), arrived.clone());
            tauri::async_runtime::spawn(async move {
                let greeting = accept_async_with_config(stream, Some(config()));
                let Ok(Ok(socket)) = tokio::time::timeout(TAKE_WITHIN, greeting).await else { return };
                let wires = app.state::<Wires>();
                let (id, outgoing) = begin(&wires);
                let (send, page) = tokio::sync::oneshot::channel();
                wires.arrived.lock().unwrap().insert(id, send);
                let _ = arrived.send(id);
                match tokio::time::timeout(TAKE_WITHIN, page).await {
                    Ok(Ok(heard)) => carry(app.clone(), id, socket, heard, outgoing).await,
                    _ => {
                        wires.arrived.lock().unwrap().remove(&id);
                        wires.open.lock().unwrap().remove(&id);
                    }
                }
            });
        }
    });
    Ok(own_address().map(|address| format!("ws://{address}:{port}")).into_iter().collect())
}

/// This computer's address on its network. Nothing is sent: it asks the system which way it would go.
fn own_address() -> Option<IpAddr> {
    let socket = UdpSocket::bind("0.0.0.0:0").ok()?;
    socket.connect("192.0.2.1:9").ok()?;
    let address = socket.local_addr().ok()?.ip();
    (!address.is_unspecified()).then_some(address)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::AsyncReadExt;

    /// It takes a crypto provider to get as far as the first message, and without one the app would stop here.
    #[test]
    fn a_wss_address_is_dialled_with_tls() {
        tauri::async_runtime::block_on(async {
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let url = format!("wss://localhost:{}", listener.local_addr().unwrap().port());
            let dialled = tokio::spawn(async move { connect_async_with_config(&url, Some(config()), true).await.is_err() });
            let (mut stream, _) = listener.accept().await.unwrap();
            assert_eq!(stream.read_u8().await.unwrap(), 0x16, "a TLS handshake starts with this byte");
            drop(stream);
            assert!(dialled.await.unwrap());
        });
    }
}
