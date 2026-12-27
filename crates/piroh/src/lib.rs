//! The direct transport's native half (ADR-15 §1, §9 step 3).
//!
//! It began as ADR-14's Spike A, where the brief was specific: *"If the iroh spike fails, it
//! fails on async Rust → Hermes on Android, not on networking."* Step A0 settled that on
//! 2026-09-23 (`canary_echo` returned on the Galaxy M16 and the emulator), and this is the same
//! crate promoted out of `spike/`, with its egress closed.
//!
//! The surface is still the four calls ADR-14 §Decision named — `bind`, `connect(key)`,
//! `open_bi` and a byte stream — and nothing else. No sync, no store, no discovery: all of that
//! is `@cosys/peer`, in TypeScript above this, where it has one set of tests and no FFI boundary.
//!
//! ## What this endpoint can reach, and why that is the whole of the list
//!
//! ADR-12 §4 allows the relay, the mailbox and FCM. The relay is the only one of those this crate
//! may touch, and each line of `endpoint_builder` exists to keep it that way:
//!
//! - **`presets::Minimal`** sets a crypto provider and nothing else: no n0 relays, no pkarr, no
//!   DNS address lookup.
//! - **`RelayMode::Custom`** with the one relay the app was built with.
//! - **`RelayOnlyResolver`** answers for the relay's hostname and refuses every other name. The
//!   default resolver would have read the system's DNS servers over JNI and fallen back to public
//!   resolvers (Cloudflare, Google, Quad9, over UDP and DNS-over-HTTPS) when it could not — and
//!   on Android, with no JNI context installed, it cannot. So the default was a fourth, fifth
//!   and sixth host on the first lookup.
//! - **No captive-portal probe**: it is a plain-HTTP GET to the relay, and nothing in this app
//!   speaks cleartext (ADR-05 §Egress 2).
//! - **No port mapping**: `portmapper` is a Cargo feature, and it is off (`Cargo.toml`).
//!
//! What remains is the relay and the paired peer's own addresses once the relay has introduced
//! the two phones, which is what "direct" means.

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, ToSocketAddrs};
use std::pin::Pin;
use std::sync::Arc;
use std::time::Duration;

use iroh::dns::{BoxIter, DnsError, DnsResolver, Resolver, TxtRecordData};
use iroh::endpoint::{presets, Builder, Connection, RecvStream, SendStream};
use iroh::{
    EndpointAddr, EndpointId, NetReportConfig, RelayMap, RelayMode, RelayUrl, SecretKey,
    TransportAddr,
};
use tokio::sync::Mutex;

uniffi::setup_scaffolding!();

/// The ALPN the two apps agree on. One protocol, versioned, so a future wire change is a
/// different ALPN rather than a peer that connects and then cannot be understood.
const ALPN: &[u8] = b"tapp/sync/1";

#[derive(Debug, thiserror::Error, uniffi::Error)]
pub enum PeerError {
    #[error("the endpoint could not bind: {reason}")]
    Bind { reason: String },
    #[error("that is not a node id: {reason}")]
    BadKey { reason: String },
    #[error("the peer could not be reached: {reason}")]
    Connect { reason: String },
    #[error("the stream failed: {reason}")]
    Stream { reason: String },
}

/// Proves the async bridge works without proving anything about networking (step A0).
#[uniffi::export(async_runtime = "tokio")]
pub async fn canary_echo(millis: u64, message: String) -> String {
    tokio::time::sleep(Duration::from_millis(millis)).await;
    message
}

type BoxFuture<T> = Pin<Box<dyn std::future::Future<Output = T> + Send + 'static>>;

/// A DNS resolver that knows one name.
///
/// Resolution goes through the platform's `getaddrinfo`, which on Android is the same path
/// `fetch` takes (netd, the per-app network, Private DNS if the patient turned it on). It is run
/// on a blocking thread because `getaddrinfo` blocks.
///
/// **Every other name is refused.** Nothing in this crate should need one: discovery is the
/// directory's signed record, and the relay is the only server. A lookup for anything else is a
/// code path this file did not expect, and failing it is how the list stays one entry long.
#[derive(Debug, Clone)]
struct RelayOnlyResolver {
    host: Option<String>,
}

