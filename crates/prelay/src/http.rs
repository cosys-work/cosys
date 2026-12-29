//! The relay's access routes: a nonce, then a pass (ADR-15 §9 step 3, amended 2026-09-27).
//!
//! `iroh-relay` 1.2.0 keeps its HTTP routes to itself (`request_handler` is `pub(super)`), so
//! these live on a listener of their own, on the relay's hostname and its own port
//! (`[access] listen_addr`, 8443 by default), with the relay's own certificate files:
//!
//! - `POST /access/challenge {"endpoint"}` answers `{"nonce"}`, a stateless signed-time nonce
//!   bound to the endpoint id (`PassKeys::nonce`). Rate-limited per client address, and for each
//!   endpoint id a client names, 429 past either, before anything else is done.
//! - `POST /access/pass {"endpoint","nonce","token"}` checks the nonce is this relay's, for this
//!   endpoint, and fresh; opens and verifies the Play Integrity token (`crate::integrity`); checks
//!   the verdict carries that same nonce and meets the thresholds; and answers
//!   `{"pass","lifetimeSeconds"}`.
//!
//! Nothing is stored: the nonce and the pass are both MACs this relay recomputes. The only memory
//! is the rate limiter's request times, dropped after an hour. A refusal is logged as one word and
//! the caller is told only that it was refused.

use std::collections::{HashMap, VecDeque};
use std::convert::Infallible;
use std::hash::{BuildHasher, RandomState};
use std::net::IpAddr;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use http_body_util::{BodyExt, Full, Limited};
use hyper::body::{Bytes, Incoming};
use hyper::{Method, Request, Response, StatusCode};
use hyper_util::rt::TokioIo;
use serde::Deserialize;
use tokio::net::TcpListener;
use tokio::sync::Semaphore;

use crate::access::PassKeys;
use crate::integrity::{judge, base64url_decode, IntegrityKeys, VerdictRules};

/// The biggest body either route takes. A Classic token is a few kilobytes.
const MAX_BODY: usize = 16 * 1024;
/// Connections served at once. Past it the listener stops accepting until one finishes, which is
/// backpressure rather than refusal: a phone waits a moment instead of failing.
pub const MAX_CONNECTIONS: usize = 256;
const HOUR_SECS: u64 = 60 * 60;

/// Requests per hour on the access routes before 429. Tunables in `[access]`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ChallengeLimits {
    /// Challenges per endpoint id from one client. A phone needs one pass a day and asks again after a restart:
    /// six an hour is a bug.
    pub per_endpoint_per_hour: usize,
    /// Requests to either route per client (an IPv4 address, or an IPv6 /64). Generous: Nepali
    /// carriers put many phones behind one NAT address.
    pub per_client_per_hour: usize,
    /// Clients tracked at once. Past it the ones heard from longest ago are forgotten, so a flood can
    /// neither grow the relay's memory nor shut anybody out.
    pub max_tracked: usize,
}

impl Default for ChallengeLimits {
    fn default() -> Self {
        Self { per_endpoint_per_hour: 6, per_client_per_hour: 120, max_tracked: 100_000 }
    }
}

/// The rate key for a caller: an IPv4 address, or the /64 an IPv6 address sits in, because one
/// subscriber usually holds a whole /64 and could otherwise step through it.
pub fn client_key(ip: IpAddr) -> String {
    match ip {
        IpAddr::V4(v4) => v4.to_string(),
        IpAddr::V6(v6) => match v6.to_ipv4_mapped() {
            Some(v4) => v4.to_string(),
            None => {
                let s = v6.segments();
                format!("{:x}:{:x}:{:x}:{:x}::/64", s[0], s[1], s[2], s[3])
            }
        },
    }
}

/// The network a caller sits in, for the connection cap alone: an IPv6 /48, which one host can be
/// delegated whole and step through by /64. An IPv4 address is a network of its own.
pub fn network_key(ip: IpAddr) -> String {
    match ip {
        IpAddr::V6(v6) if v6.to_ipv4_mapped().is_none() => {
            let s = v6.segments();
            format!("{:x}:{:x}:{:x}::/48", s[0], s[1], s[2])
        }
        _ => format!("{}/32", client_key(ip)),
    }
}

