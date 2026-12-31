---
name: prelay
description: Run prelay, the iroh relay that admits only your own app's builds. Use when setting up or configuring the relay two devices meet at, making or rotating its access keys, or when a device's relay token is refused.
---

# prelay

Two devices meet at the relay and move to a direct path when they can see each other. Until then it
carries their encrypted traffic.

```sh
cargo install prelay --locked
prelay --dev                          # plain HTTP on port 3340, for a relay on your own network
echo "r1=$(openssl rand -hex 32)"     # a release key, one line of the keys file
prelay --config-path /etc/relay.toml
prelay --mint r1 <endpoint id>        # the token a build with that key presents
```

A small `relay.toml`:

```toml
http_bind_addr = "[::]:80"
enable_quic_addr_discovery = true
enable_metrics = false

[tls]
cert_mode = "LetsEncrypt"
hostname = "relay.example.org"
contact = "ops@example.org"
https_bind_addr = "[::]:443"

[access]
keys_file = "/etc/relay-access.keys"
```

Open TCP 443 and UDP 7842, and TCP 80 for the certificate.

An app can be the relay for its paired devices while it runs: `prelay::paired::PairedRelay::start(addr, ids)`.

## Rules

- Several relays need no knowledge of each other: the devices hold the list. Set `[limits] full_at`, so a full
  one sends devices to the next. Never put a load balancer in front: two devices at different relays cannot meet.
- Add a release's key to the relay before that release ships. Remove an old one when few installs use
  it; those installs lose the direct path.
- The key is inside every build, so it keeps strangers out and proves nothing about a modified app.
- `mode = "everyone"` admits any caller. Use it only for development on your own network.
- Keep the keys file at mode 600 and out of version control.
- Keep `prelay` and `piroh` on versions built against the same `iroh-relay`.

More: [prelay on crates.io](https://crates.io/crates/prelay).