impl RelayOnlyResolver {
    fn for_relay(relay: &RelayUrl) -> Self {
        // An IP-literal relay (the development relay on a LAN) resolves nothing at all.
        let host = relay.host_str().map(|host| host.trim_end_matches('.').to_ascii_lowercase());
        Self { host }
    }

    fn allows(&self, host: &str) -> bool {
        let asked = host.trim_end_matches('.').to_ascii_lowercase();
        self.host.as_deref() == Some(asked.as_str())
    }

    fn lookup(&self, host: String) -> BoxFuture<Result<Vec<IpAddr>, DnsError>> {
        // The relay's own name is what goes to the system, not the caller's spelling of it: a
        // trailing dot or odd case is the same name, and not every system resolver agrees.
        let relay = if self.allows(&host) { self.host.clone() } else { None };
        Box::pin(async move {
            let Some(relay) = relay else {
                return Err(refusal(format!("{host} is not the relay, and the relay is the only name this endpoint resolves")));
            };
            let addresses = tokio::task::spawn_blocking(move || {
                (relay.as_str(), 0u16).to_socket_addrs().map(|found| found.map(|a| a.ip()).collect::<Vec<_>>())
            })
            .await
            .map_err(|error| refusal(format!("{error}")))?
            .map_err(|error| refusal(format!("{error}")))?;
            Ok(addresses)
        })
    }
}

fn refusal(reason: String) -> DnsError {
    DnsError::from(n0_error::AnyError::from_display(reason))
}

impl Resolver for RelayOnlyResolver {
    fn lookup_ipv4(&self, host: String) -> BoxFuture<Result<BoxIter<Ipv4Addr>, DnsError>> {
        let found = self.lookup(host);
        Box::pin(async move {
            let v4: Vec<Ipv4Addr> = found
                .await?
                .into_iter()
                .filter_map(|ip| match ip {
                    IpAddr::V4(v4) => Some(v4),
                    IpAddr::V6(_) => None,
                })
                .collect();
            let iter: BoxIter<Ipv4Addr> = Box::new(v4.into_iter());
            Ok(iter)
        })
    }

    fn lookup_ipv6(&self, host: String) -> BoxFuture<Result<BoxIter<Ipv6Addr>, DnsError>> {
        let found = self.lookup(host);
        Box::pin(async move {
            let v6: Vec<Ipv6Addr> = found
                .await?
                .into_iter()
                .filter_map(|ip| match ip {
                    IpAddr::V6(v6) => Some(v6),
                    IpAddr::V4(_) => None,
                })
                .collect();
            let iter: BoxIter<Ipv6Addr> = Box::new(v6.into_iter());
            Ok(iter)
        })
    }

    /// TXT records are how iroh's DNS discovery works, and there is no DNS discovery here.
    fn lookup_txt(&self, host: String) -> BoxFuture<Result<BoxIter<TxtRecordData>, DnsError>> {
        Box::pin(async move { Err(refusal(format!("no TXT lookups ({host})"))) })
    }

    fn clear_cache(&self) {}

    fn reset(&self) -> Box<dyn Resolver> {
        Box::new(self.clone())
    }
}

/// Everything about the endpoint except binding it, so the host test builds the same one.
///
/// `relays` is always the one relay; it is a parameter only so the test can hand over the QUIC
/// port its in-process relay chose.
fn endpoint_builder(secret: SecretKey, relay: &RelayUrl, relays: RelayMap) -> Builder {
    let mut net_report = NetReportConfig::default();
    // A plain-HTTP GET to the relay. The HTTPS latency probe stays: on a network that blocks
    // QUIC it is the only way to find the relay at all.
    net_report.captive_portal_check = false;

    iroh::Endpoint::builder(presets::Minimal)
        .secret_key(secret)
        .alpns(vec![ALPN.to_vec()])
        .relay_mode(RelayMode::Custom(relays))
        .dns_resolver(DnsResolver::custom(RelayOnlyResolver::for_relay(relay)))
        .net_report_config(net_report)
}

/// The query parameter a relay URL carries this install's relay access token in (ADR-15 §9
/// step 3, amended 2026-09-27). `@cosys/peer`'s `withRelayAccess` writes it; nothing else does.
const RELAY_TOKEN_PARAM: &str = "relay_token";