/// One request in a client's window: when, and a tag for the endpoint it named (0 for none).
#[derive(Debug, Clone, Copy)]
struct Asked {
    at: u32,
    endpoint: u32,
}

/// Each client's requests in the last hour, in memory only. Not a list of installs: a key is dropped
/// by the minute's sweep an hour after its last request and never written anywhere.
///
/// An endpoint's requests are counted **within the client that made them**: endpoint ids are public,
/// so a count shared by everyone would let a stranger use up a phone's. Past `max_tracked` the
/// clients heard from longest ago are forgotten, and nobody is refused: a flood from many addresses
/// loosens the limit, where refusing would shut every phone out for as long as it lasts.
#[derive(Debug, Default)]
pub struct Limiter {
    /// The clients heard from since the last turn, at most half of `max_tracked`.
    recent: HashMap<String, VecDeque<Asked>>,
    /// The half before them. Forgotten when `recent` fills and takes its place.
    older: HashMap<String, VecDeque<Asked>>,
    /// Seeds the endpoint tags, so nobody can choose two ids that share one.
    tags: RandomState,
}

fn trim(times: &mut VecDeque<Asked>, since: u32) {
    while times.front().is_some_and(|asked| asked.at <= since) {
        times.pop_front();
    }
}

fn since(now: u64) -> u32 {
    now.saturating_sub(HOUR_SECS) as u32
}

impl Limiter {
    /// Whether to serve one request, counting it if so. `endpoint` is `None` for the pass route,
    /// which counts per client alone.
    pub fn admit(&mut self, limits: ChallengeLimits, endpoint: Option<&str>, client: &str, now: u64) -> bool {
        if !self.recent.contains_key(client) {
            if self.recent.len() >= (limits.max_tracked / 2).max(1) {
                self.older = std::mem::take(&mut self.recent);
            }
            let times = self.older.remove(client).unwrap_or_default();
            self.recent.insert(client.to_string(), times);
        }
        let tag = endpoint.map_or(0, |endpoint| self.tags.hash_one(endpoint) as u32 | 1);
        let times = self.recent.get_mut(client).expect("inserted");
        trim(times, since(now));
        if times.len() >= limits.per_client_per_hour {
            return false;
        }
        if tag != 0 && times.iter().filter(|asked| asked.endpoint == tag).count() >= limits.per_endpoint_per_hour {
            return false;
        }
        times.push_back(Asked { at: now as u32, endpoint: tag });
        true
    }

    /// Drops every client with nothing in the last hour. Run on a timer, not per request.
    pub fn sweep(&mut self, now: u64) {
        for map in [&mut self.recent, &mut self.older] {
            map.retain(|_, times| {
                trim(times, since(now));
                !times.is_empty()
            });
        }
    }

    pub fn tracked(&self) -> usize {
        self.recent.len() + self.older.len()
    }
}

fn unix_secs() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

/// Everything the two routes need, and nothing about any install.
pub struct AccessService {
    pub passes: PassKeys,
    pub integrity: IntegrityKeys,
    pub rules: VerdictRules,
    pub nonce_validity_secs: u64,
    /// How far ahead of this relay's clock a nonce may say it was issued (`pass_clock_skew_secs`).
    pub clock_skew_secs: u64,
    pub pass_lifetime_secs: u64,
    pub limits: ChallengeLimits,
    pub limiter: Mutex<Limiter>,
}

impl std::fmt::Debug for AccessService {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("AccessService").field("pass_kids", &self.passes).finish_non_exhaustive()
    }
}

#[derive(Deserialize)]
struct ChallengeBody {
    endpoint: String,
}

#[derive(Deserialize)]
struct PassBody {
    endpoint: String,
    nonce: String,
    token: String,
}

