---
name: piroh
description: Connect two devices directly with piroh, the iroh endpoint that @cosys/peer uses as its transport. Use when writing Rust that opens a stream between paired devices, wiring createIrohTransport to a native binding, or finding out why a device cannot reach its relay.
---

# piroh

An endpoint that reaches one relay and the peers that relay introduces. It moves bytes. Pairing, sync
and encryption of rows are `@cosys/peer`'s work.

```rust
use piroh::{PeerEndpoint, PeerError};

async fn dial(secret: [u8; 32], relay: &str, peer_id: String, paired: &[String]) -> Result<(), PeerError> {
    let endpoint = PeerEndpoint::bind(secret.to_vec(), relay.into()).await?;
    let connection = endpoint.connect(peer_id).await?;
    if !paired.contains(&connection.remote_endpoint_id()) {
        connection.close(); // a stranger
        return Ok(());
    }
    let stream = connection.open_bi().await?;
    stream.send(b"hello".to_vec()).await?;
    stream.finish().await?;
    while stream.receive(64 * 1024).await?.is_some() {}
    endpoint.close().await;
    Ok(())
}
```

The other device calls `accept()`, then `accept_bi()`, and reads until `receive` gives `None`.

## Rules

- Pass a transport key, never the identity key. `@cosys/peer` derives one with `deriveTransportSeed`.
- There is no default relay. Name one: run `prelay`.
- Check `remote_endpoint_id()` against the paired peers on both sides. The crate keeps no list.
- Read until `None` before dropping a connection, or the last bytes may not arrive. `close()` is for a
  peer you refuse.
- A relay token goes on the relay URL as `relay_token`; `withRelayAccess` in `@cosys/peer` writes it.
- For React Native, generate a binding with `uniffi-bindgen-react-native` and hand it to
  `createIrohTransport`. Keep `panic = "unwind"`.

More: [piroh on crates.io](https://crates.io/crates/piroh).
