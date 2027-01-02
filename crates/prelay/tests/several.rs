//! A full relay, and a relay inside an app, each with real relay clients.

use std::net::{Ipv4Addr, SocketAddr};
use std::sync::Arc;

use iroh_base::{RelayUrl, SecretKey};
use iroh_relay::client::{Client, ClientBuilder};
use iroh_relay::server::{AllowAll, Server};
use prelay::config::{server_config, Config};
use prelay::paired::PairedRelay;

const ANY: SocketAddr = SocketAddr::new(std::net::IpAddr::V4(Ipv4Addr::LOCALHOST), 0);

async fn connect(addr: SocketAddr, secret: &SecretKey) -> Option<Client> {
    let tls = rustls::ClientConfig::builder_with_provider(Arc::new(rustls::crypto::ring::default_provider()))
        .with_safe_default_protocol_versions()
        .expect("ring supports the defaults")
        .with_root_certificates(rustls::RootCertStore::empty())
        .with_no_client_auth();
    let url: RelayUrl = format!("http://{addr}").parse().expect("url");
    ClientBuilder::new(url, secret.clone(), iroh_dns::dns::DnsResolver::new()).tls_client_config(tls).connect().await.ok()
}

fn id(secret: &SecretKey) -> String {
    secret.public().to_string()
}

#[tokio::test]
async fn a_full_relay_refuses_a_new_device_and_drops_nobody() {
    let config = Config::parse("http_bind_addr = \"127.0.0.1:0\"\n[limits]\nfull_at = 1").expect("parses");
    let (one, two) = (SecretKey::from_bytes(&[1; 32]), SecretKey::from_bytes(&[2; 32]));
    let built = server_config(&config, false, Arc::new(AllowAll)).await.expect("builds");
    let server = Server::spawn(built).await.expect("starts");
    let addr = server.http_addr().expect("http");

    let held = connect(addr, &one).await.expect("there is room");
    assert!(connect(addr, &two).await.is_none(), "full");

    // Room again once the first has gone.
    drop(held);
    let mut back = false;
    for _ in 0..50 {
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        if connect(addr, &two).await.is_some() {
            back = true;
            break;
        }
    }
    assert!(back, "admitted once there is room");
}

#[tokio::test]
async fn an_app_relays_for_its_paired_devices_only_and_cuts_off_one_that_is_unpaired() {
    let [phone, laptop, stranger] = [1u8, 2, 3].map(|n| SecretKey::from_bytes(&[n; 32]));
    let relay = PairedRelay::start(ANY, [id(&phone)]).await.expect("starts");
    let addr = relay.addr();
    assert!(connect(addr, &phone).await.is_some());
    assert!(connect(addr, &stranger).await.is_none(), "a stranger is refused");
    assert!(connect(addr, &laptop).await.is_none(), "not paired yet");

    let relay = relay.set([id(&phone), id(&laptop)]).await.expect("adds");
    let mut open = connect(addr, &laptop).await.expect("admitted now");

    let relay = relay.set([id(&phone)]).await.expect("takes one off");
    assert_eq!(relay.addr(), addr, "the others find it where it was");
    let ended = tokio::time::timeout(std::time::Duration::from_secs(5), async {
        use n0_future::StreamExt;
        while let Some(Ok(_)) = open.next().await {}
    })
    .await;
    assert!(ended.is_ok(), "its open connection ended");
    assert!(connect(addr, &laptop).await.is_none());
    assert!(connect(addr, &phone).await.is_some());

    relay.stop().await.expect("stops");
    assert!(connect(addr, &phone).await.is_none(), "gone when it is turned off");
}