fn endpoint_ok(endpoint: &str) -> bool {
    endpoint.len() == 64 && endpoint.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

type Answer = (StatusCode, serde_json::Value);

fn refused(status: StatusCode, reason: &str, said: &str) -> Answer {
    // One word, at info: an operator reading the handset plan's results needs it without debug on.
    tracing::info!(reason, "relay pass refused");
    (status, serde_json::json!({ "error": said }))
}

impl AccessService {
    /// `POST /access/challenge`.
    pub fn challenge(&self, body: &[u8], client: &str, now: u64, random: [u8; crate::access::NONCE_RANDOM_BYTES]) -> Answer {
        let Ok(ChallengeBody { endpoint }) = serde_json::from_slice(body) else {
            return refused(StatusCode::BAD_REQUEST, "malformed", "a challenge names an endpoint");
        };
        if !endpoint_ok(&endpoint) {
            return refused(StatusCode::BAD_REQUEST, "malformed", "a challenge names an endpoint");
        }
        if let Some(answer) = self.limit(Some(&endpoint), client, now) {
            return answer;
        }
        (StatusCode::OK, serde_json::json!({ "nonce": self.passes.nonce(&endpoint, now, random) }))
    }

    /// 429 when the caller's window is full. A panic while the limiter was held leaves it usable.
    fn limit(&self, endpoint: Option<&str>, client: &str, now: u64) -> Option<Answer> {
        let mut limiter = self.limiter.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if limiter.admit(self.limits, endpoint, client, now) {
            return None;
        }
        Some(refused(StatusCode::TOO_MANY_REQUESTS, "rate", "too many requests; try later"))
    }

    /// `POST /access/pass`. The per-client window is checked first: 429 before any work.
    pub fn pass(&self, body: &[u8], client: &str, now_ms: u64) -> Answer {
        if let Some(answer) = self.limit(None, client, now_ms / 1000) {
            return answer;
        }
        let Ok(PassBody { endpoint, nonce, token }) = serde_json::from_slice(body) else {
            return refused(StatusCode::BAD_REQUEST, "malformed", "a pass needs an endpoint, a nonce and a verdict");
        };
        if !endpoint_ok(&endpoint) || token.is_empty() {
            return refused(StatusCode::BAD_REQUEST, "malformed", "a pass needs an endpoint, a nonce and a verdict");
        }
        let now = now_ms / 1000;
        if let Err(refusal) =
            self.passes.check_nonce(&endpoint, &nonce, now, self.nonce_validity_secs, self.clock_skew_secs)
        {
            return refused(StatusCode::FORBIDDEN, refusal.as_str(), "this install did not pass the integrity check");
        }
        let payload = match self.integrity.open(&token) {
            Ok(payload) => payload,
            Err(reason) => return refused(StatusCode::FORBIDDEN, reason, "this install did not pass the integrity check"),
        };
        let carried = match judge(&payload, &self.rules, now_ms) {
            Ok(carried) => carried,
            Err(reason) => return refused(StatusCode::FORBIDDEN, reason, "this install did not pass the integrity check"),
        };
        // Google echoes the nonce it was given; compare bytes, so padding cannot matter.
        if base64url_decode(&carried).is_none() || base64url_decode(&carried) != base64url_decode(&nonce) {
            return refused(StatusCode::FORBIDDEN, "nonce-mismatch", "this install did not pass the integrity check");
        }
        let pass = self.passes.mint(&endpoint, now + self.pass_lifetime_secs);
        (StatusCode::OK, serde_json::json!({ "pass": pass, "lifetimeSeconds": self.pass_lifetime_secs }))
    }

    /// Routes one request. `client` is the caller's address, as a window key only.
    pub fn handle(&self, method: &Method, path: &str, client: &str, body: &[u8]) -> Answer {
        let now_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        match (method, path) {
            (&Method::POST, "/access/challenge") => {
                let mut random = [0u8; crate::access::NONCE_RANDOM_BYTES];
                if ring::rand::SecureRandom::fill(&ring::rand::SystemRandom::new(), &mut random).is_err() {
                    return (StatusCode::SERVICE_UNAVAILABLE, serde_json::json!({ "error": "try later" }));
                }
                self.challenge(body, client, now_ms / 1000, random)
            }
            (&Method::POST, "/access/pass") => self.pass(body, client, now_ms),
            _ => (StatusCode::NOT_FOUND, serde_json::json!({ "error": "no such thing here" })),
        }
    }
}

async fn respond(
    service: Arc<AccessService>,
    request: Request<Incoming>,
    client: IpAddr,
    within: Duration,
) -> Response<Full<Bytes>> {
    let (parts, body) = request.into_parts();
    let read = tokio::time::timeout(within, Limited::new(body, MAX_BODY).collect()).await;
    let whole = matches!(read, Ok(Ok(_)));
    let (status, answer) = match read {
        Ok(Ok(collected)) => service.handle(&parts.method, parts.uri.path(), &client_key(client), &collected.to_bytes()),
        Ok(Err(_)) => (StatusCode::PAYLOAD_TOO_LARGE, serde_json::json!({ "error": "too large" })),
        Err(_) => (StatusCode::REQUEST_TIMEOUT, serde_json::json!({ "error": "too slow" })),
    };
    let mut response = Response::builder().status(status).header("content-type", "application/json");
    if !whole {
        // The rest of the body is not waited for.
        response = response.header("connection", "close");
    }
    response
        .body(Full::new(Bytes::from(answer.to_string())))
        .expect("a valid response")
}

/// How connections are bounded. The defaults are what `serve` uses; tests shrink them.
#[derive(Debug, Clone, Copy)]
pub struct ConnectionLimits {
    /// Connections served at once, in all.
    pub max: usize,
    /// Connections served at once per client key (an IPv4 address or an IPv6 /64). Extras are
    /// dropped at once, so one host cannot hold the listener's permits.
    pub per_client: usize,
    /// Connections served at once per network (`network_key`: an IPv6 /48), so a host that was given
    /// one cannot hold them all by stepping through its /64s.
    pub per_network: usize,
    /// How long a connection has to finish its TLS handshake (or, without TLS, send a first
    /// byte), then to send a request's headers, and then its body. A silent or slow client is cut
    /// off here.
    pub handshake: Duration,
    /// The whole connection's bound.
    pub total: Duration,
}

impl Default for ConnectionLimits {
    fn default() -> Self {
        Self {
            max: MAX_CONNECTIONS,
            per_client: PER_CLIENT_CONNECTIONS,
            per_network: PER_NETWORK_CONNECTIONS,
            handshake: Duration::from_secs(5),
            total: Duration::from_secs(30),
        }
    }
}

/// Connections at once from one client key. A phone makes one at a time; a carrier NAT a few.
pub const PER_CLIENT_CONNECTIONS: usize = 8;
/// Connections at once from one network. A carrier's phones share a few, each for under a second.
pub const PER_NETWORK_CONNECTIONS: usize = 32;

/// One connection counted against its client key, uncounted when dropped.
struct ClientSlot {
    counts: Arc<Mutex<HashMap<String, usize>>>,
    key: String,
}

impl ClientSlot {
    fn take(counts: &Arc<Mutex<HashMap<String, usize>>>, key: String, cap: usize) -> Option<Self> {
        let mut map = counts.lock().ok()?;
        let count = map.entry(key.clone()).or_insert(0);
        if *count >= cap {
            return None;
        }
        *count += 1;
        Some(Self { counts: counts.clone(), key })
    }
}

impl Drop for ClientSlot {
    fn drop(&mut self) {
        if let Ok(mut map) = self.counts.lock() {
            if let Some(count) = map.get_mut(&self.key) {
                *count -= 1;
                if *count == 0 {
                    map.remove(&self.key);
                }
            }
        }
    }
}

/// Serves the two routes until the process ends. `tls` is `None` only under `--dev`.
pub async fn serve(listener: TcpListener, tls: Option<tokio_rustls::TlsAcceptor>, service: Arc<AccessService>) {
    serve_with(listener, tls, service, ConnectionLimits::default()).await
}

pub async fn serve_with(
    listener: TcpListener,
    tls: Option<tokio_rustls::TlsAcceptor>,
    service: Arc<AccessService>,
    limits: ConnectionLimits,
) {
    // The limiter's sweep, once a minute, off the request path.
    let sweeper = service.clone();
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(Duration::from_secs(60));
        loop {
            tick.tick().await;
            if let Ok(mut limiter) = sweeper.limiter.lock() {
                limiter.sweep(unix_secs());
            }
        }
    });
    let slots = Arc::new(Semaphore::new(limits.max));
    // Clients and networks in one map; their keys never read alike.
    let held: Arc<Mutex<HashMap<String, usize>>> = Arc::default();
    loop {
        let Ok(permit) = slots.clone().acquire_owned().await else { return };
        let (stream, peer) = match listener.accept().await {
            Ok(accepted) => accepted,
            Err(error) => {
                // Out of file descriptors, or the like: do not spin on it.
                tracing::warn!(%error, "access routes: accept failed");
                tokio::time::sleep(Duration::from_millis(100)).await;
                continue;
            }
        };
        // Past its share, a client's extra connection is dropped at once, and its permit with it.
        let slots_of = |key, cap| ClientSlot::take(&held, key, cap);
        let Some(slot) = slots_of(client_key(peer.ip()), limits.per_client)
            .and_then(|client| Some((client, slots_of(network_key(peer.ip()), limits.per_network)?)))
        else {
            tracing::info!(reason = "connections", "relay pass refused");
            drop(stream);
            continue;
        };
        let (service, tls) = (service.clone(), tls.clone());
        tokio::spawn(async move {
            let (_permit, _slot) = (permit, slot);
            let handler = hyper::service::service_fn(move |request| {
                let service = service.clone();
                async move { Ok::<_, Infallible>(respond(service, request, peer.ip(), limits.handshake).await) }
            });
            let mut builder = hyper::server::conn::http1::Builder::new();
            // Headers must arrive within the handshake bound too: a slow sender is cut off.
            builder.timer(hyper_util::rt::TokioTimer::new()).header_read_timeout(limits.handshake);
            let connection = async {
                match tls {
                    Some(acceptor) => {
                        // The TLS handshake has its own short bound, before any HTTP.
                        if let Ok(Ok(stream)) = tokio::time::timeout(limits.handshake, acceptor.accept(stream)).await {
                            let _ = builder.serve_connection(TokioIo::new(stream), handler).await;
                        }
                    }
                    None => {
                        // Without TLS the first byte stands in for the handshake.
                        if let Ok(Ok(())) = tokio::time::timeout(limits.handshake, stream.readable()).await {
                            let _ = builder.serve_connection(TokioIo::new(stream), handler).await;
                        }
                    }
                }
            };
            // A connection that neither finishes nor closes is cut off.
            let _ = tokio::time::timeout(limits.total, connection).await;
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::integrity::testing::{payload, rules, FakeGoogle};

    const ENDPOINT: &str = "abababababababababababababababababababababababababababababababab";
    const NOW: u64 = 1_790_000_000;

    fn service(google: &FakeGoogle, limits: ChallengeLimits) -> AccessService {
        let (dec, ver) = google.console_keys();
        AccessService {
            passes: PassKeys::parse(&format!("k1={}", "11".repeat(32))).unwrap(),
            integrity: IntegrityKeys::parse(&dec, &ver).unwrap(),
            rules: rules(),
            nonce_validity_secs: 600,
            clock_skew_secs: 60,
            pass_lifetime_secs: 86_400,
            limits,
            limiter: Mutex::default(),
        }
    }

    impl AccessService {
        fn pass_at(&self, body: &[u8], now_ms: u64) -> Answer {
            self.pass(body, "phone", now_ms)
        }
    }

    fn nonce_for(s: &AccessService, endpoint: &str) -> String {
        let (status, body) = s.challenge(format!(r#"{{"endpoint":"{endpoint}"}}"#).as_bytes(), "c", NOW, [3; 17]);
        assert_eq!(status, StatusCode::OK);
        body["nonce"].as_str().unwrap().to_string()
    }

    fn pass_body(endpoint: &str, nonce: &str, token: &str) -> Vec<u8> {
        serde_json::json!({ "endpoint": endpoint, "nonce": nonce, "token": token }).to_string().into_bytes()
    }

    #[test]
    fn a_genuine_verdict_over_this_relays_nonce_buys_a_day_long_pass_for_that_endpoint() {
        let google = FakeGoogle::new();
        let s = service(&google, ChallengeLimits::default());
        let nonce = nonce_for(&s, ENDPOINT);
        let token = google.token(&payload(&nonce, NOW * 1000));
        let (status, body) = s.pass_at(&pass_body(ENDPOINT, &nonce, &token), NOW * 1000 + 3_000);
        assert_eq!(status, StatusCode::OK, "{body}");
        assert_eq!(body["lifetimeSeconds"], 86_400);
        let pass = body["pass"].as_str().unwrap();
        assert_eq!(s.passes.check(ENDPOINT, pass, NOW + 10, Default::default()), Ok(()));
    }

    #[test]
    fn a_verdict_is_refused_for_another_endpoint_another_nonce_or_a_stale_nonce() {
        let google = FakeGoogle::new();
        let s = service(&google, ChallengeLimits::default());
        let nonce = nonce_for(&s, ENDPOINT);
        let token = google.token(&payload(&nonce, NOW * 1000));
        let other = "cd".repeat(32);
        let (status, _) = s.pass_at(&pass_body(&other, &nonce, &token), NOW * 1000);
        assert_eq!(status, StatusCode::FORBIDDEN, "the nonce is bound to its endpoint");

        let second = s.passes.nonce(ENDPOINT, NOW, [9; 17]);
        let (status, _) = s.pass_at(&pass_body(ENDPOINT, &second, &token), NOW * 1000);
        assert_eq!(status, StatusCode::FORBIDDEN, "the verdict carries a different nonce");

        let (status, _) = s.pass_at(&pass_body(ENDPOINT, &nonce, &token), (NOW + 601) * 1000);
        assert_eq!(status, StatusCode::FORBIDDEN, "a stale nonce");

        let forged = FakeGoogle::new().token(&payload(&nonce, NOW * 1000));
        let (status, _) = s.pass_at(&pass_body(ENDPOINT, &nonce, &forged), NOW * 1000);
        assert_eq!(status, StatusCode::FORBIDDEN, "a token Google did not seal for us");

        let mut sideloaded = payload(&nonce, NOW * 1000);
        sideloaded["appIntegrity"]["appRecognitionVerdict"] = "UNRECOGNIZED_VERSION".into();
        let (status, _) = s.pass_at(&pass_body(ENDPOINT, &nonce, &google.token(&sideloaded)), NOW * 1000);
        assert_eq!(status, StatusCode::FORBIDDEN, "a sideloaded build");

        for junk in [&b"{}"[..], b"not json", br#"{"endpoint":"AB","nonce":"x","token":"y"}"#] {
            assert_eq!(s.pass_at(junk, NOW * 1000).0, StatusCode::BAD_REQUEST);
        }
    }

    #[test]
    fn the_challenge_is_rate_limited_per_endpoint_and_per_client() {
        let google = FakeGoogle::new();
        let s = service(&google, ChallengeLimits { per_endpoint_per_hour: 2, per_client_per_hour: 3, max_tracked: 1_000 });
        let ask = |endpoint: &str, client: &str, now: u64| {
            s.challenge(format!(r#"{{"endpoint":"{endpoint}"}}"#).as_bytes(), client, now, [1; 17]).0
        };
        assert_eq!(ask(ENDPOINT, "a", NOW), StatusCode::OK);
        assert_eq!(ask(ENDPOINT, "a", NOW), StatusCode::OK);
        assert_eq!(ask(ENDPOINT, "a", NOW), StatusCode::TOO_MANY_REQUESTS, "per endpoint");
        assert_eq!(ask(ENDPOINT, "b", NOW), StatusCode::OK, "a stranger's requests are not the phone's");
        let (e2, e3, e4) = ("cd".repeat(32), "ef".repeat(32), "01".repeat(32));
        assert_eq!(ask(&e2, "z", NOW), StatusCode::OK);
        assert_eq!(ask(&e3, "z", NOW), StatusCode::OK);
        assert_eq!(ask(&e4, "z", NOW), StatusCode::OK);
        assert_eq!(ask(&"23".repeat(32), "z", NOW), StatusCode::TOO_MANY_REQUESTS, "per client");
        assert_eq!(ask(ENDPOINT, "a", NOW + HOUR_SECS + 1), StatusCode::OK, "the window forgets");
        assert_eq!(ask("AB", "a", NOW), StatusCode::BAD_REQUEST);
    }

    #[test]
    fn only_the_two_routes_answer() {
        let s = service(&FakeGoogle::new(), ChallengeLimits::default());
        assert_eq!(s.handle(&Method::GET, "/access/challenge", "c", b"").0, StatusCode::NOT_FOUND);
        assert_eq!(s.handle(&Method::POST, "/relay", "c", b"").0, StatusCode::NOT_FOUND);
        let body = format!(r#"{{"endpoint":"{ENDPOINT}"}}"#);
        assert_eq!(s.handle(&Method::POST, "/access/challenge", "c", body.as_bytes()).0, StatusCode::OK);
    }

    #[tokio::test]
    async fn the_listener_answers_over_http() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(serve(listener, None, Arc::new(service(&FakeGoogle::new(), ChallengeLimits::default()))));
        let body = format!(r#"{{"endpoint":"{ENDPOINT}"}}"#);
        let mut stream = tokio::net::TcpStream::connect(addr).await.unwrap();
        let request = format!(
            "POST /access/challenge HTTP/1.1\r\nhost: relay\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
            body.len()
        );
        stream.write_all(request.as_bytes()).await.unwrap();
        let mut answer = String::new();
        stream.read_to_string(&mut answer).await.unwrap();
        assert!(answer.starts_with("HTTP/1.1 200"), "{answer}");
        assert!(answer.contains(r#""nonce":""#), "{answer}");
    }

    #[test]
    fn ipv6_clients_share_a_window_per_64_and_mapped_ipv4_is_ipv4() {
        let a: IpAddr = "2001:db8:1:2:aaaa::1".parse().unwrap();
        let b: IpAddr = "2001:db8:1:2:ffff::9".parse().unwrap();
        let c: IpAddr = "2001:db8:1:3::1".parse().unwrap();
        assert_eq!(client_key(a), client_key(b));
        assert_ne!(client_key(a), client_key(c));
        assert_eq!(client_key("::ffff:203.0.113.7".parse().unwrap()), "203.0.113.7");
        assert_eq!(client_key("203.0.113.7".parse().unwrap()), "203.0.113.7");
        assert_eq!(network_key(a), network_key(c), "one /48");
        assert_ne!(network_key(a), network_key("2001:db8:2::1".parse().unwrap()));
        assert_eq!(network_key("::ffff:203.0.113.7".parse().unwrap()), "203.0.113.7/32");
    }

    #[test]
    fn the_client_window_is_checked_first_and_the_pass_route_counts_against_it() {
        let google = FakeGoogle::new();
        let s = service(&google, ChallengeLimits { per_endpoint_per_hour: 6, per_client_per_hour: 2, max_tracked: 1_000 });
        let nonce = nonce_for(&s, ENDPOINT); // client "c": one
        let token = google.token(&payload(&nonce, NOW * 1000));
        assert_eq!(s.pass(&pass_body(ENDPOINT, &nonce, &token), "c", NOW * 1000).0, StatusCode::OK); // two
        let (status, _) = s.pass(&pass_body(ENDPOINT, &nonce, &token), "c", NOW * 1000);
        assert_eq!(status, StatusCode::TOO_MANY_REQUESTS, "429 before the nonce or the token is looked at");
        let (status, _) = s.pass(&pass_body(ENDPOINT, "junk", "junk"), "c", NOW * 1000);
        assert_eq!(status, StatusCode::TOO_MANY_REQUESTS);
    }

    #[test]
    fn a_flood_of_clients_shuts_nobody_out_and_grows_nothing() {
        let google = FakeGoogle::new();
        let s = service(&google, ChallengeLimits { per_endpoint_per_hour: 6, per_client_per_hour: 3, max_tracked: 100 });
        let ask = |client: &str, now: u64| {
            s.challenge(format!(r#"{{"endpoint":"{ENDPOINT}"}}"#).as_bytes(), client, now, [1; 17]).0
        };
        for n in 0..10_000 {
            assert_eq!(ask(&format!("flood-{n}"), NOW), StatusCode::OK);
            assert!(s.limiter.lock().unwrap().tracked() <= 100);
        }
        assert_eq!(ask("phone", NOW), StatusCode::OK, "a phone is served in the middle of it");
        // Its own window survives one turn of the halves.
        assert_eq!(ask("phone", NOW), StatusCode::OK);
        assert_eq!(ask("phone", NOW), StatusCode::OK);
        for n in 0..50 {
            ask(&format!("more-{n}"), NOW);
        }
        assert_eq!(ask("phone", NOW), StatusCode::TOO_MANY_REQUESTS);
        s.limiter.lock().unwrap().sweep(NOW + HOUR_SECS + 1);
        assert_eq!(s.limiter.lock().unwrap().tracked(), 0);
    }

    async fn listening(limits: ConnectionLimits) -> std::net::SocketAddr {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(serve_with(
            listener,
            None,
            Arc::new(service(&FakeGoogle::new(), ChallengeLimits::default())),
            limits,
        ));
        addr
    }

    /// True when the server has closed the connection (EOF) within `within`.
    async fn closed_within(stream: &mut tokio::net::TcpStream, within: Duration) -> bool {
        use tokio::io::AsyncReadExt;
        let mut buf = [0u8; 64];
        matches!(tokio::time::timeout(within, stream.read(&mut buf)).await, Ok(Ok(0)) | Ok(Err(_)))
    }

    fn short(per_client: usize) -> ConnectionLimits {
        ConnectionLimits { max: 64, per_client, per_network: 64, handshake: Duration::from_millis(200), total: Duration::from_secs(5) }
    }

    #[tokio::test]
    async fn a_silent_connection_is_dropped_after_the_handshake_bound() {
        let addr = listening(short(8)).await;
        let mut silent = tokio::net::TcpStream::connect(addr).await.unwrap();
        assert!(!closed_within(&mut silent, Duration::from_millis(50)).await, "not before the bound");
        assert!(closed_within(&mut silent, Duration::from_secs(2)).await, "cut off after it");
    }

    #[tokio::test]
    async fn a_client_that_sends_headers_too_slowly_is_cut_off() {
        use tokio::io::AsyncWriteExt;
        let addr = listening(short(8)).await;
        let mut slow = tokio::net::TcpStream::connect(addr).await.unwrap();
        slow.write_all(b"POST /access/challenge HTTP/1.1\r\n").await.unwrap();
        assert!(closed_within(&mut slow, Duration::from_secs(2)).await);
    }

    #[tokio::test]
    async fn a_client_that_trickles_its_body_is_cut_off_long_before_the_whole_bound() {
        use tokio::io::AsyncWriteExt;
        let addr = listening(short(8)).await;
        let mut slow = tokio::net::TcpStream::connect(addr).await.unwrap();
        slow.write_all(b"POST /access/challenge HTTP/1.1\r\nhost: relay\r\ncontent-length: 80\r\n\r\n{").await.unwrap();
        let started = std::time::Instant::now();
        let mut answer = String::new();
        let read = tokio::io::AsyncReadExt::read_to_string(&mut slow, &mut answer);
        tokio::time::timeout(Duration::from_secs(2), read).await.expect("closed").unwrap();
        assert!(answer.starts_with("HTTP/1.1 408"), "{answer}");
        assert!(started.elapsed() < Duration::from_secs(2));
    }

    #[tokio::test]
    async fn one_network_cannot_hold_more_than_its_share() {
        let addr = listening(ConnectionLimits { per_network: 2, ..short(8) }).await;
        let mut held = Vec::new();
        for _ in 0..2 {
            held.push(tokio::net::TcpStream::connect(addr).await.unwrap());
        }
        let mut extra = tokio::net::TcpStream::connect(addr).await.unwrap();
        assert!(closed_within(&mut extra, Duration::from_millis(150)).await);
        for stream in &mut held {
            assert!(!closed_within(stream, Duration::from_millis(20)).await);
        }
    }

    #[tokio::test]
    async fn one_client_cannot_hold_more_than_its_share() {
        let addr = listening(short(2)).await;
        let mut held = Vec::new();
        for _ in 0..2 {
            held.push(tokio::net::TcpStream::connect(addr).await.unwrap());
        }
        let mut extra = tokio::net::TcpStream::connect(addr).await.unwrap();
        assert!(closed_within(&mut extra, Duration::from_millis(150)).await, "the third is dropped at once");
        for stream in &mut held {
            assert!(!closed_within(stream, Duration::from_millis(20)).await, "the two it may hold stay open");
        }
        // Once they are cut off, the client's share is free again.
        for stream in &mut held {
            assert!(closed_within(stream, Duration::from_secs(2)).await);
        }
        drop(held);
        tokio::time::sleep(Duration::from_millis(50)).await;
        let mut again = tokio::net::TcpStream::connect(addr).await.unwrap();
        assert!(!closed_within(&mut again, Duration::from_millis(50)).await);
    }
}
