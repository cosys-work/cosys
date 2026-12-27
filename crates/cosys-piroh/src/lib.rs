//! `piroh` for Node, Bun and Deno: the endpoint, its connections and their streams, one method for
//! each of `piroh`'s own and nothing decided here. `@cosys/piroh` gives them the shape
//! `@cosys/peer`'s `createIrohTransport` takes.

use std::sync::Arc;

use napi::bindgen_prelude::Uint8Array;
use napi_derive::napi;

fn bad(why: impl std::fmt::Display) -> napi::Error {
    napi::Error::from_reason(why.to_string())
}

/// One bound endpoint. It reaches the relay it was given and the peers that relay introduces.
#[napi]
pub struct Endpoint(Arc<piroh::PeerEndpoint>);

/// Binds with a 32-byte secret key, at one relay.
#[napi]
pub async fn bind(secret_key: Uint8Array, relay_url: String) -> napi::Result<Endpoint> {
    piroh::PeerEndpoint::bind(secret_key.to_vec(), relay_url).await.map(Endpoint).map_err(bad)
}

#[napi]
impl Endpoint {
    /// This endpoint's public key, lowercase hex.
    #[napi]
    pub fn endpoint_id(&self) -> String {
        self.0.endpoint_id()
    }

    /// Dials a peer by its endpoint id.
    #[napi]
    pub async fn connect(&self, node_id: String) -> napi::Result<Connection> {
        self.0.connect(node_id).await.map(Connection).map_err(bad)
    }

    /// Waits for one incoming connection. Fails once the endpoint is closed.
    #[napi]
    pub async fn accept(&self) -> napi::Result<Connection> {
        self.0.accept().await.map(Connection).map_err(bad)
    }

    #[napi]
    pub async fn close(&self) {
        self.0.close().await;
    }
}

/// One connection to a peer whose key TLS checked.
#[napi]
pub struct Connection(Arc<piroh::PeerConnection>);

#[napi]
impl Connection {
    /// `direct` or `relay`, as it is now.
    #[napi]
    pub fn path(&self) -> String {
        self.0.path()
    }

    /// The peer's endpoint id, lowercase hex.
    #[napi]
    pub fn remote_endpoint_id(&self) -> String {
        self.0.remote_endpoint_id()
    }

    /// Refuses the peer: closes at once, whatever is still on its way.
    #[napi]
    pub fn close(&self) {
        self.0.close();
    }

    #[napi]
    pub async fn open_bi(&self) -> napi::Result<BiStream> {
        self.0.open_bi().await.map(BiStream).map_err(bad)
    }

    #[napi]
    pub async fn accept_bi(&self) -> napi::Result<BiStream> {
        self.0.accept_bi().await.map(BiStream).map_err(bad)
    }
}

/// One stream, both ways. Each side says when it has finished sending.
#[napi]
pub struct BiStream(Arc<piroh::PeerBiStream>);

#[napi]
impl BiStream {
    #[napi]
    pub async fn send(&self, bytes: Uint8Array) -> napi::Result<()> {
        self.0.send(bytes.to_vec()).await.map_err(bad)
    }

    /// Up to `max` bytes, or null once the peer has finished.
    #[napi]
    pub async fn receive(&self, max: u32) -> napi::Result<Option<Uint8Array>> {
        self.0.receive(max).await.map(|read| read.map(Uint8Array::new)).map_err(bad)
    }

    #[napi]
    pub async fn finish(&self) -> napi::Result<()> {
        self.0.finish().await.map_err(bad)
    }

    #[napi]
    pub async fn close(&self) {
        self.0.close().await;
    }
}
