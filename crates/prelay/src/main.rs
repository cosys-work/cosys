//! `prelay [--dev] [--config-path <relay.toml>]`
//!
//! `prelay --mint <kid> <endpoint id>` prints the token an app on that release would present
//! for that endpoint, from the keys this relay is configured with, and exits. It is the
//! operator's check that a keys file and a build agree; it opens no socket.

use std::path::PathBuf;

use prelay::config::{self, AccessEnv, Config};
use tracing_subscriber::{prelude::*, EnvFilter};

struct Cli {
    dev: bool,
    config_path: Option<PathBuf>,
    mint: Option<(String, String)>,
}

fn parse_args() -> Result<Cli, String> {
    let mut cli = Cli { dev: false, config_path: None, mint: None };
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--dev" => cli.dev = true,
            "--config-path" | "-c" => {
                cli.config_path = Some(args.next().ok_or("--config-path needs a path")?.into());
            }
            "--mint" => {
                let kid = args.next().ok_or("--mint needs a key name and an endpoint id")?;
                let id = args.next().ok_or("--mint needs a key name and an endpoint id")?;
                cli.mint = Some((kid, id));
            }
            "--help" | "-h" => {
                return Err("usage: prelay [--dev] [--config-path <relay.toml>] | --mint <kid> <endpoint id>".into());
            }
            other => return Err(format!("unknown argument {other:?}")),
        }
    }
    Ok(cli)
}

#[tokio::main]
async fn main() -> Result<(), String> {
    tracing_subscriber::registry()
        .with(tracing_subscriber::fmt::layer().with_writer(std::io::stderr))
        .with(EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info")))
        .init();
    rustls::crypto::ring::default_provider()
        .install_default()
        .map_err(|_| "could not install the ring crypto provider")?;

    let cli = parse_args()?;
    let config = match &cli.config_path {
        Some(path) => {
            let text = std::fs::read_to_string(path).map_err(|e| format!("{}: {e}", path.display()))?;
            Config::parse(&text)?
        }
        None => Config::default(),
    };
    let env = AccessEnv::from_process();

    if let Some((kid, endpoint_id)) = cli.mint {
        let keys = config::load_keys(&config.access, env.keys)?;
        let token = keys.mint(&kid, &endpoint_id).ok_or(format!("no key named {kid}"))?;
        println!("{token}");
        return Ok(());
    }

    let built = config::access_control(&config.access, env)?;
    // The access routes (a nonce, then a pass) start before the relay, so a relay that cannot
    // serve them does not start at all. Plain HTTP only under `--dev`.
    if let Some(service) = built.service {
        let addr = config::access_addr(&config);
        let tls = if cli.dev { None } else { Some(config::access_tls(&config).await?) };
        let listener = tokio::net::TcpListener::bind(addr)
            .await
            .map_err(|e| format!("the access routes could not listen on {addr}: {e}"))?;
        tracing::info!(%addr, tls = tls.is_some(), "relay access routes listening");
        tokio::spawn(prelay::http::serve(listener, tls, std::sync::Arc::new(service)));
    }
    let server_config = config::server_config(&config, cli.dev, built.control).await?;
    let mut server = iroh_relay::server::Server::spawn(server_config)
        .await
        .map_err(|e| format!("the relay did not start: {e}"))?;
    if let Some(addr) = server.http_addr() {
        tracing::info!(%addr, "relay listening (http)");
    }
    if let Some(addr) = server.https_addr() {
        tracing::info!(%addr, "relay listening (https)");
    }

    tokio::select! {
        biased;
        _ = tokio::signal::ctrl_c() => (),
        _ = server.join() => (),
    }
    server.shutdown().await.map_err(|e| format!("{e}"))?;
    Ok(())
}
