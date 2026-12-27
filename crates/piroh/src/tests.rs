//! Host tests for the direct transport's native half.
//!
//! Two kinds. The first needs nothing: the resolver's one-name rule, and a round trip between
//! two endpoints through an **in-process relay** (`iroh::test_utils`, a dev-dependency), so the
//! claim "two phones can open a stream and half-close it through our relay" is checked on every
//! `cargo test` rather than only on a handset.
//!
//! The second is the same round trip through a real `iroh-relay` process, which is what
//! `packages/peer/server/dev-relay.sh` brings up. It is skipped when `TAPP_DEV_RELAY_URL` is not
//! set, and says so on stderr rather than passing quietly.

use std::sync::Arc;
use std::time::Duration;

use iroh::dns::Resolver;
use iroh::tls::CaTlsConfig;
use iroh::{RelayMap, RelayUrl, SecretKey};

use super::{endpoint_builder, relay_access, relay_map, PeerBiStream, PeerEndpoint, RelayOnlyResolver};

fn relay(url: &str) -> RelayUrl {
    url.parse().expect("a relay url")
}

#[tokio::test]
async fn the_resolver_answers_for_the_relay_and_refuses_every_other_name() {
    let resolver = RelayOnlyResolver::for_relay(&relay("http://localhost:3340"));

    let found: Vec<_> = resolver.lookup_ipv4("localhost".into()).await.expect("the relay resolves").collect();
    assert!(!found.is_empty(), "localhost should resolve to something");
    // Case and a trailing dot are the same name.
    assert!(resolver.lookup_ipv4("LocalHost.".into()).await.is_ok());

    for other in ["somewhere-else.invalid", "dns.google", "cloudflare-dns.com", "iroh.link"] {
        assert!(resolver.lookup_ipv4(other.into()).await.is_err(), "{other} must not resolve");
        assert!(resolver.lookup_ipv6(other.into()).await.is_err(), "{other} must not resolve");
    }
    assert!(resolver.lookup_txt("localhost".into()).await.is_err(), "no TXT lookups at all");
}

#[tokio::test]
async fn an_ip_literal_relay_resolves_nothing() {
    let resolver = RelayOnlyResolver::for_relay(&relay("http://127.0.0.1:3340"));
    assert!(resolver.lookup_ipv4("localhost".into()).await.is_err());
}

#[tokio::test]
async fn bind_refuses_a_key_that_is_not_32_bytes() {
    let result = PeerEndpoint::bind(vec![7u8; 31], "http://127.0.0.1:3340".into()).await;
    assert!(matches!(result, Err(super::PeerError::BadKey { .. })));
}

async fn bound(secret: [u8; 32], url: &RelayUrl, map: RelayMap, trust_any_cert: bool) -> Arc<PeerEndpoint> {
    let mut builder = endpoint_builder(SecretKey::from_bytes(&secret), url, map);
    if trust_any_cert {
        // The in-process relay's certificate is self-signed. Test-only, and only reachable here.
        builder = builder.ca_tls_config(CaTlsConfig::insecure_skip_verify());
    }
    let endpoint = builder.bind().await.expect("the endpoint binds");
    Arc::new(PeerEndpoint { endpoint, relay: url.clone() })
}

async fn drain(stream: &PeerBiStream) -> Vec<u8> {
    let mut all = Vec::new();
    while let Some(bytes) = stream.receive(64 * 1024).await.expect("the stream reads") {
        all.extend_from_slice(&bytes);
    }
    all
}

