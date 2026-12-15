//! Cosys DataFusion over caller-supplied tables (ADR-0010 §2, plan task 7.1; Substrait added
//! 2026-12-15): tables arrive as JSON, SQL text or a Substrait plan runs over them, rows come
//! back as JSON. It holds nothing between calls and reaches no file and no network: the log
//! stays in the caller's storage box, and a query is a function of what it is handed. The napi
//! door in `cosys-datafusion` wraps this core; the round-trip test lives here because a cdylib
//! test binary cannot link Node symbols.
//!
//! Tables arrive as JSON: `{ "<name>": { "columns": [["<col>", "text" | "int" | "bool"], ...],
//! "rows": [[...], ...] } }`. Rows come back as a JSON array of objects, column by name, with
//! text, 64-bit integers (and unsigned and float aggregates), booleans and nulls.

use std::sync::Arc;

use datafusion::arrow::array::{
    Array, ArrayRef, BooleanArray, BooleanBuilder, Float64Array, Int64Array, Int64Builder,
    StringArray, StringBuilder, StringViewArray, UInt64Array,
};
use datafusion::arrow::datatypes::{DataType, Field, Schema};
use datafusion::arrow::record_batch::RecordBatch;
use datafusion::datasource::MemTable;
use datafusion::execution::context::SQLOptions;
use datafusion::prelude::SessionContext;
use serde_json::{Map, Value};

fn bad(why: impl std::fmt::Display) -> String {
    why.to_string()
}

fn column(kind: &str, rows: &[Value], i: usize) -> Result<(DataType, ArrayRef), String> {
    let cell = |row: &Value| {
        row.as_array()
            .and_then(|r| r.get(i))
            .cloned()
            .unwrap_or(Value::Null)
    };
    match kind {
        "text" => {
            let mut b = StringBuilder::new();
            for row in rows {
                match cell(row) {
                    Value::Null => b.append_null(),
                    Value::String(s) => b.append_value(s),
                    other => return Err(bad(format!("a text cell holds {other}"))),
                }
            }
            Ok((DataType::Utf8, Arc::new(b.finish())))
        }
        "int" => {
            let mut b = Int64Builder::new();
            for row in rows {
                match cell(row) {
                    Value::Null => b.append_null(),
                    Value::Number(n) => b.append_value(
                        n.as_i64()
                            .ok_or_else(|| bad("an int cell is not a 64-bit integer"))?,
                    ),
                    other => return Err(bad(format!("an int cell holds {other}"))),
                }
            }
            Ok((DataType::Int64, Arc::new(b.finish())))
        }
        "bool" => {
            let mut b = BooleanBuilder::new();
            for row in rows {
                match cell(row) {
                    Value::Null => b.append_null(),
                    Value::Bool(v) => b.append_value(v),
                    other => return Err(bad(format!("a bool cell holds {other}"))),
                }
            }
            Ok((DataType::Boolean, Arc::new(b.finish())))
        }
        other => Err(bad(format!("unknown column type {other}"))),
    }
}

fn table(spec: &Value) -> Result<MemTable, String> {
    let columns = spec
        .get("columns")
        .and_then(Value::as_array)
        .ok_or_else(|| bad("a table has no columns"))?;
    let rows = spec
        .get("rows")
        .and_then(Value::as_array)
        .ok_or_else(|| bad("a table has no rows"))?;
    let mut fields = Vec::new();
    let mut arrays = Vec::new();
    for (i, c) in columns.iter().enumerate() {
        let pair = c
            .as_array()
            .filter(|p| p.len() == 2)
            .ok_or_else(|| bad("a column is [name, type]"))?;
        let name = pair[0]
            .as_str()
            .ok_or_else(|| bad("a column name is text"))?;
        let kind = pair[1]
            .as_str()
            .ok_or_else(|| bad("a column type is text"))?;
        let (dt, array) = column(kind, rows, i)?;
        fields.push(Field::new(name, dt, true));
        arrays.push(array);
    }
    let schema = Arc::new(Schema::new(fields));
    let batch = RecordBatch::try_new(schema.clone(), arrays).map_err(bad)?;
    MemTable::try_new(schema, vec![vec![batch]]).map_err(bad)
}