/// Splits the access token off a relay URL: the URL to dial, and the token, if there was one.
///
/// Every other query parameter is kept, in order. A URL with no token is returned as it came,
/// which is the development relay and any relay still admitting everyone. An empty token is
/// treated as none, so a build with no access key presents nothing rather than an empty header.
fn relay_access(relay_url: &str) -> Result<(RelayUrl, Option<String>), PeerError> {
    let relay: RelayUrl = relay_url
        .parse()
        .map_err(|error| PeerError::Bind { reason: format!("{error}") })?;
    if !relay.query_pairs().any(|(name, _)| name == RELAY_TOKEN_PARAM) {
        return Ok((relay, None));
    }

    let mut token = None;
    let kept: Vec<(String, String)> = relay
        .query_pairs()
        .filter_map(|(name, value)| {
            if name == RELAY_TOKEN_PARAM {
                if !value.is_empty() {
                    token = Some(value.into_owned());
                }
                None
            } else {
                Some((name.into_owned(), value.into_owned()))
            }
        })
        .collect();
    let mut url = (*relay).clone();
    if kept.is_empty() {
        url.set_query(None);
    } else {
        url.query_pairs_mut().clear().extend_pairs(kept);
    }
    Ok((RelayUrl::from(url), token))
}

/// The one-relay map, carrying the access token when there is one.
fn relay_map(relay: &RelayUrl, token: Option<String>) -> RelayMap {
    let config = iroh::RelayConfig::from(relay.clone());
    match token {
        Some(token) => RelayMap::from(config.with_auth_token(token)),
        None => RelayMap::from(config),
    }
}

#[derive(uniffi::Object)]
pub struct PeerEndpoint {
    endpoint: iroh::Endpoint,
    /// Kept so that a dial can name the relay: with no discovery service configured, an
    /// endpoint id on its own is a name with no address behind it.
    relay: RelayUrl,
}

#[uniffi::export(async_runtime = "tokio")]
impl PeerEndpoint {
    /// Binds this device's endpoint.
    ///
    /// `secret_key` is the transport key `@cosys/peer` derives from the identity
    /// (`deriveTransportSeed(identity, 'iroh/v1')`), never the identity itself: the key that
    /// signs grants and revocations does not enter a networking stack. The directory record,
    /// signed by the identity, is what says this endpoint belongs to it.
    ///
    /// `relay_url` is the one relay ADR-12 §4 names. It is not optional and there is no default,
    /// because a build that fell back to n0's public relays would ship an egress nobody decided.
    #[uniffi::constructor]
    pub async fn bind(secret_key: Vec<u8>, relay_url: String) -> Result<Arc<Self>, PeerError> {
        let bytes: [u8; 32] = secret_key
            .try_into()
            .map_err(|_| PeerError::BadKey { reason: "a secret key is 32 bytes".into() })?;
        // The relay's access token rides on the URL (ADR-15 §9 step 3, amended 2026-09-27), so
        // that this exported signature, and with it the generated bindings, did not change. It
        // is split off here and sent as iroh's `Authorization: Bearer` header; the URL iroh dials
        // and the resolver allows never carries it.
        let (relay, token) = relay_access(&relay_url)?;

        let endpoint = endpoint_builder(SecretKey::from_bytes(&bytes), &relay, relay_map(&relay, token))
            .bind()
            .await
            .map_err(|error| PeerError::Bind { reason: format!("{error}") })?;
        Ok(Arc::new(Self { endpoint, relay }))
    }

    /// This endpoint's public key, lowercase hex.
    pub fn endpoint_id(&self) -> String {
        self.endpoint.id().to_string()
    }

    /// Dials a peer by its endpoint id, through the relay; iroh upgrades to a direct path when
    /// the two phones can see each other.
    pub async fn connect(&self, node_id: String) -> Result<Arc<PeerConnection>, PeerError> {
        let id: EndpointId = node_id
            .parse()
            .map_err(|error| PeerError::BadKey { reason: format!("{error}") })?;
        let address = EndpointAddr::from_parts(id, [TransportAddr::Relay(self.relay.clone())]);
        let connection = self
            .endpoint
            .connect(address, ALPN)
            .await
            .map_err(|error| PeerError::Connect { reason: format!("{error}") })?;
        Ok(Arc::new(PeerConnection { connection }))
    }

