//! Cosys DataFusion over caller-supplied tables (ADR-0010 §2, plan task 7.1; Substrait added
//! 2026-12-15): tables arrive as JSON, SQL text or a Substrait plan runs over them, rows come
//! back as JSON. It holds nothing between calls and reaches no file and no network: the log
//! stays in the caller's storage box, and a query is a function of what it is handed. The napi
//! door in `cosys-datafusion` wraps this core; the round-trip test lives here because a cdylib
//! test binary cannot link Node symbols.
//!
//! Tables arrive as JSON: `{ "<name>": { "columns": [["<col>", "text" | "int" | "real" | "bool"],
//! ...], "rows": [[...], ...] } }`, or as [`Batch`]es: columns laid out as Arrow lays them out, which
//! are checked once and then read by any number of plans without a copy. Rows come back as a JSON array of objects, column by name, with
//! text, 64-bit integers (and unsigned and float aggregates), booleans and nulls.

use std::sync::Arc;

use datafusion::arrow::array::{
    make_array, Array, ArrayRef, BooleanArray, BooleanBuilder, Float64Array, Float64Builder,
    Int64Array, Int64Builder, StringArray, StringBuilder, StringViewArray, UInt32Array,
    UInt64Array,
};
use datafusion::arrow::buffer::Buffer;
use datafusion::arrow::compute::take_record_batch;
use datafusion::arrow::array::ArrayData;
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
        "real" => {
            let mut b = Float64Builder::new();
            for row in rows {
                match cell(row) {
                    Value::Null => b.append_null(),
                    Value::Number(n) => {
                        b.append_value(n.as_f64().ok_or_else(|| bad("a real cell is not a number"))?)
                    }
                    other => return Err(bad(format!("a real cell holds {other}"))),
                }
            }
            Ok((DataType::Float64, Arc::new(b.finish())))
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

/// One column as Arrow lays it out, in the byte order of this machine.
pub struct Column<'a> {
    pub name: &'a str,
    /// `text`, `int`, `real` or `bool`.
    pub kind: &'a str,
    /// 64-bit numbers, one bit for each boolean, or the UTF-8 of all texts one after another.
    pub data: &'a [u8],
    /// For text: where each begins, as 32-bit numbers, and one more for where the last ends.
    pub offsets: Option<&'a [u8]>,
    /// One bit for each row that has a value, or `None` when all have.
    pub valid: Option<&'a [u8]>,
}

/// Some rows of a table, held for as many plans as ask for them. A clone shares the columns.
#[derive(Clone)]
pub struct Batch(RecordBatch);

impl Batch {
    /// Copies the columns once and checks all of them: lengths, offsets, and that text is UTF-8.
    pub fn new(rows: usize, columns: &[Column]) -> Result<Batch, String> {
        let mut fields = Vec::new();
        let mut arrays = Vec::new();
        for c in columns {
            let (kind, offsets) = match (c.kind, c.offsets) {
                ("text", Some(o)) => (DataType::Utf8, Some(o)),
                ("text", None) => return Err(bad("a text column says where each text begins")),
                ("int", None) => (DataType::Int64, None),
                ("real", None) => (DataType::Float64, None),
                ("bool", None) => (DataType::Boolean, None),
                (_, Some(_)) => return Err(bad("only text has offsets")),
                (other, _) => return Err(bad(format!("unknown column type {other}"))),
            };
            // Arrow panics here, where it gives an error for everything else.
            if c.valid.is_some_and(|v| v.len() < rows.div_ceil(8)) {
                return Err(bad(format!("{}: not every row says whether it has a value", c.name)));
            }
            // The copy is aligned for any of these types.
            let mut b = ArrayData::builder(kind.clone())
                .len(rows)
                .null_bit_buffer(c.valid.map(Buffer::from_slice_ref));
            if let Some(o) = offsets {
                b = b.add_buffer(Buffer::from_slice_ref(o));
            }
            let data = b.add_buffer(Buffer::from_slice_ref(c.data)).build();
            let array = make_array(data.map_err(|e| bad(format!("{}: {e}", c.name)))?);
            fields.push(Field::new(c.name, kind, true));
            arrays.push(array);
        }
        RecordBatch::try_new(Arc::new(Schema::new(fields)), arrays)
            .map(Batch)
            .map_err(bad)
    }

    pub fn rows(&self) -> usize {
        self.0.num_rows()
    }

    /// Only these rows, in this order.
    fn only(&self, rows: Vec<u32>) -> Result<RecordBatch, String> {
        if rows.iter().any(|&r| r as usize >= self.rows()) {
            return Err(bad("a batch has no such row"));
        }
        take_record_batch(&self.0, &UInt32Array::from(rows)).map_err(bad)
    }
}

/// A table by name: its batches, each with the rows to read, or all of them. It has one batch at
/// least, which may be empty, since the batches say what its columns are.
pub type Held = (String, Vec<(Batch, Option<Vec<u32>>)>);

