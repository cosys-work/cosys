//! Cosys DataFusion over caller-supplied tables (ADR-0010 §2, plan task 7.1; Substrait added
//! 2026-12-15): the thin napi door over `cosys-datafusion-core`, which holds the engine, the
//! table decoding, and the Substrait produce/consume paths (and their tests) without Node
//! symbols. Tables arrive as JSON: `{ "<name>": { "columns": [["<col>", "text" | "int" |
//! "bool"], ...], "rows": [[...], ...] } }`. Rows come back as a JSON array of objects.

use napi::bindgen_prelude::Buffer;
use napi_derive::napi;

fn bad(why: impl std::fmt::Display) -> napi::Error {
    napi::Error::from_reason(why.to_string())
}

/// Runs `sql` over the tables in `tables` (JSON, as the module says) and answers the rows as JSON.
#[napi]
pub async fn query(tables: String, sql: String) -> napi::Result<String> {
    cosys_datafusion_core::execute_sql(&tables, &sql)
        .await
        .map_err(bad)
}

/// Runs a Substrait plan (the `plan` bytes) over the same tables, answering the same JSON rows
/// as the SQL it was produced from.
#[napi]
pub async fn query_substrait(tables: String, plan: Buffer) -> napi::Result<String> {
    cosys_datafusion_core::execute_substrait(&tables, &plan)
        .await
        .map_err(bad)
}

/// Produces Substrait plan bytes for `sql` over the same tables.
#[napi]
pub async fn sql_to_substrait(tables: String, sql: String) -> napi::Result<Buffer> {
    let bytes = cosys_datafusion_core::sql_to_substrait(&tables, &sql)
        .await
        .map_err(bad)?;
    Ok(Buffer::from(bytes))
}
