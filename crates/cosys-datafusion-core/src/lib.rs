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
use prost::Message;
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


/// Queries only, for SQL and Substrait plans alike: no DDL (an external table would read a file),
/// no DML or COPY (they write), no SET.
fn read_only() -> SQLOptions {
    SQLOptions::new()
        .with_allow_ddl(false)
        .with_allow_dml(false)
        .with_allow_statements(false)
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
/// Queries only: no DDL (an external table would read a file), no DML or COPY, no SET.
pub async fn execute_sql(tables: &str, sql: &str) -> Result<String, String> {
    let ctx = context(tables).await?;
    let batches = ctx
        .sql_with_options(sql, read_only())
        .await
        .map_err(bad)?
        .collect()
        .await
        .map_err(bad)?;
    rows_json(&batches)
}

/// Runs a Substrait plan (protobuf bytes) over the same tables, with the same row answer as the
/// SQL it was produced from. The plan is turned into a DataFusion logical plan against these
/// tables: a read is resolved by table name among them (a local-files read keeps only the file's
/// last name), so a plan opens no file, and one naming a table that is not supplied is refused.
/// The plan is then held to the same read-only rule as SQL before it runs.
pub async fn execute_substrait(tables: &str, plan_bytes: &[u8]) -> Result<String, String> {
    let ctx = context(tables).await?;
    let plan = datafusion_substrait::serializer::deserialize_bytes(plan_bytes).map_err(bad)?;
    let logical = datafusion_substrait::logical_plan::consumer::from_substrait_plan(
        &ctx.state(),
        &plan,
    )
    .await
    .map_err(bad)?;
    read_only().verify_plan(&logical).map_err(bad)?;
    let batches = datafusion::dataframe::DataFrame::new(ctx.state(), logical)
        .collect()
        .await
        .map_err(bad)?;
    rows_json(&batches)
}

/// Produces Substrait plan bytes for `sql` over the same tables (the producer half, for clients
/// and tests that carry plans instead of SQL text). The SQL is planned under the same read-only
/// rule first, so nothing it names is defined or run while the plan is made.
pub async fn sql_to_substrait(tables: &str, sql: &str) -> Result<Vec<u8>, String> {
    let ctx = context(tables).await?;
    let logical = ctx
        .sql_with_options(sql, read_only())
        .await
        .map_err(bad)?
        .into_optimized_plan()
        .map_err(bad)?;
    let plan = datafusion_substrait::logical_plan::producer::to_substrait_plan(&logical, &ctx.state())
        .map_err(bad)?;
    Ok(plan.encode_to_vec())
}

#[cfg(test)]
mod tests {
    use super::*;
    use datafusion_substrait::substrait::proto as sp;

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

    /// Queries only, for plans as for SQL: a statement that would define a table (and so could read
    /// a file), write, or change the session gets neither rows nor a plan.
    #[tokio::test]
    async fn writing_statements_get_no_rows_and_no_plan() {
        for sql in [
            "CREATE EXTERNAL TABLE leak STORED AS CSV LOCATION '/etc/passwd'",
            "CREATE TABLE copied AS SELECT a FROM t",
            "INSERT INTO t VALUES (9, 'z')",
            "SET datafusion.execution.batch_size = 1",
            "COPY (SELECT a FROM t) TO '/tmp/cosys-datafusion-copy.csv'",
        ] {
            assert!(execute_sql(TABLES, sql).await.is_err(), "rows for: {sql}");
            assert!(sql_to_substrait(TABLES, sql).await.is_err(), "a plan for: {sql}");
        }
    }

    /// Every read relation under `rel`, for the plans the next test rewrites.
    fn each_read(rel: &mut sp::Rel, f: &mut impl FnMut(&mut sp::ReadRel)) {
        use sp::rel::RelType;
        match rel.rel_type.as_mut() {
            Some(RelType::Read(read)) => f(read),
            Some(RelType::Project(p)) => p.input.as_deref_mut().into_iter().for_each(|r| each_read(r, f)),
            Some(RelType::Filter(p)) => p.input.as_deref_mut().into_iter().for_each(|r| each_read(r, f)),
            Some(RelType::Fetch(p)) => p.input.as_deref_mut().into_iter().for_each(|r| each_read(r, f)),
            _ => {}
        }
    }

    fn root_input(plan: &mut sp::Plan) -> &mut sp::Rel {
        match plan.relations[0].rel_type.as_mut().unwrap() {
            sp::plan_rel::RelType::Root(root) => root.input.as_mut().unwrap(),
            sp::plan_rel::RelType::Rel(rel) => rel,
        }
    }

    /// A plan reads only the tables handed in, by name, and a plan that would write is refused.
    /// Each hostile plan is rewritten from a real one, so it fails for the reason named and not
    /// for being malformed.
    #[tokio::test]
    async fn plans_read_only_the_tables_handed_in() {
        let real = sql_to_substrait(TABLES, "SELECT a, b FROM t").await.unwrap();
        let want = execute_sql(TABLES, "SELECT a, b FROM t").await.unwrap();
        assert_eq!(execute_substrait(TABLES, &real).await.unwrap(), want);
        assert!(execute_substrait("{}", &real).await.is_err());

        // A local-files read keeps only the file's last name and looks it up among the tables.
        let local = |uri: &str| {
            let mut plan = *datafusion_substrait::serializer::deserialize_bytes(&real).unwrap();
            each_read(root_input(&mut plan), &mut |read| {
                read.read_type = Some(sp::read_rel::ReadType::LocalFiles(sp::read_rel::LocalFiles {
                    items: vec![sp::read_rel::local_files::FileOrFiles {
                        path_type: Some(sp::read_rel::local_files::file_or_files::PathType::UriFile(
                            uri.to_string(),
                        )),
                        ..Default::default()
                    }],
                    ..Default::default()
                }));
            });
            plan.encode_to_vec()
        };
        let passwd = execute_substrait(TABLES, &local("file:///etc/passwd")).await.unwrap_err();
        assert!(passwd.contains("passwd"), "{passwd}");
        assert_eq!(execute_substrait(TABLES, &local("file:///nowhere/t")).await.unwrap(), want);

        // An insert into a supplied table is refused. DataFusion 55.2's consumer has no write
        // relation; the read-only check after it would refuse one if a later version adds it.
        let mut write = *datafusion_substrait::serializer::deserialize_bytes(&real).unwrap();
        let input = root_input(&mut write).clone();
        *root_input(&mut write) = sp::Rel {
            rel_type: Some(sp::rel::RelType::Write(Box::new(sp::WriteRel {
                op: sp::write_rel::WriteOp::Insert as i32,
                input: Some(Box::new(input)),
                write_type: Some(sp::write_rel::WriteType::NamedTable(sp::NamedObjectWrite {
                    names: vec!["t".to_string()],
                    ..Default::default()
                })),
                ..Default::default()
            }))),
        };
        let refused = execute_substrait(TABLES, &write.encode_to_vec()).await.unwrap_err();
        assert!(refused.contains("Write("), "{refused}");
    }
}
