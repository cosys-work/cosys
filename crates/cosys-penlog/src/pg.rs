//! Postgres under the log, on a computer whose owner chose it. It is opened only beneath
//! `Encrypted`: whoever runs the server, or backs it up, sees no key and no value. The table is that of
//! `@cosys/penlog`'s `engineSql`.

use std::sync::Mutex;

use postgres::config::Host;
use postgres::error::SqlState;
use postgres::types::ToSql;
use postgres::{Client, Config, NoTls, Row};

use crate::disk::Encrypted;
use crate::engine::{lock, refuse_twice, Engine, EngineError, Entry, PAGE};
use crate::sealed::Key;

const TABLE: &str = r#"
set synchronous_commit = on;
set client_min_messages = warning;
create table if not exists pen (k text collate "C" primary key, v bytea not null);
create or replace function pen_refuse() returns trigger language plpgsql as $$
begin raise exception 'pen is written in pen'; end $$;
create or replace trigger pen_no_change before update or delete or truncate on pen
for each statement execute function pen_refuse();
"#;

/// Postgres, with all it holds encrypted.
pub type PgEngine = Encrypted<Pg>;

/// The store itself. `PgEngine::connect` is the way to one.
pub struct Pg {
    config: Config,
    client: Mutex<Client>,
}

fn failed(e: postgres::Error) -> EngineError {
    // Its own text says only "db error", and leaves what the server said to its source.
    EngineError::Failed(e.as_db_error().map_or_else(|| e.to_string(), ToString::to_string))
}

/// The connection is not encrypted, so it must not leave this computer.
fn is_local(config: &Config) -> bool {
    let named = config.get_hosts().iter().all(|host| match host {
        Host::Tcp(name) => name == "localhost" || name.parse().is_ok_and(|ip: std::net::IpAddr| ip.is_loopback()),
        #[cfg(unix)]
        Host::Unix(_) => true,
    });
    named && config.get_hostaddrs().iter().all(std::net::IpAddr::is_loopback)
}

fn client(config: &Config) -> Result<Client, EngineError> {
    let mut client = config.connect(NoTls).map_err(failed)?;
    client.batch_execute(TABLE).map_err(failed)?;
    Ok(client)
}

impl Encrypted<Pg> {
    /// Opens the store in the database that `config` names, on this computer, and makes its table if there is
    /// none. Its calls wait for the server, so an app with an async runtime makes them where blocking is allowed.
    pub fn connect(config: Config, key: &Key) -> Result<Self, EngineError> {
        if !is_local(&config) {
            return Err(EngineError::Failed("the log's Postgres has to be on this computer".into()));
        }
        let client = Mutex::new(client(&config)?);
        Encrypted::open(Pg { config, client }, key)
    }
}

fn entry(row: &Row) -> Entry {
    (row.get(0), row.get(1))
}

impl Pg {
    fn query(&self, text: &str, params: &[&(dyn ToSql + Sync)]) -> Result<Vec<Row>, postgres::Error> {
        self.connected().query(text, params)
    }

    /// The connection, made again if the server was restarted since. Nothing is sent twice.
    fn connected(&self) -> std::sync::MutexGuard<'_, Client> {
        let mut held = lock(&self.client);
        if held.is_closed() {
            // When this fails too, the call on the closed connection says so.
            if let Ok(again) = client(&self.config) {
                *held = again;
            }
        }
        held
    }
}

impl Engine for Pg {
    fn read(&self, keys: &[String]) -> Result<Vec<Option<Vec<u8>>>, EngineError> {
        let rows = self.query("select k, v from pen where k = any($1)", &[&keys]).map_err(failed)?;
        let found: std::collections::HashMap<_, _> = rows.iter().map(entry).collect();
        Ok(keys.iter().map(|k| found.get(k).cloned()).collect())
    }

    fn range(&self, prefix: &str) -> Result<Vec<Entry>, EngineError> {
        // DEL is the last of ASCII, and no key holds it.
        let rows = self.query("select k, v from pen where k >= $1 and k < $2 order by k", &[&prefix, &format!("{prefix}\x7f")]);
        Ok(rows.map_err(failed)?.iter().map(entry).collect())
    }

    fn page(&self, prefix: &str, after: Option<&str>) -> Result<Vec<Entry>, EngineError> {
        // What came before an entry decides, so the first is always given.
        let text = "select k, v from (
              select k, v, sum(octet_length(v)) over (order by k) - octet_length(v) as before from (
                select k, v from pen where k >= $1 and k < $2 and k > $3 order by k limit $4) as page) as sized
            where before < $5 order by k";
        let (most, bytes) = (PAGE.0 as i64, PAGE.1 as i64);
        let rows = self.query(text, &[&prefix, &format!("{prefix}\x7f"), &after.unwrap_or(""), &most, &bytes]);
        Ok(rows.map_err(failed)?.iter().map(entry).collect())
    }

    /// One statement, so it lands whole or not at all.
    fn write(&self, entries: &[Entry]) -> Result<(), EngineError> {
        refuse_twice(entries)?;
        if entries.is_empty() {
            return Ok(());
        }
        let (keys, values): (Vec<&str>, Vec<&[u8]>) = entries.iter().map(|(k, v)| (k.as_str(), v.as_slice())).unzip();
        match self.query("insert into pen (k, v) select * from unnest($1::text[], $2::bytea[])", &[&keys, &values]) {
            Ok(_) => Ok(()),
            Err(e) if e.code() == Some(&SqlState::UNIQUE_VIOLATION) => {
                let keys: Vec<String> = entries.iter().map(|(k, _)| k.clone()).collect();
                let at = self.read(&keys)?.iter().position(Option::is_some).unwrap_or(0);
                Err(EngineError::Held(keys[at].clone()))
            }
            Err(e) => Err(failed(e)),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_server_elsewhere_is_refused_before_anything_is_sent() {
        for (at, local) in [
            ("host=localhost", true),
            ("host=127.0.0.1", true),
            ("host=/run/postgresql", true),
            ("host=db.example", false),
            ("host=localhost,db.example", false),
            ("host=localhost hostaddr=192.0.2.1", false),
        ] {
            assert_eq!(is_local(&at.parse().unwrap()), local, "{at}");
        }
        let refused = PgEngine::connect("host=192.0.2.1 user=x".parse().unwrap(), &Key::from_bytes([1; 32]));
        assert!(matches!(refused, Err(EngineError::Failed(why)) if why.contains("on this computer")));
    }
}
