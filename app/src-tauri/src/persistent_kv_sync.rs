use super::*;
use serde::Serialize;
use std::collections::HashMap;

const SYNC_KEYS: [&str; 3] = [
    "codeghost.provider-config.v1",
    "codeghost.prefs.v1",
    "codeghost.sessions",
];

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncEntry {
    key: String,
    revision: String,
    changed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    value: Option<Option<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

impl PersistentKvStore {
    /// 内容摘要仅供变更探测；历史正文延后按需读取，失败不能阻断其他键。
    pub fn sync_snapshot(&self, known: &HashMap<String, String>) -> Result<Vec<SyncEntry>, String> {
        if known.len() > SYNC_KEYS.len()
            || known.iter().any(|(key, revision)| {
                !SYNC_KEYS.contains(&key.as_str())
                    || revision != "absent"
                        && crate::history_catalog::checked_hash(revision).is_err()
            })
        {
            return Err("共享同步修订范围无效".into());
        }
        let _guard = StoreProcessLock::acquire(&self.directory)?;
        Ok(SYNC_KEYS
            .into_iter()
            .map(|key| {
                let mut entry = SyncEntry {
                    key: key.into(),
                    revision: String::new(),
                    changed: true,
                    value: None,
                    error: None,
                };
                match self.path(key).and_then(|path| read_file(&path)) {
                    Ok(raw) => {
                        entry.revision = raw
                            .as_ref()
                            .map(|value| crate::history_catalog::hash(value.as_bytes()))
                            .unwrap_or_else(|| "absent".into());
                        entry.changed = known.get(key) != Some(&entry.revision);
                        if entry.changed && (key != "codeghost.sessions" || raw.is_none()) {
                            entry.value = Some(raw);
                        }
                    }
                    Err(error) => entry.error = Some(error),
                }
                entry
            })
            .collect())
    }

    /// 只供IDE展示读取；不向写入方提供可截断其他会话的完整快照回执。
    pub fn history_view(
        &self,
        workspace: &str,
        session_id: Option<&str>,
    ) -> Result<Option<String>, String> {
        if !Path::new(workspace).is_absolute()
            || session_id.is_some_and(|id| {
                id.is_empty()
                    || id.len() > 256
                    || !id
                        .bytes()
                        .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
            })
        {
            return Err("历史读取范围无效".into());
        }
        let _guard = StoreProcessLock::acquire(&self.directory)?;
        let Some(raw) = read_file(&self.path("codeghost.sessions")?)? else {
            return Ok(None);
        };
        crate::persistent_kv::history::scoped_view(self.app_data_root(), &raw, workspace, session_id).map(Some)
    }
}

#[tauri::command]
pub async fn persistent_kv_sync_snapshot(
    app: AppHandle,
    window: WebviewWindow,
    lock: State<'_, PersistentKvLock>,
    known: HashMap<String, String>,
) -> Result<Vec<SyncEntry>, String> {
    allow_window_key(&window, "codeghost.sessions")?;
    with_store(&app, &lock, move |store| store.sync_snapshot(&known)).await
}