/// Dial, open a stream, send both ways, half-close both ways: `transport.ts`'s contract.
async fn round_trip(dialler: Arc<PeerEndpoint>, listener: Arc<PeerEndpoint>) {
    let listener_id = listener.endpoint_id();
    let dialler_id = dialler.endpoint_id();
    assert_eq!(listener_id.len(), 64, "an endpoint id is 32 bytes of lowercase hex");

    let answering = {
        let listener = listener.clone();
        tokio::spawn(async move {
            let connection = listener.accept().await.expect("a connection arrives");
            let remote = connection.remote_endpoint_id();
            let stream = connection.accept_bi().await.expect("a stream arrives");
            let heard = drain(&stream).await;
            stream.send(b"and back".to_vec()).await.expect("the reply sends");
            stream.finish().await.expect("the reply finishes");
            // Hold the connection until the dialler has read the reply.
            tokio::time::sleep(Duration::from_millis(200)).await;
            (remote, heard)
        })
    };

    let connection = dialler.connect(listener_id.clone()).await.expect("the dial is answered");
    assert_eq!(connection.remote_endpoint_id(), listener_id, "TLS authenticated the key that was dialled");
    let stream = connection.open_bi().await.expect("a stream opens");
    let payload: Vec<u8> = (0..200_000u32).map(|i| (i % 251) as u8).collect();
    stream.send(payload.clone()).await.expect("the payload sends");
    stream.finish().await.expect("the payload finishes");
    let reply = drain(&stream).await;
    assert_eq!(reply, b"and back");
    assert!(["direct", "relay"].contains(&connection.path().as_str()));

    let (remote, heard) = tokio::time::timeout(Duration::from_secs(20), answering)
        .await
        .expect("the listener finishes")
        .expect("the listener did not panic");
    assert_eq!(remote, dialler_id, "the listener sees the dialler's key, not a guess");
    assert_eq!(heard, payload, "every byte, in order, and then the end");

    dialler.close().await;
    listener.close().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn two_endpoints_round_trip_through_an_in_process_relay() {
    let (map, url, _server) = iroh::test_utils::run_relay_server().await.expect("the test relay starts");
    let dialler = bound([1u8; 32], &url, map.clone(), true).await;
    let listener = bound([2u8; 32], &url, map, true).await;
    tokio::time::timeout(Duration::from_secs(30), round_trip(dialler, listener))
        .await
        .expect("the round trip finishes within thirty seconds");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_refused_connection_ends_the_diallers_read_rather_than_hanging_it() {
    let (map, url, _server) = iroh::test_utils::run_relay_server().await.expect("the test relay starts");
    let dialler = bound([5u8; 32], &url, map.clone(), true).await;
    let listener = bound([6u8; 32], &url, map, true).await;

    let refusing = {
        let listener = listener.clone();
        tokio::spawn(async move {
            let connection = listener.accept().await.expect("a connection arrives");
            connection.close();
        })
    };

    let connection = dialler.connect(listener.endpoint_id()).await.expect("the dial is answered");
    let stream = connection.open_bi().await.expect("a stream opens");
    // The send may or may not land before the close; the read is what must not hang.
    let _ = stream.send(b"hello".to_vec()).await;
    let read = tokio::time::timeout(Duration::from_secs(10), stream.receive(1024))
        .await
        .expect("the read ends within ten seconds");
    assert!(read.is_err(), "a refused connection is an error, not an empty stream");
    refusing.await.expect("the listener did not panic");

    dialler.close().await;
    listener.close().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn two_endpoints_round_trip_through_the_dev_relay() {
    let Ok(url) = std::env::var("TAPP_DEV_RELAY_URL") else {
        eprintln!(
            "SKIPPED two_endpoints_round_trip_through_the_dev_relay: TAPP_DEV_RELAY_URL is not set.\n\
             Bring a relay up with packages/peer/server/dev-relay.sh and export the URL it prints."
        );
        return;
    };
    // A gated relay (`packages/peer-relay`, 2026-09-27) wants each endpoint's own token. With
    // `TAPP_DEV_RELAY_ACCESS_KEY=<kid>=<64 hex>` set, each side derives it the way the app does
    // and hands it over on the URL, which is the app's path end to end.
    let access = std::env::var("TAPP_DEV_RELAY_ACCESS_KEY").ok();
    let url_for = |secret: [u8; 32]| match &access {
        None => url.clone(),
        Some(entry) => {
            let id = SecretKey::from_bytes(&secret).public().to_string();
            let sep = if url.contains('?') { '&' } else { '?' };
            format!("{url}{sep}relay_token={}", dev_relay_token(entry, &id))
        }
    };
    // The same constructor the app calls, so this is the shipping endpoint and not a test one.
    let dialler = PeerEndpoint::bind(vec![3u8; 32], url_for([3u8; 32])).await.expect("binds");
    let listener = PeerEndpoint::bind(vec![4u8; 32], url_for([4u8; 32])).await.expect("binds");
    tokio::time::timeout(Duration::from_secs(30), round_trip(dialler, listener))
        .await
        .expect("the round trip finishes within thirty seconds");
}

// ── Relay access (ADR-15 §9 step 3, amended 2026-09-27) ──────────────────────────────────────

/// The app's derivation (`packages/peer/src/relay-access.ts`), for the dev-relay test only.
fn dev_relay_token(entry: &str, endpoint_id: &str) -> String {
    let (kid, hex) = entry.split_once('=').expect("TAPP_DEV_RELAY_ACCESS_KEY is kid=<64 hex>");
    let key: Vec<u8> = (0..hex.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).expect("hex"))
        .collect();
    let key = ring::hmac::Key::new(ring::hmac::HMAC_SHA256, &key);
    let tag = ring::hmac::sign(&key, format!("tapp-relay-access/v1\n{endpoint_id}\n{kid}").as_bytes());
    let mac: String = tag.as_ref().iter().map(|b| format!("{b:02x}")).collect();
    format!("v1.{kid}.{mac}")
}

#[test]
fn the_dev_relay_token_is_the_shared_vector() {
    assert_eq!(
        dev_relay_token(
            "r1=000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f",
            &"ab".repeat(32)
        ),
        "v1.r1.dec06698cbbe702619d4b02917816e73024f29ba07a6dd4d966467e608b58ba2"
    );
}

#[test]
fn a_relay_url_with_no_token_is_dialled_as_it_came() {
    let (url, token) = relay_access("https://relay.example.test:8443").expect("parses");
    assert_eq!(url.to_string(), "https://relay.example.test:8443/");
    assert_eq!(token, None);
}

#[test]
fn the_token_is_split_off_the_url_and_other_parameters_are_kept() {
    let (url, token) = relay_access("https://relay.example.test/?relay_token=v1.r1.abc").expect("parses");
    assert_eq!(url.to_string(), "https://relay.example.test/", "the dialled URL carries no token");
    assert_eq!(token.as_deref(), Some("v1.r1.abc"));

    let (url, token) = relay_access("http://127.0.0.1:3340/?a=1&relay_token=v1.r1.abc&b=2").expect("parses");
    assert_eq!(url.to_string(), "http://127.0.0.1:3340/?a=1&b=2");
    assert_eq!(token.as_deref(), Some("v1.r1.abc"));
}

#[test]
fn an_empty_token_is_no_token() {
    let (url, token) = relay_access("https://relay.example.test/?relay_token=").expect("parses");
    assert_eq!(url.to_string(), "https://relay.example.test/");
    assert_eq!(token, None);
}

#[test]
fn a_url_that_is_not_one_is_a_bind_error() {
    assert!(matches!(relay_access("not a url"), Err(super::PeerError::Bind { .. })));
}

/// A relay that admits one token and remembers what every connection presented.
#[derive(Debug)]
struct OneToken {
    token: &'static str,
    seen: std::sync::Mutex<Vec<(Option<String>, Option<String>)>>,
}

impl iroh_relay::server::AccessControl for OneToken {
    async fn on_connect(&self, request: &iroh_relay::server::ClientRequest) -> iroh_relay::server::Access {
        let presented = request.auth_token();
        let query = request.uri().query().map(str::to_string);
        self.seen.lock().expect("not poisoned").push((presented.clone(), query));
        if presented.as_deref() == Some(self.token) {
            iroh_relay::server::Access::Allow
        } else {
            iroh_relay::server::Access::Deny { reason: None }
        }
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_gated_relay_admits_the_token_and_refuses_everyone_else() {
    const TOKEN: &str = "v1.r1.0123456789abcdef";
    let access = Arc::new(OneToken { token: TOKEN, seen: Default::default() });
    let (_map, url, _server) = iroh::test_utils::run_relay_server_with_access(false, access.clone())
        .await
        .expect("the test relay starts");

    // The URL the app hands the crate, token and all.
    let (dial, token) = relay_access(&format!("{url}?relay_token={TOKEN}")).expect("parses");
    assert_eq!(dial, url, "the URL dialled is the relay's own");

    let admitted = bound([7u8; 32], &dial, relay_map(&dial, token), true).await;
    tokio::time::timeout(Duration::from_secs(10), admitted.endpoint.online())
        .await
        .expect("an endpoint presenting the token comes online");

    let wrong = bound([8u8; 32], &url, relay_map(&url, Some("v1.r1.wrong".into())), true).await;
    let stranger = bound([9u8; 32], &url, relay_map(&url, None), true).await;
    for refused in [&wrong, &stranger] {
        assert!(
            tokio::time::timeout(Duration::from_secs(3), refused.endpoint.online()).await.is_err(),
            "an endpoint without the token never reaches the relay"
        );
    }

    let seen = access.seen.lock().expect("not poisoned").clone();
    assert!(seen.iter().any(|(token, _)| token.as_deref() == Some(TOKEN)), "the token arrived as a header");
    assert!(
        seen.iter().all(|(_, query)| query.as_deref().is_none_or(|q| !q.contains("relay_token"))),
        "the token never travels in the URL: {seen:?}"
    );

    admitted.close().await;
    wrong.close().await;
    stranger.close().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn two_endpoints_with_the_token_round_trip_through_a_gated_relay() {
    const TOKEN: &str = "v1.r1.fedcba9876543210";
    let access = Arc::new(OneToken { token: TOKEN, seen: Default::default() });
    let (_map, url, _server) = iroh::test_utils::run_relay_server_with_access(false, access)
        .await
        .expect("the test relay starts");
    let dialler = bound([10u8; 32], &url, relay_map(&url, Some(TOKEN.into())), true).await;
    let listener = bound([11u8; 32], &url, relay_map(&url, Some(TOKEN.into())), true).await;
    tokio::time::timeout(Duration::from_secs(30), round_trip(dialler, listener))
        .await
        .expect("the round trip finishes within thirty seconds");
}
