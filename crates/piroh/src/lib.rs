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
//!
//! ## With several relays
//!
//! `bind` takes more than one, separated by spaces, and `add_relay` and `remove_relay` change them
//! while the endpoint runs. It homes on whichever answers best, and moves on from one that is full
//! or gone (`rest`). **Relays do not talk to each other**, so
//! two devices meet only at a relay both can use: paired devices need one in common. A dial goes
//! through every relay in it, or through the ones the target names.
//!
//! ## With no relay
//!
//! An empty relay URL binds with an empty relay map: no relay, no name resolved, no probe. The
//! endpoint then reaches only the addresses a dial names (`<id>/<ip:port>,<ip:port>`), which is
//! how two devices on one network connect with no server at all. It never falls back to a
//! relay nobody gave it.

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, ToSocketAddrs};
use std::pin::Pin;
use std::sync::{Arc, RwLock};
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

/// The relays this endpoint may use now, shared by the dial, the resolver and the watch on its
/// home. Changing them wakes the watch.
#[derive(Debug, Clone, Default)]
struct Relays(Arc<(RwLock<Vec<Arc<iroh::RelayConfig>>>, tokio::sync::Notify)>);

impl Relays {
    fn new(list: Vec<(RelayUrl, Option<String>)>) -> Self {
        let relays = Self::default();
        relays.change(|held| held.extend(list.into_iter().map(|(url, token)| Arc::new(relay_config(&url, token)))));
        relays
    }

    fn list(&self) -> Vec<Arc<iroh::RelayConfig>> {
        self.0 .0.read().unwrap_or_else(|poisoned| poisoned.into_inner()).clone()
    }

    fn urls(&self) -> Vec<RelayUrl> {
        self.list().iter().map(|relay| relay.url.clone()).collect()
    }

    fn change(&self, how: impl FnOnce(&mut Vec<Arc<iroh::RelayConfig>>)) {
        how(&mut self.0 .0.write().unwrap_or_else(|poisoned| poisoned.into_inner()));
        self.0 .1.notify_one();
    }

    async fn changed(&self) {
        self.0 .1.notified().await;
    }
}

type BoxFuture<T> = Pin<Box<dyn std::future::Future<Output = T> + Send + 'static>>;

/// A DNS resolver that knows the relays' names.
///
/// Resolution goes through the platform's `getaddrinfo`, which on Android is the same path
/// `fetch` takes (netd, the per-app network, Private DNS if the patient turned it on). It is run
/// on a blocking thread because `getaddrinfo` blocks.
///
/// **Every other name is refused.** Nothing in this crate should need one: discovery is the
/// directory's signed record, and the relays are the only servers. A lookup for anything else is a
/// code path this file did not expect, and failing it is how the list stays that short.
#[derive(Debug, Clone)]
struct RelayOnlyResolver {
    relays: Relays,
}

fn host_name(host: &str) -> String {
    host.trim_end_matches('.').to_ascii_lowercase()
}

impl RelayOnlyResolver {
    /// The relay's own spelling of `host`, when it is a relay's name now. With no relay there is
    /// none, and an IP-literal relay needs none.
    fn relay_named(&self, host: &str) -> Option<String> {
        let asked = host_name(host);
        self.relays.urls().iter().any(|relay| relay.host_str().map(host_name).as_ref() == Some(&asked)).then_some(asked)
    }

