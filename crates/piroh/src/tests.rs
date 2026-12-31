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

use super::{dial_target, endpoint_builder, relay_access, relay_config, relay_list, rest, Relays, PeerBiStream, PeerEndpoint, RelayOnlyResolver};

fn some(urls: &[RelayUrl]) -> Relays {
    Relays::new(urls.iter().map(|url| (url.clone(), None)).collect())
}

fn relay_map(url: &RelayUrl, token: Option<String>) -> RelayMap {
    RelayMap::from(relay_config(url, token))
}

fn relay(url: &str) -> RelayUrl {
    url.parse().expect("a relay url")
}

#[tokio::test]
async fn the_resolver_answers_for_the_relay_and_refuses_every_other_name() {
    let resolver = RelayOnlyResolver { relays: some(&[relay("http://localhost:3340")]) };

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
    let resolver = RelayOnlyResolver { relays: some(&[relay("http://127.0.0.1:3340")]) };
    assert!(resolver.lookup_ipv4("localhost".into()).await.is_err());
}

#[tokio::test]
async fn bind_refuses_a_key_that_is_not_32_bytes() {
    let result = PeerEndpoint::bind(vec![7u8; 31], "http://127.0.0.1:3340".into()).await;
    assert!(matches!(result, Err(super::PeerError::BadKey { .. })));
}

async fn bound(secret: [u8; 32], url: &RelayUrl, map: RelayMap, trust_any_cert: bool) -> Arc<PeerEndpoint> {
    let relays = some(&[url.clone()]);
    let mut builder = endpoint_builder(SecretKey::from_bytes(&secret), &relays, map);
    if trust_any_cert {
        // The in-process relay's certificate is self-signed. Test-only, and only reachable here.
        builder = builder.ca_tls_config(CaTlsConfig::insecure_skip_verify());
    }
    let endpoint = builder.bind().await.expect("the endpoint binds");
    let _resting = rest::watch(&endpoint, relays.clone(), rest::REST);
    Arc::new(PeerEndpoint { endpoint, relays, _resting })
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
    let target = listener.endpoint_id();
    round_trip_to(dialler, listener, target).await;
}