fn held(batches: Vec<(Batch, Option<Vec<u32>>)>) -> Result<MemTable, String> {
    let first = batches.first().ok_or_else(|| bad("a table has one batch at least"))?;
    let schema = first.0 .0.schema();
    let read = batches
        .into_iter()
        .map(|(b, rows)| rows.map_or(Ok(b.0.clone()), |rows| b.only(rows)))
        .collect::<Result<Vec<_>, _>>()?;
    MemTable::try_new(schema, vec![read]).map_err(bad)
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

fn context(tables: Vec<(String, MemTable)>) -> Result<SessionContext, String> {
    let ctx = SessionContext::new();
    for (name, table) in tables {
        ctx.register_table(name.as_str(), Arc::new(table)).map_err(bad)?;
    }
    Ok(ctx)
}

fn from_json(tables: &str) -> Result<SessionContext, String> {
    let parsed: Value = serde_json::from_str(tables).map_err(bad)?;
    let specs = parsed
        .as_object()
        .ok_or_else(|| bad("tables are an object by name"))?;
    let all = specs.iter().map(|(name, spec)| Ok((name.clone(), table(spec)?)));
    context(all.collect::<Result<_, String>>()?)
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
    let ctx = from_json(tables)?;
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
    run(from_json(tables)?, plan_bytes).await
}

/// As `execute_substrait`, over batches that are held.
pub async fn execute_batches(tables: Vec<Held>, plan_bytes: &[u8]) -> Result<String, String> {
    let all = tables.into_iter().map(|(name, batches)| Ok((name, held(batches)?)));
    run(context(all.collect::<Result<_, String>>()?)?, plan_bytes).await
}

async fn run(ctx: SessionContext, plan_bytes: &[u8]) -> Result<String, String> {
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
    let ctx = from_json(tables)?;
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

    fn bytes<T: Copy, const N: usize>(xs: &[T], f: impl Fn(T) -> [u8; N]) -> Vec<u8> {
        xs.iter().flat_map(|x| f(*x)).collect()
    }

    /// Batches give what the same table gives as JSON, with nulls, fractions and chosen rows.
    #[tokio::test]
    async fn batches_answer_as_json_does() {
        let json = r#"{ "t": { "columns": [["a", "int"], ["r", "real"], ["b", "text"], ["y", "bool"]],
            "rows": [[1, 0.5, "a", true], [2, null, "\u00e9", null], [3, 2.25, null, false]] } }"#;
        let (ints, reals) = (bytes(&[1, 2, 3], i64::to_ne_bytes), bytes(&[0.5, 9.0, 2.25], f64::to_ne_bytes));
        let offsets = bytes(&[0, 1, 3, 3], i32::to_ne_bytes);
        let col = |name, kind, data, offsets, valid| Column { name, kind, data, offsets, valid };
        let columns = [
            col("a", "int", &ints[..], None, None),
            col("r", "real", &reals[..], None, Some(&[0b101][..])),
            col("b", "text", "a\u{e9}".as_bytes(), Some(&offsets[..]), Some(&[0b011][..])),
            col("y", "bool", &[0b001][..], None, Some(&[0b101][..])),
        ];
        let all = Batch::new(3, &columns).unwrap();
        let ask = |sql: &'static str, held: Vec<(Batch, Option<Vec<u32>>)>| async move {
            let plan = sql_to_substrait(json, sql).await.unwrap();
            execute_batches(vec![("t".into(), held)], &plan).await
        };
        for sql in ["select * from t order by a", "select a from t where r > 0.4 and y", "select max(r) m, count(*) c from t"] {
            assert_eq!(ask(sql, vec![(all.clone(), None)]).await.unwrap(), execute_sql(json, sql).await.unwrap());
        }
        let two = ask("select a from t order by a", vec![(all.clone(), Some(vec![2])), (all.clone(), Some(vec![0]))]);
        assert_eq!(two.await.unwrap(), r#"[{"a":1},{"a":3}]"#);
        let none = ask("select a from t", vec![(all.clone(), Some(vec![]))]);
        assert_eq!(none.await.unwrap(), "[]");
        assert!(ask("select a from t", vec![(all.clone(), Some(vec![3]))]).await.is_err());
        assert!(ask("select a from t", vec![]).await.is_err());
    }

    /// Columns come from a caller, so one that would read past its end is refused, not read.
    #[test]
    fn a_batch_checks_its_columns() {
        let text = |data: &'static [u8], offsets: &[i32]| {
            let offsets = bytes(offsets, i32::to_ne_bytes);
            Batch::new(1, &[Column { name: "b", kind: "text", data, offsets: Some(&offsets), valid: None }])
        };
        assert!(text(b"ab", &[0, 2]).is_ok());
        assert!(text(b"ab", &[0, 3]).is_err());
        assert!(text(b"ab", &[0, -1]).is_err());
        assert!(text(b"ab", &[0]).is_err());
        assert!(text(&[0xff], &[0, 1]).is_err());
        let one = |kind, data: &'static [u8], valid| {
            Batch::new(9, &[Column { name: "a", kind, data, offsets: None, valid }])
        };
        assert!(one("int", &[0; 72], None).is_ok());
        assert!(one("int", &[0; 71], None).is_err());
        assert!(one("bool", &[0; 1], None).is_err());
        assert!(one("real", &[0; 72], Some(&[1][..])).is_err());
        assert!(one("blob", &[0; 72], None).is_err());
        assert!(one("text", &[0; 72], None).is_err());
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
