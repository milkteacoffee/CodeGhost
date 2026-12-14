use super::{allow_window_key, with_store, compare_exchange_file, notify_change, read_file, validate_value_size, write_atomic, CompareExchangeResult, PersistentKvLock, PersistentKvStore, StoreProcessLock};
use serde::Deserialize;
use std::collections::HashSet;
use tauri::{AppHandle, State, WebviewWindow};

#[derive(Deserialize)]
pub struct SnapshotGuard {
    pub key: String,
    pub expected: Option<String>,
}

impl PersistentKvStore {
    pub fn compare_exchange_guarded(&self, key: &str, expected: Option<&str>, value: Option<&str>, guards: &[SnapshotGuard]) -> Result<CompareExchangeResult, String> {
        let path = self.path(key)?;
        if guards.len() > 16 {
            return Err("存储快照超过安全上限".into());
        }
        if let Some(value) = value { validate_value_size(&path, value.len() as u64)?; }
        let mut keys = HashSet::from([key]);
        let mut paths = Vec::new();
        for guard in guards {
            if !keys.insert(guard.key.as_str()) {
                return Err("存储快照保护条件无效".into());
            }
            let path = self.path(&guard.key)?;
            if let Some(value) = &guard.expected { validate_value_size(&path, value.len() as u64)?; }
            paths.push(path);
        }
        let marker = self.path(&super::migration_marker_key(key))?;
        let _lock = StoreProcessLock::acquire(&self.directory)?;
        let current = self.read_value(key, &path)?;
        if current.as_deref() != expected {
            return Ok(CompareExchangeResult { swapped: false, current_value: current });
        }
        for (guard, path) in guards.iter().zip(paths) {
            if self.read_value(&guard.key, &path)? != guard.expected {
                return Ok(CompareExchangeResult { swapped: false, current_value: current });
            }
        }
        if crate::memory_document::is_memory_key(key) {
            return self.commit_memory_value(key, &path, value, &marker);
        }
        if key == "codeghost.sessions" {
            if let Some(value) = value {
                let stored = crate::history_store::prepare(self.app_data_root(), read_file(&path)?.as_deref(), value)?.unwrap_or_else(|| value.into());
                write_atomic(&path, &stored)?;
            } else if path.exists() { std::fs::remove_file(&path).map_err(|e|e.to_string())?; }
            write_atomic(&marker, if value.is_some() { "done" } else { "removed" })?;
            return Ok(CompareExchangeResult { swapped:true, current_value:self.read_value(key,&path)? });
        }
        write_atomic(&marker, if value.is_some() { "done" } else { "removed" })?;
        compare_exchange_file(&path, expected, value)
    }
}

#[tauri::command]
pub async fn persistent_kv_compare_exchange_guarded(app: AppHandle, window: WebviewWindow, lock: State<'_, PersistentKvLock>, key: String, expected: Option<String>, value: Option<String>, guards: Vec<SnapshotGuard>) -> Result<CompareExchangeResult, String> {
    allow_window_key(&window, &key)?;
    for guard in &guards { allow_window_key(&window, &guard.key)?; }
    let storage_key = key.clone();
    let result = with_store(&app, &lock, move |store| {
        store.compare_exchange_guarded(&storage_key, expected.as_deref(), value.as_deref(), &guards)
    }).await?;
    if result.swapped { notify_change(&app, &key); }
    Ok(result)
}

#[cfg(test)]
#[path = "persistent_kv_guarded_tests.rs"]
mod tests;
