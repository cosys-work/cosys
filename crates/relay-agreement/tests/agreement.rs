//! The agreement between `piroh` and `prelay`: a device whose relay URL carries its own token gets
//! through the relay to another device. One with a wrong token, or none, is refused, and the relay
//! says why.
//!
//! `PRELAY_BIN` names the `prelay` program to run:
//!
//! ```sh
//! cargo build --locked --manifest-path crates/prelay/Cargo.toml
//! PRELAY_BIN=$PWD/crates/prelay/target/debug/prelay \
//!   cargo test --locked --manifest-path crates/relay-agreement/Cargo.toml
//! ```

use std::io::{BufRead, BufReader};
use std::process::{Child, Command, Stdio};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};

use piroh::{PeerBiStream, PeerEndpoint};
use tokio::time::timeout;

const KEYS: &str = "r1=000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f";
/// Another key under the same name, and a key under a name the relay does not know.
const OTHER_KEYS: &str = "r1=1f1e1d1c1b1a191817161514131211100f0e0d0c0b0a09080706050403020100";
const RETIRED_KEYS: &str = "r0=3333333333333333333333333333333333333333333333333333333333333333";
const PATIENCE: Duration = Duration::from_secs(20);
/// How long a refused device may keep trying. The admitted one takes well under a second.
const REFUSED_AFTER: Duration = Duration::from_secs(5);

fn prelay(keys: &str) -> Command {
    let program = std::env::var("PRELAY_BIN").expect("PRELAY_BIN names the prelay program to test against");
    let mut command = Command::new(program);
    command.env("TAPP_RELAY_ACCESS_KEYS", keys).env("NO_COLOR", "1").env("RUST_LOG", "info,prelay=debug");
    command
}

struct Relay {
    process: Child,
    url: String,
    /// The word it logged for each refusal, in order.
    refusals: Arc<Mutex<Vec<String>>>,
}