    /// Waits for one incoming connection. Fails once the endpoint is closed.
    pub async fn accept(&self) -> Result<Arc<PeerConnection>, PeerError> {
        let incoming = self
            .endpoint
            .accept()
            .await
            .ok_or_else(|| PeerError::Connect { reason: "the endpoint was closed".into() })?;
        let connection = incoming
            .await
            .map_err(|error| PeerError::Connect { reason: format!("{error}") })?;
        Ok(Arc::new(PeerConnection { connection }))
    }

    pub async fn close(&self) {
        self.endpoint.close().await;
    }
}

#[derive(uniffi::Object)]
pub struct PeerConnection {
    connection: Connection,
}

#[uniffi::export(async_runtime = "tokio")]
impl PeerConnection {
    /// `direct` or `relay`: the path iroh has selected now, sampled rather than remembered, so
    /// that a relayed connection that became direct is reported as direct.
    pub fn path(&self) -> String {
        let paths = self.connection.paths();
        let direct = paths.iter().any(|path| path.is_selected() && path.is_ip());
        if direct { "direct".to_string() } else { "relay".to_string() }
    }

    /// The endpoint id the TLS handshake authenticated, lowercase hex.
    pub fn remote_endpoint_id(&self) -> String {
        self.connection.remote_id().to_string()
    }

    /// Closes the connection now, for a peer this device will not talk to.
    ///
    /// Only for refusals. A session's connection is let go by dropping it, which keeps it alive
    /// long enough for the last bytes sent to arrive; an explicit close does not wait for them.
    pub fn close(&self) {
        self.connection.close(1u32.into(), b"not paired");
    }

    pub async fn open_bi(&self) -> Result<Arc<PeerBiStream>, PeerError> {
        let (send, recv) = self
            .connection
            .open_bi()
            .await
            .map_err(|error| PeerError::Stream { reason: format!("{error}") })?;
        Ok(Arc::new(PeerBiStream::new(send, recv)))
    }

    pub async fn accept_bi(&self) -> Result<Arc<PeerBiStream>, PeerError> {
        let (send, recv) = self
            .connection
            .accept_bi()
            .await
            .map_err(|error| PeerError::Stream { reason: format!("{error}") })?;
        Ok(Arc::new(PeerBiStream::new(send, recv)))
    }
}

/// One bidirectional QUIC stream, as the four methods `packages/peer/src/transport.ts` names.
#[derive(uniffi::Object)]
pub struct PeerBiStream {
    send: Mutex<Option<SendStream>>,
    recv: Mutex<Option<RecvStream>>,
}

impl PeerBiStream {
    fn new(send: SendStream, recv: RecvStream) -> Self {
        Self { send: Mutex::new(Some(send)), recv: Mutex::new(Some(recv)) }
    }
}

#[uniffi::export(async_runtime = "tokio")]
impl PeerBiStream {
    pub async fn send(&self, bytes: Vec<u8>) -> Result<(), PeerError> {
        let mut guard = self.send.lock().await;
        let stream = guard
            .as_mut()
            .ok_or_else(|| PeerError::Stream { reason: "this side is finished".into() })?;
        stream
            .write_all(&bytes)
            .await
            .map_err(|error| PeerError::Stream { reason: format!("{error}") })
    }

    /// Reads up to `max` bytes, or `None` once the peer has finished sending.
    ///
    /// Returning `None` rather than an empty vector is what carries the half-close across the
    /// FFI — see the note in `transport.ts` about why a container cannot end without it.
    pub async fn receive(&self, max: u32) -> Result<Option<Vec<u8>>, PeerError> {
        let mut guard = self.recv.lock().await;
        let stream = guard
            .as_mut()
            .ok_or_else(|| PeerError::Stream { reason: "this side is closed".into() })?;
        let mut buffer = vec![0u8; max as usize];
        match stream.read(&mut buffer).await {
            Ok(Some(read)) => {
                buffer.truncate(read);
                Ok(Some(buffer))
            }
            Ok(None) => Ok(None),
            Err(error) => Err(PeerError::Stream { reason: format!("{error}") }),
        }
    }

    pub async fn finish(&self) -> Result<(), PeerError> {
        let mut guard = self.send.lock().await;
        if let Some(mut stream) = guard.take() {
            stream
                .finish()
                .map_err(|error| PeerError::Stream { reason: format!("{error}") })?;
        }
        Ok(())
    }

    pub async fn close(&self) {
        let _ = self.send.lock().await.take();
        let _ = self.recv.lock().await.take();
    }
}

#[cfg(test)]
mod tests;