fn cell(array: &dyn Array, i: usize) -> Result<Value, String> {
    if array.is_null(i) {
        return Ok(Value::Null);
    }
    let any = array.as_any();
    if let Some(a) = any.downcast_ref::<StringArray>() {
        return Ok(Value::String(a.value(i).to_string()));
    }
    if let Some(a) = any.downcast_ref::<StringViewArray>() {
        return Ok(Value::String(a.value(i).to_string()));
    }
    if let Some(a) = any.downcast_ref::<Int64Array>() {
        return Ok(Value::from(a.value(i)));
    }
    if let Some(a) = any.downcast_ref::<UInt64Array>() {
        return Ok(Value::from(a.value(i)));
    }
    if let Some(a) = any.downcast_ref::<BooleanArray>() {
        return Ok(Value::Bool(a.value(i)));
    }
    if let Some(a) = any.downcast_ref::<Float64Array>() {
        return Ok(serde_json::Number::from_f64(a.value(i))
            .map(Value::Number)
            .unwrap_or(Value::Null));
    }
    Err(bad(format!(
        "a result column of type {} is not supported",
        array.data_type()
    )))
}


async fn context(tables: &str) -> Result<SessionContext, String> {
    let parsed: Value = serde_json::from_str(tables).map_err(bad)?;
    let specs = parsed
        .as_object()
        .ok_or_else(|| bad("tables are an object by name"))?;
    let ctx = SessionContext::new();
    for (name, spec) in specs {
        ctx.register_table(name.as_str(), Arc::new(table(spec)?))
            .map_err(bad)?;
    }
    Ok(ctx)
}

fn rows_json(batches: &[RecordBatch]) -> Result<String, String> {
    let mut out = Vec::new();
    for batch in batches {
        let schema = batch.schema();
        for i in 0..batch.num_rows() {
            let mut row = Map::new();
            for (f, col) in schema.fields().iter().zip(batch.columns()) {
                row.insert(f.name().clone(), cell(col.as_ref(), i)?);
            }
            out.push(Value::Object(row));
        }
    }
    serde_json::to_string(&out).map_err(bad)
}

/// Runs `sql` over the tables in `tables` (JSON, as the module says) and answers the rows as JSON.
/// Queries only: no DDL (an external table would read a file), no DML, no SET.
pub async fn execute_sql(tables: &str, sql: &str) -> Result<String, String> {
    let ctx = context(tables).await?;
    let read_only = SQLOptions::new()
        .with_allow_ddl(false)
        .with_allow_dml(false)
        .with_allow_statements(false);
    let batches = ctx
        .sql_with_options(sql, read_only)
        .await
        .map_err(bad)?
        .collect()
        .await
        .map_err(bad)?;
    rows_json(&batches)
}

/// Runs a Substrait plan (protobuf bytes) over the same tables, with the same row answer as the
/// SQL it was produced from. The plan is turned into a DataFusion logical plan against these
/// tables; a plan naming a table that is not supplied is refused by the consumer.
pub async fn execute_substrait(tables: &str, plan_bytes: &[u8]) -> Result<String, String> {
    let ctx = context(tables).await?;
    let plan = datafusion_substrait::serializer::deserialize_bytes(plan_bytes).map_err(bad)?;
    let logical = datafusion_substrait::logical_plan::consumer::from_substrait_plan(
        &ctx.state(),
        &plan,
    )
    .await
    .map_err(bad)?;
    let batches = datafusion::dataframe::DataFrame::new(ctx.state(), logical)
        .collect()
        .await
        .map_err(bad)?;
    rows_json(&batches)
}

/// Produces Substrait plan bytes for `sql` over the same tables (the producer half, for clients
/// and tests that carry plans instead of SQL text).
pub async fn sql_to_substrait(tables: &str, sql: &str) -> Result<Vec<u8>, String> {
    let ctx = context(tables).await?;
    datafusion_substrait::serializer::serialize_bytes(sql, &ctx)
        .await
        .map_err(bad)
}

#[cfg(test)]
mod tests {
    use super::*;

    const TABLES: &str = r#"{
        "t": {
            "columns": [["a", "int"], ["b", "text"]],
            "rows": [[1, "a"], [2, "b"], [3, "c"]]
        }
    }"#;

    #[tokio::test]
    async fn substrait_round_trip_matches_sql() {
        let sql = "SELECT b FROM t WHERE a > 1";
        let via_sql = execute_sql(TABLES, sql).await.unwrap();
        let plan = sql_to_substrait(TABLES, sql).await.unwrap();
        assert!(!plan.is_empty());
        let via_substrait = execute_substrait(TABLES, &plan).await.unwrap();
        assert_eq!(via_substrait, via_sql);
        assert_eq!(via_sql, r#"[{"b":"b"},{"b":"c"}]"#);
    }

    #[tokio::test]
    async fn substrait_garbage_is_refused() {
        assert!(execute_substrait(TABLES, b"not a plan").await.is_err());
    }
}
