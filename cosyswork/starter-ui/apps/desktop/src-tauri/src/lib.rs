//! The window, and the commands behind `packages/host-tauri`.
mod rows;
mod wire;

use std::sync::Mutex;

use keyring::Entry;
use rows::Rows;
use serde_json::Value;
use tauri::{AppHandle, Manager, State};
use wire::Wires;

type Answer<T> = Result<T, String>;

fn entry(app: &AppHandle) -> Answer<Entry> {
    Entry::new(&app.config().identifier, "device-seed").map_err(|error| error.to_string())
}

// The keychain may ask the person to unlock it, so these two run off the window's thread.
#[tauri::command(async)]
fn read_seed(app: AppHandle) -> Answer<Option<String>> {
    match entry(&app)?.get_password() {
        Ok(seed) => Ok(Some(seed)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(error) => Err(format!("The system's keychain did not open: {error}")),
    }
}

#[tauri::command(async)]
fn keep_seed(app: AppHandle, seed: String) -> Answer<()> {
    if read_seed(app.clone())?.is_some() {
        return Err("This device already has a key.".into());
    }
    entry(&app)?.set_password(&seed).map_err(|error| format!("The key could not be kept: {error}"))
}

#[tauri::command(async)]
fn read_rows(rows: State<'_, Mutex<Rows>>) -> Answer<Vec<Value>> {
    rows.lock().map_err(|error| error.to_string())?.all()
}

#[tauri::command(async)]
fn add_rows(state: State<'_, Mutex<Rows>>, rows: Vec<Value>) -> Answer<()> {
    state.lock().map_err(|error| error.to_string())?.add(&rows)
}

#[tauri::command(async)]
fn read_note(rows: State<'_, Mutex<Rows>>, name: String) -> Answer<Option<String>> {
    rows.lock().map_err(|error| error.to_string())?.note(&name)
}

#[tauri::command(async)]
fn keep_note(rows: State<'_, Mutex<Rows>>, name: String, text: String) -> Answer<()> {
    rows.lock().map_err(|error| error.to_string())?.keep_note(&name, &text)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let folder = app.path().app_data_dir()?;
            std::fs::create_dir_all(&folder)?;
            app.manage(Mutex::new(Rows::open(&folder.join("rows.db"))?));
            app.manage(Wires::default());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            read_seed, keep_seed, read_rows, add_rows, read_note, keep_note,
            wire::wire_dial, wire::wire_listen, wire::wire_take, wire::wire_send, wire::wire_close,
        ])
        .run(tauri::generate_context!())
        .expect("the window could not open");
}
