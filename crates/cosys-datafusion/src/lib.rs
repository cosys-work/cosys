//! Cosys DataFusion over caller-supplied tables (ADR-0010 §2, plan task 7.1; Substrait added
//! 2026-12-15): the thin napi door over `cosys-datafusion-core`, which holds the engine, the
//! table decoding, and the Substrait produce/consume paths (and their tests) without Node
//! symbols. Tables arrive as JSON: `{ "<name>": { "columns": [["<col>", "text" | "int" | "real" |
//! "bool"], ...], "rows": [[...], ...] } }`, or as batches of columns held between calls. Rows come
//! back as a JSON array of objects.

use cosys_datafusion_core::{Batch as Rows, Column as Laid, Held};
use napi::bindgen_prelude::{Buffer, ClassInstance, PromiseRaw, Uint32Array};
use napi::Env;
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

/// One column as Arrow lays it out. The core says what each part holds.
#[napi(object, object_to_js = false)]
pub struct Column {
    pub name: String,
    #[napi(js_name = "type")]
    pub kind: String,
    pub data: Buffer,
    pub offsets: Option<Buffer>,
    pub valid: Option<Buffer>,
}

/// Rows held here until JavaScript lets go of them.
#[napi]
pub struct Batch(Rows);

#[napi]
impl Batch {
    #[napi(constructor)]
    pub fn new(rows: u32, columns: Vec<Column>) -> napi::Result<Self> {
        let laid: Vec<Laid> = columns
            .iter()
            .map(|c| Laid {
                name: &c.name,
                kind: &c.kind,
                data: &c.data,
                offsets: c.offsets.as_deref(),
                valid: c.valid.as_deref(),
            })
            .collect();
        Rows::new(rows as usize, &laid).map(Batch).map_err(bad)
    }
}

/// A batch of the table with this name, and which of its rows to read.
#[napi(object, object_to_js = false)]
pub struct Part<'env> {
    pub table: String,
    pub batch: ClassInstance<'env, Batch>,
    pub rows: Option<Uint32Array>,
}

/// Runs a Substrait plan over batches, answering as `query_substrait` does.
#[napi]
pub fn query_batches<'env>(
    env: &'env Env,
    parts: Vec<Part<'env>>,
    plan: Buffer,
) -> napi::Result<PromiseRaw<'env, String>> {
    let mut tables: Vec<Held> = Vec::new();
    for p in parts {
        let read = (p.batch.0.clone(), p.rows.map(|r| r.to_vec()));
        match tables.iter_mut().find(|(name, _)| *name == p.table) {
            Some((_, all)) => all.push(read),
            None => tables.push((p.table, vec![read])),
        }
    }
    let plan = plan.to_vec();
    env.spawn_future(async move {
        cosys_datafusion_core::execute_batches(tables, &plan)
            .await
            .map_err(bad)
    })
}
