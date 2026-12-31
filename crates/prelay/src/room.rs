//! **A full relay says so, and the device goes to another.** Past `[limits] full_at` connections
//! this relay refuses a new one with the reason `full`. The device leaves it for a while and homes
//! on the next relay it has (`piroh`'s `rest`). Nobody already connected is dropped.
//!
//! It needs no list of the other relays. Anyone may run one, and each person chooses which their
//! devices use, so no relay could know where a device goes next.
//!
//! Going silent on the latency probes instead would move everyone at once, since a probe does not
//! say who asks, and they would all come back together.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

use iroh_base::EndpointId;
use iroh_relay::server::{Access, AccessControl, ClientRequest, ConnectionId, DynAccessControl};

/// What a refused device is told. It says nothing a stranger could use.
pub const FULL: &str = "full";

/// The access check behind the count. The count is of connections, so a device reconnecting before
/// its old connection is dropped is briefly two.
#[derive(Debug)]
pub struct Room {
    inner: Arc<dyn DynAccessControl>,
    full_at: usize,
    held: AtomicUsize,
}

impl Room {
    pub fn new(inner: Arc<dyn DynAccessControl>, full_at: usize) -> Self {
        Self { inner, full_at, held: AtomicUsize::new(0) }
    }
}

impl AccessControl for Room {
    async fn on_connect(&self, request: &ClientRequest) -> Access {
        // The place is taken before the check, so two that arrive together do not both get the last.
        if self.held.fetch_add(1, Ordering::Relaxed) >= self.full_at {
            self.held.fetch_sub(1, Ordering::Relaxed);
            tracing::debug!("full: a device was sent to its next relay");
            return Access::Deny { reason: Some(FULL.into()) };
        }
        let access = self.inner.on_connect(request).await;
        if access != Access::Allow {
            self.held.fetch_sub(1, Ordering::Relaxed);
        }
        access
    }

    fn on_disconnect(&self, endpoint_id: EndpointId, connection_id: ConnectionId) {
        self.held.fetch_sub(1, Ordering::Relaxed);
        self.inner.on_disconnect(endpoint_id, connection_id);
    }
}