    fn lookup(&self, host: String) -> BoxFuture<Result<Vec<IpAddr>, DnsError>> {
        // The relay's own name is what goes to the system, not the caller's spelling of it: a
        // trailing dot or odd case is the same name, and not every system resolver agrees.
        let relay = self.relay_named(&host);
        Box::pin(async move {
            let Some(relay) = relay else {
                return Err(refusal(format!("{host} is not a relay of this endpoint's, and those are the only names it resolves")));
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

/// A dial target: the endpoint id, the addresses it is known to be at, and the relays to reach it
/// through, the last two if any (`<id>[/<ip:port>,<ip:port>] [<relay> <relay>]`). A part that does
/// not parse is a bad target, not one silently dropped: a code read wrong should say so.
fn dial_target(target: &str) -> Result<(EndpointId, Vec<TransportAddr>, Vec<RelayUrl>), PeerError> {
    let (relays, first): (Vec<&str>, Vec<&str>) = target.split_whitespace().partition(|word| word.contains("://"));
    let relays = relays
        .into_iter()
        .map(|relay| relay_access(relay).map(|(url, _)| url).map_err(|_| PeerError::BadKey { reason: format!("{relay}: not a relay URL") }))
        .collect::<Result<_, _>>()?;
    let first = first.concat();
    let (id, addresses) = first.split_once('/').unwrap_or((&first, ""));
    let id = id.parse().map_err(|error| PeerError::BadKey { reason: format!("{error}") })?;
    let addresses = addresses
        .split(',')
        .map(str::trim)
        .filter(|address| !address.is_empty())
        .map(|address| {
            address
                .parse::<SocketAddr>()
                .map(TransportAddr::Ip)
                .map_err(|error| PeerError::BadKey { reason: format!("{address}: {error}") })
        })
        .collect::<Result<_, _>>()?;
    Ok((id, addresses, relays))
}

/// Everything about the endpoint except binding it, so the host test builds the same one.
///
/// `map` holds `relays` as they are now; it is a parameter of its own so the test can hand over the
/// QUIC port its in-process relay chose.
fn endpoint_builder(secret: SecretKey, relays: &Relays, map: RelayMap) -> Builder {
    let mut net_report = NetReportConfig::default();
    // A plain-HTTP GET to the relay. The HTTPS latency probe stays: on a network that blocks
    // QUIC it is the only way to find the relay at all.
    net_report.captive_portal_check = false;

    iroh::Endpoint::builder(presets::Minimal)
        .secret_key(secret)
        .alpns(vec![ALPN.to_vec()])
        .relay_mode(RelayMode::Custom(map))
        .dns_resolver(DnsResolver::custom(RelayOnlyResolver { relays: relays.clone() }))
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

/// Reads a bind's relays, separated by spaces, each with its token. A relay named twice is kept once.
fn relay_list(relay_urls: &str) -> Result<Vec<(RelayUrl, Option<String>)>, PeerError> {
    let mut list: Vec<(RelayUrl, Option<String>)> = Vec::new();
    for relay in relay_urls.split_whitespace() {
        let relay = relay_access(relay)?;
        if !list.iter().any(|(known, _)| *known == relay.0) {
            list.push(relay);
        }
    }
    Ok(list)
}

/// A relay as iroh takes it, carrying the access token when there is one.
fn relay_config(relay: &RelayUrl, token: Option<String>) -> iroh::RelayConfig {
    let config = iroh::RelayConfig::from(relay.clone());
    match token {
        Some(token) => config.with_auth_token(token),
        None => config,
    }
}

#[derive(uniffi::Object)]
pub struct PeerEndpoint {
    endpoint: iroh::Endpoint,
    /// Kept so that a dial can name the relays: with no discovery service configured, an
    /// endpoint id on its own is a name with no address behind it. Empty when bound without one.
    relays: Relays,
    _resting: rest::Resting,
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
    /// `relay_url` is the one relay ADR-12 §4 names. There is no default, because a build that
    /// fell back to n0's public relays would ship an egress nobody decided. **Empty is no relay**:
    /// the endpoint reaches only the addresses a dial names, until `add_relay`.
    ///
    /// **Several are separated by spaces**, each with its own token, and one that does not parse is
    /// an error. Paired devices need one in common: relays do not talk to each other.
    #[uniffi::constructor]
    pub async fn bind(secret_key: Vec<u8>, relay_url: String) -> Result<Arc<Self>, PeerError> {
        let bytes: [u8; 32] = secret_key
            .try_into()
            .map_err(|_| PeerError::BadKey { reason: "a secret key is 32 bytes".into() })?;
        let relays = Relays::new(relay_list(&relay_url)?);
        let map = relays.list().into_iter().collect();
        let endpoint = endpoint_builder(SecretKey::from_bytes(&bytes), &relays, map)
            .bind()
            .await
            .map_err(|error| PeerError::Bind { reason: format!("{error}") })?;
        let _resting = rest::watch(&endpoint, relays.clone(), rest::REST);
        Ok(Arc::new(Self { endpoint, relays, _resting }))
    }

    /// The relays this endpoint may use now, without their tokens.
    pub fn relays(&self) -> Vec<String> {
        self.relays.urls().iter().map(ToString::to_string).collect()
    }

    /// The relay this endpoint is connected to now and can be reached at, or none.
    pub fn home_relay(&self) -> Option<String> {
        use iroh::Watcher;
        let status = self.endpoint.home_relay_status().get();
        status.iter().find(|relay| relay.is_connected()).map(|relay| relay.url().to_string())
    }

    /// Takes up a relay while the endpoint runs, with its `relay_token` if it needs one. One it
    /// has already is taken up afresh, with the token given now. Open connections carry on.
    pub async fn add_relay(&self, relay_url: String) -> Result<(), PeerError> {
        let (url, token) = relay_access(relay_url.trim())?;
        let config = Arc::new(relay_config(&url, token));
        // First, so that its name resolves by the time iroh asks.
        self.relays.change(|held| {
            held.retain(|relay| relay.url != url);
            held.push(config.clone());
        });
        self.endpoint.insert_relay(url, config).await;
        Ok(())
    }

    /// Leaves a relay. If it was the home, the endpoint homes on another; with none left it
    /// reaches only the addresses a dial names. A session that ran through it may be lost.
    pub async fn remove_relay(&self, relay_url: String) -> Result<(), PeerError> {
        let (url, _) = relay_access(relay_url.trim())?;
        self.relays.change(|held| held.retain(|relay| relay.url != url));
        self.endpoint.remove_relay(&url).await;
        Ok(())
    }

    /// This endpoint's public key, lowercase hex.
    pub fn endpoint_id(&self) -> String {
        self.endpoint.id().to_string()
    }

    /// Dials a peer by its endpoint id, through the relay; iroh upgrades to a direct path when
    /// the two phones can see each other.
    ///
    /// `node_id` may carry the addresses the peer is known to be at, `<id>/<ip:port>,<ip:port>`,
    /// and those are dialled alongside the relay. With no relay they are the only way to reach
    /// it, so an id alone is refused at once rather than dialled at nothing.
    ///
    /// It may also name relays after a space, `<id> <relay> <relay>`, to go through those of this
    /// endpoint's relays and not all of them. One that is not this endpoint's is skipped, so a
    /// target can never add a host.
    pub async fn connect(&self, node_id: String) -> Result<Arc<PeerConnection>, PeerError> {
        let (id, mut addresses, named) = dial_target(&node_id)?;
        let through = self.relays.urls().into_iter().filter(|relay| named.is_empty() || named.contains(relay));
        addresses.extend(through.map(TransportAddr::Relay));
        if addresses.is_empty() {
            return Err(PeerError::Connect { reason: "no relay of this endpoint's and no address for that peer".into() });
        }
        let address = EndpointAddr::from_parts(id, addresses);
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

    /// Where a device on the same network can reach this endpoint, `ip:port`, for the app to hand
    /// to a paired peer. The crate announces them to nobody. The network's own addresses come
    /// before loopback. It can be empty for a moment after `bind`, while iroh looks them up, and
    /// it changes when the device joins another network.
    pub fn bound_addresses(&self) -> Vec<String> {
        let usable = |address: &SocketAddr| !address.ip().is_unspecified();
        let mut found: Vec<SocketAddr> = self.endpoint.addr().ip_addrs().copied().filter(usable).collect();
        if found.is_empty() {
            found = self.endpoint.bound_sockets().into_iter().filter(usable).collect();
        }
        found.sort_by_key(|address| (address.ip().is_loopback(), address.is_ipv6()));
        found.iter().map(ToString::to_string).collect()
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

mod rest;

#[cfg(test)]
mod tests;