/// The same, dialling `target`. Gives the path it took.
async fn round_trip_to(dialler: Arc<PeerEndpoint>, listener: Arc<PeerEndpoint>, target: String) -> String {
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

    let connection = dialler.connect(target).await.expect("the dial is answered");
    assert_eq!(connection.remote_endpoint_id(), listener_id, "TLS authenticated the key that was dialled");
    let stream = connection.open_bi().await.expect("a stream opens");
    let payload: Vec<u8> = (0..200_000u32).map(|i| (i % 251) as u8).collect();
    stream.send(payload.clone()).await.expect("the payload sends");
    stream.finish().await.expect("the payload finishes");
    let reply = drain(&stream).await;
    assert_eq!(reply, b"and back");
    let path = connection.path();
    assert!(["direct", "relay"].contains(&path.as_str()));

    let (remote, heard) = tokio::time::timeout(Duration::from_secs(20), answering)
        .await
        .expect("the listener finishes")
        .expect("the listener did not panic");
    assert_eq!(remote, dialler_id, "the listener sees the dialler's key, not a guess");
    assert_eq!(heard, payload, "every byte, in order, and then the end");

    dialler.close().await;
    listener.close().await;
    path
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

// ── No relay ─────────────────────────────────────────────────────────────────────────────────

/// `<id>/<addresses>`, once the endpoint knows its addresses.
async fn target_of(endpoint: &PeerEndpoint) -> String {
    for _ in 0..100 {
        let addresses = endpoint.bound_addresses();
        if !addresses.is_empty() {
            return format!("{}/{}", endpoint.endpoint_id(), addresses.join(","));
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("the endpoint never learned an address of its own");
}

#[tokio::test(flavor = "multi_thread")]
async fn two_endpoints_with_no_relay_round_trip_at_the_addresses_named() {
    let dialler = PeerEndpoint::bind(vec![12u8; 32], String::new()).await.expect("binds with no relay");
    let listener = PeerEndpoint::bind(vec![13u8; 32], "  ".into()).await.expect("binds with no relay");
    let target = target_of(&listener).await;
    let path = tokio::time::timeout(Duration::from_secs(30), round_trip_to(dialler, listener, target))
        .await
        .expect("the round trip finishes within thirty seconds");
    assert_eq!(path, "direct");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_relay_that_is_down_does_not_keep_two_devices_on_one_network_apart() {
    let down = "http://127.0.0.1:9";
    let dialler = PeerEndpoint::bind(vec![14u8; 32], down.into()).await.expect("binds");
    let listener = PeerEndpoint::bind(vec![15u8; 32], down.into()).await.expect("binds");
    let target = target_of(&listener).await;
    let path = tokio::time::timeout(Duration::from_secs(30), round_trip_to(dialler, listener, target))
        .await
        .expect("the round trip finishes within thirty seconds");
    assert_eq!(path, "direct");
}

#[tokio::test(flavor = "multi_thread")]
async fn with_no_relay_an_id_alone_is_refused_at_once() {
    let endpoint = PeerEndpoint::bind(vec![16u8; 32], String::new()).await.expect("binds with no relay");
    let peer = SecretKey::from_bytes(&[17u8; 32]).public().to_string();
    let refused = tokio::time::timeout(Duration::from_secs(1), endpoint.connect(peer)).await.expect("at once");
    assert!(matches!(refused, Err(super::PeerError::Connect { .. })));
    endpoint.close().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn an_address_that_answers_with_another_key_is_not_the_peer() {
    let dialler = PeerEndpoint::bind(vec![18u8; 32], String::new()).await.expect("binds");
    let impostor = PeerEndpoint::bind(vec![19u8; 32], String::new()).await.expect("binds");
    let (_, addresses) = target_of(&impostor).await.split_once('/').map(|(a, b)| (a.to_string(), b.to_string())).unwrap();
    let wanted = SecretKey::from_bytes(&[20u8; 32]).public().to_string();
    let accepting = {
        let impostor = impostor.clone();
        tokio::spawn(async move { impostor.accept().await.is_ok() })
    };
    let dialled = tokio::time::timeout(Duration::from_secs(5), dialler.connect(format!("{wanted}/{addresses}"))).await;
    assert!(!matches!(dialled, Ok(Ok(_))), "TLS must not accept another key at that address");
    accepting.abort();
    dialler.close().await;
    impostor.close().await;
}

#[tokio::test]
async fn with_no_relay_no_name_is_resolved() {
    let resolver = RelayOnlyResolver { relays: some(&[]) };
    for name in ["localhost", "", "dns.google"] {
        assert!(resolver.lookup_ipv4(name.into()).await.is_err(), "{name} must not resolve");
    }
}

#[test]
fn a_dial_target_carries_its_addresses_and_a_bad_one_is_refused() {
    let id = SecretKey::from_bytes(&[21u8; 32]).public().to_string();
    assert!(dial_target(&id).expect("an id alone").1.is_empty());
    let (read, addresses, relays) = dial_target(&format!("{id}/192.168.1.20:4000, [fe80::1]:4000")).expect("parses");
    assert_eq!(read.to_string(), id);
    assert_eq!((addresses.len(), relays.len()), (2, 0));
    let (_, addresses, relays) = dial_target(&format!("{id}/10.0.0.2:1 https://a.test https://b.test?relay_token=x")).expect("parses");
    assert_eq!((addresses.len(), relays), (1, vec![relay("https://a.test"), relay("https://b.test")]));
    assert!(dial_target(&format!("{id} https://")).is_err());
    for bad in [format!("{id}/192.168.1.20"), format!("{id}/mac-mini.local:4000"), "nobody/192.168.1.20:1".into()] {
        assert!(matches!(dial_target(&bad), Err(super::PeerError::BadKey { .. })), "{bad}");
    }
}

// ── Several relays ───────────────────────────────────────────────────────────────────────────

#[test]
fn several_relays_are_read_each_with_its_token_and_a_bad_one_is_an_error() {
    let list = relay_list("https://a.test?relay_token=one  https://b.test https://A.test/").expect("parses");
    assert_eq!(list, vec![(relay("https://a.test"), Some("one".into())), (relay("https://b.test"), None)]);
    assert!(relay_list("https://a.test nonsense").is_err());
}

/// Binds to in-process relays as `bind` does, trusting their certificates.
async fn bound_to(secret: [u8; 32], urls: &[&RelayUrl], rest: Duration) -> Arc<PeerEndpoint> {
    let relays = some(&urls.iter().map(|url| (*url).clone()).collect::<Vec<_>>());
    let endpoint = endpoint_builder(SecretKey::from_bytes(&secret), &relays, relays.list().into_iter().collect())
        .ca_tls_config(CaTlsConfig::insecure_skip_verify())
        .bind()
        .await
        .expect("the endpoint binds");
    let _resting = rest::watch(&endpoint, relays.clone(), rest);
    Arc::new(PeerEndpoint { endpoint, relays, _resting })
}

/// Waits until it is connected to its home, and gives the home.
async fn home(endpoint: &PeerEndpoint, not: Option<&RelayUrl>) -> RelayUrl {
    use iroh::Watcher;
    tokio::time::timeout(Duration::from_secs(40), async {
        loop {
            let status = endpoint.endpoint.home_relay_status().get();
            if let Some(relay) = status.iter().find(|relay| relay.is_connected() && Some(relay.url()) != not) {
                return relay.url().clone();
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .expect("it finds a home")
}

#[tokio::test(flavor = "multi_thread")]
async fn when_the_relay_they_use_goes_away_two_devices_meet_at_the_other() {
    let (_, a, first) = iroh::test_utils::run_relay_server().await.expect("starts");
    let (_, b, second) = iroh::test_utils::run_relay_server().await.expect("starts");
    let dialler = bound_to([30u8; 32], &[&a, &b], rest::REST).await;
    let listener = bound_to([31u8; 32], &[&b, &a], rest::REST).await;
    home(&dialler, None).await;
    let gone = home(&listener, None).await;
    let (stops, _stays) = if gone == a { (first, second) } else { (second, first) };
    stops.shutdown().await.expect("the relay stops");

    let begun = std::time::Instant::now();
    assert_ne!(home(&listener, Some(&gone)).await, gone);
    home(&dialler, Some(&gone)).await;
    eprintln!("both moved after {:?}", begun.elapsed());
    tokio::time::timeout(Duration::from_secs(30), round_trip(dialler, listener)).await.expect("they meet");
}

/// Refuses everyone while it is full.
#[derive(Debug)]
struct Fills(std::sync::atomic::AtomicBool);

impl iroh_relay::server::AccessControl for Fills {
    async fn on_connect(&self, _: &iroh_relay::server::ClientRequest) -> iroh_relay::server::Access {
        if self.0.load(std::sync::atomic::Ordering::SeqCst) {
            iroh_relay::server::Access::Deny { reason: Some("full".into()) }
        } else {
            iroh_relay::server::Access::Allow
        }
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_device_refused_by_a_full_relay_homes_on_another_and_may_come_back() {
    let full = Arc::new(Fills(true.into()));
    let (_, a, _first) = iroh::test_utils::run_relay_server_with_access(true, full.clone()).await.expect("starts");
    let open = Arc::new(Fills(false.into()));
    let (_, b, _second) = iroh::test_utils::run_relay_server_with_access(true, open.clone()).await.expect("starts");
    let device = bound_to([32u8; 32], &[&a, &b], Duration::from_secs(3)).await;
    assert_eq!(home(&device, None).await, b);
    // The full one has room again after its rest, and is taken up when the other goes away.
    full.0.store(false, std::sync::atomic::Ordering::SeqCst);
    tokio::time::sleep(Duration::from_secs(4)).await;
    _second.shutdown().await.expect("stops");
    assert_eq!(home(&device, Some(&b)).await, a);
    device.close().await;
}

#[tokio::test]
async fn a_target_cannot_add_a_relay() {
    let endpoint = PeerEndpoint::bind(vec![33u8; 32], "http://127.0.0.1:9 http://127.0.0.1:10".into()).await.expect("binds");
    let peer = SecretKey::from_bytes(&[34u8; 32]).public().to_string();
    let refused = tokio::time::timeout(Duration::from_secs(1), endpoint.connect(format!("{peer} http://127.0.0.1:11"))).await;
    assert!(matches!(refused, Ok(Err(super::PeerError::Connect { .. }))), "refused at once, and not sent elsewhere");
    endpoint.close().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn relays_are_added_and_removed_while_the_endpoint_runs() {
    let (_, a, first) = iroh::test_utils::run_relay_server().await.expect("starts");
    let (_, b, _second) = iroh::test_utils::run_relay_server().await.expect("starts");
    // Bound with none at all.
    let dialler = bound_to([35u8; 32], &[], rest::REST).await;
    let listener = bound_to([36u8; 32], &[], rest::REST).await;
    assert!(dialler.connect(listener.endpoint_id()).await.is_err(), "no relay and no address");
    for device in [&dialler, &listener] {
        device.add_relay(format!("{a}?relay_token=x")).await.expect("adds");
        assert_eq!(device.relays(), vec![a.to_string()], "the token is not shown");
        assert_eq!(home(device, None).await, a);
        assert_eq!(device.home_relay(), Some(a.to_string()));
    }

    // The new one is there before the old one goes, so they are never without.
    for device in [&dialler, &listener] {
        device.add_relay(b.to_string()).await.expect("adds");
        device.remove_relay(a.to_string()).await.expect("removes");
        assert_eq!(home(device, Some(&a)).await, b);
        assert_eq!(device.relays(), vec![b.to_string()]);
    }
    first.shutdown().await.expect("stops");
    assert!(dialler.add_relay("nonsense".into()).await.is_err());
    tokio::time::timeout(Duration::from_secs(30), round_trip(dialler, listener)).await.expect("they meet at the new one");
}