impl Relay {
    /// Waits for the relay to refuse someone since `before`, and says why it did.
    async fn refusal_after(&self, before: usize) -> String {
        let start = Instant::now();
        while start.elapsed() < PATIENCE {
            if let Some(reason) = self.refusals.lock().expect("the list").get(before) {
                return reason.clone();
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        panic!("the relay refused nobody");
    }

    fn refused_so_far(&self) -> usize {
        self.refusals.lock().expect("the list").len()
    }

    /// The count once it has held still for a second. The log is read on another thread, and names
    /// no device, so a late line about the last one would be taken for the next one's.
    async fn refused_once_quiet(&self) -> usize {
        let start = Instant::now();
        let (mut count, mut since) = (self.refused_so_far(), Instant::now());
        while since.elapsed() < Duration::from_secs(1) {
            assert!(start.elapsed() < PATIENCE, "the relay goes on refusing a device that was closed");
            tokio::time::sleep(Duration::from_millis(50)).await;
            let now = self.refused_so_far();
            if now != count {
                (count, since) = (now, Instant::now());
            }
        }
        count
    }
}

impl Drop for Relay {
    fn drop(&mut self) {
        let _ = self.process.kill();
        let _ = self.process.wait();
    }
}

/// `prelay --dev` on a free port of this machine, admitting only tokens made with `KEYS`.
fn relay(name: &str) -> Relay {
    let config = std::path::Path::new(env!("CARGO_TARGET_TMPDIR")).join(format!("{name}.toml"));
    std::fs::write(&config, "http_bind_addr = \"127.0.0.1:0\"\n").expect("the config is written");
    let mut process = prelay(KEYS)
        .args(["--dev", "--config-path"])
        .arg(&config)
        .stderr(Stdio::piped())
        .spawn()
        .expect("prelay starts");
    let log = BufReader::new(process.stderr.take().expect("its log"));
    let (found, address) = mpsc::channel();
    let refusals = Arc::new(Mutex::new(Vec::new()));
    let heard = refusals.clone();
    // Reads to the end, so that the relay never waits for someone to empty its log.
    std::thread::spawn(move || {
        for line in log.lines().map_while(Result::ok) {
            eprintln!("prelay: {line}");
            if line.contains("relay access refused") {
                let reason = line.split_once("reason=").map_or("", |(_, rest)| rest);
                heard.lock().expect("the list").push(reason.trim().trim_matches('"').to_string());
            }
            if line.contains("relay listening (http)") {
                if let Some((_, rest)) = line.split_once("addr=") {
                    let _ = found.send(rest.split_whitespace().next().unwrap_or_default().to_string());
                }
            }
        }
    });
    let mut relay = Relay { process, url: String::new(), refusals };
    relay.url = format!("http://{}", address.recv_timeout(PATIENCE).expect("prelay says where it listens"));
    relay
}

/// The token `prelay --mint` prints for an endpoint: what a build holding `keys` would present.
fn mint(keys: &str, endpoint_id: &str) -> String {
    let name = &keys[..2];
    let output = prelay(keys).args(["--mint", name, endpoint_id]).output().expect("prelay runs");
    assert!(output.status.success(), "prelay mints a token");
    String::from_utf8(output.stdout).expect("text").trim().to_string()
}

async fn device(secret: u8, relay: &Relay, token: Option<&str>) -> Arc<PeerEndpoint> {
    let url = match token {
        Some(token) => format!("{}/?relay_token={token}", relay.url),
        None => relay.url.clone(),
    };
    PeerEndpoint::bind(vec![secret; 32], url).await.expect("the device binds")
}

/// The endpoint id a device with this secret has, which its token is made for. It is bound to a relay
/// that is not there, so the one under test never sees it.
async fn id_of(secret: u8) -> String {
    let device = PeerEndpoint::bind(vec![secret; 32], "http://127.0.0.1:9".into()).await.expect("the device binds");
    let id = device.endpoint_id();
    device.close().await;
    id
}

async fn read_all(stream: &PeerBiStream) -> Vec<u8> {
    let mut all = Vec::new();
    while let Some(bytes) = stream.receive(64 * 1024).await.expect("the stream reads") {
        all.extend_from_slice(&bytes);
    }
    all
}

/// Answers every connection by sending back what it is sent.
fn echo(listener: Arc<PeerEndpoint>) {
    tokio::spawn(async move {
        while let Ok(connection) = listener.accept().await {
            tokio::spawn(async move {
                let stream = connection.accept_bi().await.expect("a stream arrives");
                let heard = read_all(&stream).await;
                stream.send(heard).await.expect("the reply sends");
                stream.finish().await.expect("the reply finishes");
                tokio::time::sleep(Duration::from_secs(1)).await;
            });
        }
    });
}

async fn gets_through(from: &PeerEndpoint, to: &str) {
    let sent: Vec<u8> = (0..200_000u32).map(|i| (i % 251) as u8).collect();
    let back = timeout(PATIENCE, async {
        let connection = from.connect(to.to_string()).await.expect("the relay introduces them");
        let stream = connection.open_bi().await.expect("a stream opens");
        stream.send(sent.clone()).await.expect("it sends");
        stream.finish().await.expect("it finishes");
        read_all(&stream).await
    })
    .await
    .expect("an admitted device gets through in time");
    assert_eq!(back, sent, "every byte came back");
}

async fn is_kept_out(from: &PeerEndpoint, to: &str) {
    let dial = timeout(REFUSED_AFTER, from.connect(to.to_string())).await;
    assert!(!matches!(dial, Ok(Ok(_))), "the relay must not introduce them");
}

#[tokio::test(flavor = "multi_thread")]
async fn only_a_device_with_its_own_token_reaches_another() {
    let relay = relay("agreement");
    let listener_id = id_of(1).await;
    let dialler_id = id_of(2).await;

    let listener = device(1, &relay, Some(&mint(KEYS, &listener_id))).await;
    echo(listener.clone());

    let admitted = device(2, &relay, Some(&mint(KEYS, &dialler_id))).await;
    gets_through(&admitted, &listener_id).await;

    assert_eq!(relay.refused_so_far(), 0, "neither of them was refused");

    let other_key = mint(OTHER_KEYS, &id_of(3).await);
    let borrowed = mint(KEYS, &dialler_id);
    let retired = mint(RETIRED_KEYS, &id_of(5).await);
    for (secret, token, reason) in [
        (3, Some(other_key.as_str()), "bad-mac"),
        (4, Some(borrowed.as_str()), "bad-mac"),
        (5, Some(retired.as_str()), "unknown-key"),
        (6, Some("v1.r1.nonsense"), "malformed"),
        (7, None, "missing"),
    ] {
        let before = relay.refused_once_quiet().await;
        let refused = device(secret, &relay, token).await;
        is_kept_out(&refused, &listener_id).await;
        assert_eq!(relay.refusal_after(before).await, reason, "why device {secret} was refused");
        // A refused device goes on trying until it is closed.
        refused.close().await;
    }

    // The relay and the listener were working all along, so the refusals were refusals.
    let again = device(8, &relay, Some(&mint(KEYS, &id_of(8).await))).await;
    gets_through(&again, &listener_id).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_device_the_relay_refuses_cannot_be_reached() {
    let relay = relay("unreachable");
    let listener_id = id_of(1).await;
    let listener = device(1, &relay, Some(&mint(OTHER_KEYS, &listener_id))).await;
    echo(listener.clone());

    let dialler_id = id_of(2).await;
    let dialler = device(2, &relay, Some(&mint(KEYS, &dialler_id))).await;
    is_kept_out(&dialler, &listener_id).await;
    assert_eq!(relay.refusal_after(0).await, "bad-mac", "it was the listener that was refused");
}

/// The other tests take their tokens from `prelay`, so they would not notice it changing how one is
/// made. Apps make theirs with `relayAccessToken` in `@cosys/peer`, whose tests hold this same token.
#[test]
fn prelay_makes_the_token_that_cosys_peer_makes() {
    let endpoint_id = "abababababababababababababababababababababababababababababababab";
    let token = "v1.r1.dec06698cbbe702619d4b02917816e73024f29ba07a6dd4d966467e608b58ba2";
    assert_eq!(mint(KEYS, endpoint_id), token);
}
