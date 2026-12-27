//! `prelay`: the operator's relay, which is `iroh-relay` 1.2.0 with one difference that matters.
//!
//! ADR-15 §9 step 3 left open who may use the relay; the founder closed it on 2026-09-27:
//! *"Only the app itself can use the relay(s). Don't maintain ids of registered installs."*
//! The stock binary can admit everyone, a fixed list of endpoint ids, a fixed list of shared
//! tokens, or whatever an HTTP endpoint says about an endpoint id (and only the id: it does not
//! forward the token). None of those is "a token derived for this endpoint, checked here with
//! no list", so this crate is the stock server library with that check (`access`) and a config
//! loader that reads the same TOML keys the stock binary does (`config`), minus the ones the operator
//! does not use.
//!
//! Server-side only: nothing in this crate is linked into the app.

pub mod access;
pub mod config;
pub mod http;
pub mod integrity;
