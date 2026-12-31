//! **Moving on from a relay that will not have this endpoint, or is gone.** iroh leaves its home
//! relay only when a later report finds the latency probes unanswered. That misses a relay that is
//! full, which still answers them, and is slow to notice one that was switched off. So a home that
//! refuses is set aside for [`REST`], and one whose connection keeps failing for [`GONE_AFTER`] is
//! set aside for [`GONE_REST`]. iroh then homes on the best of the others. Afterwards the relay is
//! one of the choices again.
//!
//! The last relay is never set aside, so an endpoint with one relay, or with no network, behaves
//! as iroh does by itself.

use std::collections::HashMap;
use std::time::Duration;

use iroh::{RelayUrl, Watcher};
use tokio::time::Instant;

use super::Relays;

/// How long a relay that refused is left. Long enough that a full relay is not asked again by
/// everyone at once.
pub(crate) const REST: Duration = Duration::from_secs(30 * 60);

/// How long a home's connection may keep failing before the endpoint moves: past a reconnect.
const GONE_AFTER: Duration = Duration::from_secs(3);

/// How long a relay that was gone is left. Short, because iroh homes on it only once it answers.
const GONE_REST: Duration = Duration::from_secs(60);

/// Ends the watch with the endpoint it belongs to.
pub(crate) struct Resting(tokio::task::JoinHandle<()>);

impl Drop for Resting {
    fn drop(&mut self) {
        self.0.abort();
    }
}

/// Watches `endpoint`'s home. With fewer than two relays there is nothing to do until one is added.
pub(crate) fn watch(endpoint: &iroh::Endpoint, relays: Relays, rest: Duration) -> Resting {
    Resting(tokio::spawn(run(endpoint.clone(), relays, rest)))
}

async fn run(endpoint: iroh::Endpoint, changing: Relays, rest: Duration) {
    let mut status = endpoint.home_relay_status();
    // Relays set aside, and until when; homes whose connection is failing, and since when.
    let mut resting: HashMap<RelayUrl, Instant> = HashMap::new();
    let mut failing: HashMap<RelayUrl, Instant> = HashMap::new();
    loop {
        let now = Instant::now();
        let relays = changing.list();
        resting.retain(|url, _| relays.iter().any(|relay| relay.url == *url));
        let back: Vec<RelayUrl> = resting.iter().filter(|(_, until)| **until <= now).map(|(url, _)| url.clone()).collect();
        for url in back {
            resting.remove(&url);
            failing.remove(&url);
            if let Some(relay) = relays.iter().find(|relay| relay.url == url) {
                endpoint.insert_relay(url, relay.clone()).await;
            }
        }

        let current = status.get();
        failing.retain(|url, _| current.iter().any(|relay| relay.url() == url && !relay.is_connected()));
        for relay in current.iter().filter(|relay| !relay.is_connected() && relay.last_error().is_some()) {
            let url = relay.url();
            let since = *failing.entry(url.clone()).or_insert(now);
            let refused = relay.auth_denied_reason().is_some();
            if (!refused && now < since + GONE_AFTER) || resting.contains_key(url)
                || !relays.iter().any(|relay| relay.url == *url) || resting.len() + 1 >= relays.len() {
                continue;
            }
            resting.insert(url.clone(), now + if refused { rest } else { GONE_REST });
            endpoint.remove_relay(url).await;
        }

        let waiting = failing.iter().filter(|(url, _)| !resting.contains_key(*url)).map(|(_, since)| *since + GONE_AFTER);
        // With nothing to move to, a failing home is not looked at again until its status changes.
        let due = resting.values().copied().chain(waiting.filter(|at| *at > now)).min();
        tokio::select! {
            _ = endpoint.closed() => return,
            _ = changing.changed() => {}
            next = status.updated() => if next.is_err() { return },
            _ = async { tokio::time::sleep_until(due.expect("only when something is due")).await }, if due.is_some() => {}
        }
    }
}
