//! **A relay that runs inside an app, for that person's paired devices and nobody else.** The app
//! starts it when the person turns it on and it is gone when the app closes: it keeps no key, no
//! file and no list between runs.
//!
//! **No token.** The relay's handshake has already proved the caller holds that endpoint's key, so
//! being on the list is enough. The connection between two devices stays encrypted end to end;
//! what this one learns is which of its devices connect, when and how much. It listens over plain
//! HTTP, because a computer at home has no certificate, so the network it is on can see that too.
//!
//! Nothing here writes an id down, in a log or anywhere else.

use std::collections::HashSet;
use std::net::SocketAddr;
use std::sync::{Arc, RwLock};

use iroh_relay::server::{Access, AccessControl, ClientRequest, RelayConfig, Server, ServerConfig};

/// The most devices one app relays for.
pub const MAX_PAIRED: usize = 4096;

/// The endpoint ids admitted. A clone is a handle on the same list.
#[derive(Clone, Default)]
pub struct Paired(Arc<RwLock<HashSet<String>>>);

impl std::fmt::Debug for Paired {
    // A count, never the ids.
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Paired").field("devices", &self.ids().len()).finish()
    }
}

impl Paired {
    pub fn new(ids: impl IntoIterator<Item = String>) -> Result<Self, String> {
        let paired = Self::default();
        paired.set(read(ids)?);
        Ok(paired)
    }

    fn ids(&self) -> std::sync::RwLockReadGuard<'_, HashSet<String>> {
        self.0.read().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn set(&self, ids: HashSet<String>) {
        *self.0.write().unwrap_or_else(|poisoned| poisoned.into_inner()) = ids;
    }

    pub fn admits(&self, endpoint_id: &str) -> bool {
        self.ids().contains(endpoint_id)
    }
}

fn read(ids: impl IntoIterator<Item = String>) -> Result<HashSet<String>, String> {
    let ids: HashSet<String> = ids.into_iter().collect();
    if ids.len() > MAX_PAIRED {
        return Err(format!("an app relays for {MAX_PAIRED} devices at most"));
    }
    if !ids.iter().all(|id| id.len() == 64 && id.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))) {
        return Err("an endpoint id is 64 lowercase hex".into());
    }
    Ok(ids)
}

impl AccessControl for Paired {
    async fn on_connect(&self, request: &ClientRequest) -> Access {
        if self.admits(&request.endpoint_id().to_string()) {
            Access::Allow
        } else {
            tracing::debug!("a caller this device is not paired with was refused");
            Access::Deny { reason: None }
        }
    }
}

/// The relay while it runs. Dropping it stops it.
#[derive(Debug)]
pub struct PairedRelay {
    server: Server,
    devices: Paired,
    addr: SocketAddr,
}

impl PairedRelay {
    /// Starts it for these endpoint ids. This device's own id belongs among them, if it is to be
    /// reached here too. Port 0 picks one.
    pub async fn start(listen: SocketAddr, ids: impl IntoIterator<Item = String>) -> Result<Self, String> {
        let devices = Paired::new(ids)?;
        let (server, addr) = spawn(listen, &devices).await?;
        Ok(Self { server, devices, addr })
    }

    /// Where it listens.
    pub fn addr(&self) -> SocketAddr {
        self.addr
    }

    /// Changes whom it admits. **A device taken off is cut off now**: an open connection is not
    /// asked again, so the relay starts afresh on the same port and the others reconnect. Adding
    /// one disturbs nobody. A list that does not read changes nothing.
    ///
    /// If it cannot start again it is stopped, and the error says why.
    pub async fn set(self, ids: impl IntoIterator<Item = String>) -> Result<Self, String> {
        let ids = read(ids)?;
        if self.devices.ids().is_subset(&ids) {
            self.devices.set(ids);
            return Ok(self);
        }
        let Self { server, addr, .. } = self;
        server.shutdown().await.map_err(|e| e.to_string())?;
        Self::start(addr, ids).await
    }

    /// Stops it. Every connection through it ends.
    pub async fn stop(self) -> Result<(), String> {
        self.server.shutdown().await.map_err(|e| e.to_string())
    }
}

async fn spawn(listen: SocketAddr, devices: &Paired) -> Result<(Server, SocketAddr), String> {
    let mut relay = RelayConfig::new(listen);
    relay.access = Arc::new(devices.clone());
    let mut config = ServerConfig::default();
    config.relay = Some(relay);
    let server = Server::spawn(config).await.map_err(|e| format!("the relay did not start: {e}"))?;
    let addr = server.http_addr().ok_or("the relay has no address")?;
    Ok((server, addr))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_list_that_does_not_read_is_refused_and_no_id_is_printed() {
        assert!(Paired::new(["AB".repeat(32)]).is_err());
        assert!(Paired::new((0..=MAX_PAIRED).map(|n| format!("{n:064x}"))).is_err());
        let paired = Paired::new(["cd".repeat(32)]).expect("reads");
        assert!(paired.admits(&"cd".repeat(32)) && !paired.admits(&"ab".repeat(32)));
        assert!(!format!("{paired:?}").contains("cdcd"));
    }
}
