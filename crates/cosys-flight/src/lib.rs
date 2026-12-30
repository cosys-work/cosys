//! An Arrow Flight SQL server over DataFusion, bound to 127.0.0.1 only. Its tables are the Parquet
//! files in one directory, each named by its file's stem.
//!
//! Tickets are HMAC-signed and expiring: the payload (SQL, expiry, session) is signed with the
//! operator's token key before it leaves, and DoGet verifies the signature and expiry before
//! executing anything. The handshake returns no secret. Execution streams batches from one
//! DataFusion execution; FlightInfo answers from the plan schema without running the query.
//!
//! The server itself lives in `cosys-flight-core` (plain library, where its round-trip test links
//! without Node symbols); this crate is only the napi door `@cosys/arrow-flight` loads.

use napi_derive::napi;

fn bad(why: impl std::fmt::Display) -> napi::Error {
    napi::Error::from_reason(why.to_string())
}

/// Starts the server over `dir` on `port` (0 = OS-assigned) with a token in hex, and
/// resolves to a ready line that ends in the port. The server keeps running after this returns, until
/// the process ends.
#[napi]
pub async fn flight_serve(dir: String, port: u16, token_hex: String) -> Result<String, napi::Error> {
    let (addr, _handle) = cosys_flight_core::serve_on(dir, port, token_hex)
        .await
        .map_err(bad)?;
    Ok(format!("VT-FLIGHT-READY port={}", addr.port()))
}
