use serde::Serialize;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow};
use crate::persistent_kv_process_lock::StoreProcessLock;
#[path = "persistent_kv_guarded.rs"]
pub mod guarded;
#[path = "persistent_kv_sync.rs"]
pub mod sync;
#[path = "persistent_kv_history.rs"]
pub mod history;

const MAX_KEY_BYTES: usize = 160;
const MAX_VALUE_BYTES: usize = 8 * 1024 * 1024;
const MAX_SESSION_BYTES: usize = 64 * 1024 * 1024;
const STORAGE_DIR: &str = "persistent-kv";

pub struct PersistentKvLock(pub Arc<Mutex<()>>);

impl PersistentKvLock {
    pub fn new() -> Self {
        Self(Arc::new(Mutex::new(())))
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PersistentKvEntry {
    pub key: String,
    pub value: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompareExchangeResult {
    pub swapped: bool,
    pub current_value: Option<String>,
}

/// 无窗口依赖的共享存储入口。调用方传入同一个应用数据根目录，
/// 不接受工作区作为根目录；GUI/CLI 的键格式和文件布局保持一致。
pub struct PersistentKvStore { directory: PathBuf }

impl PersistentKvStore {
    pub(crate) fn app_data_root(&self) -> &Path {
        self.directory.parent().expect("存储目录始终位于应用数据根目录内")
    }

    pub fn from_app_data(root: &Path) -> Result<Self, String> {
        if !root.is_absolute() { return Err("应用数据根目录必须为绝对路径".into()); }
        let directory = root.join(STORAGE_DIR);
        fs::create_dir_all(&directory).map_err(io)?;
        Ok(Self { directory })
    }

    fn path(&self, key: &str) -> Result<PathBuf, String> {
        validate_key(key)?;
        let path = self.directory.join(file_name(key));
        Ok(if crate::memory_document::is_memory_key(key) { path.with_extension("md") } else { path })
    }

    pub fn get(&self, key: &str) -> Result<Option<String>, String> {
        let path = self.path(key)?;
        let _guard = StoreProcessLock::acquire(&self.directory)?;
        self.read_value(key, &path)
    }

    fn read_value(&self, key: &str, path: &Path) -> Result<Option<String>, String> {
        if crate::memory_document::is_memory_key(key) && !path.exists() {
            let legacy = path.with_extension("json");
            if legacy.exists() {
                crate::history_catalog::unlinked(&legacy)?;
                if let Some(raw) = read_file(&legacy)? { write_atomic(path, &raw)?; }
            }
        }
        let Some(raw) = read_file(path)? else { return Ok(None) };
        if key != "codeghost.sessions" { return Ok(Some(raw)); }
        // 打开历史是只读操作。旧版快照首次写入时再迁移，避免读取列表时批量落盘数千页。
        Ok(Some(crate::history_store::project(self.app_data_root(), &raw)?))
    }

    pub fn session_catalog(&self) -> Result<crate::history_catalog::Catalog, String> {
        let _guard = StoreProcessLock::acquire(&self.directory)?;
        let path = self.path("codeghost.sessions")?;
        let raw = read_file(&path)?.unwrap_or_default();
        if let Some(catalog) = crate::history_catalog::parse(&raw)? { return Ok(catalog); }
        match crate::history_store::prepare(self.app_data_root(), Some(&raw), &raw)? {
            Some(next) => { write_atomic(&path, &next)?; Ok(crate::history_catalog::parse(&next)?.unwrap_or_default()) },
            None if raw.is_empty() => Ok(crate::history_catalog::Catalog::default()),
            None => Err("历史尚未迁移或格式无效，未当作空历史处理".into()),
        }
    }

    pub fn set(&self, key: &str, value: &str) -> Result<(), String> {
        self.set_with_receipt(key, value).map(|_| ())
    }

    pub fn set_with_receipt(&self, key: &str, value: &str) -> Result<serde_json::Value, String> {
        let path = self.path(key)?;
        validate_value_size(&path, value.len() as u64)?;
        let _guard = StoreProcessLock::acquire(&self.directory)?;
        let stored = if key == "codeghost.sessions" {
            crate::history_store::prepare(self.app_data_root(), read_file(&path)?.as_deref(), value)?.unwrap_or_else(|| value.into())
        } else { value.into() };
        write_atomic(&path, &stored)?;
        if key == "codeghost.sessions" { crate::history_store::receipt(self.app_data_root(), &stored) }
        else { Ok(serde_json::Value::Null) }
    }

    pub fn remove(&self, key: &str) -> Result<(), String> {
        let path = self.path(key)?;
        let _guard = StoreProcessLock::acquire(&self.directory)?;
        self.remove_legacy_memory(key, &path)?;
        match fs::remove_file(path) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(io(e)),
        }
    }

    pub fn compare_exchange(&self, key: &str, expected: Option<&str>, value: Option<&str>) -> Result<CompareExchangeResult, String> {
        let path = self.path(key)?;
        // 在修改迁移标记前拒绝无效载荷，失败不能把未保存的数据标为已迁移。
        if let Some(value) = value { validate_value_size(&path, value.len() as u64)?; }
        let marker = self.path(&migration_marker_key(key))?;
        let _guard = StoreProcessLock::acquire(&self.directory)?;
        if crate::memory_document::is_memory_key(key) {
            let current = self.read_value(key, &path)?;
            if current.as_deref() != expected { return Ok(CompareExchangeResult { swapped: false, current_value: current }); }
            return self.commit_memory_value(key, &path, value, &marker);
        }
        if key == "codeghost.sessions" {
            let current = self.read_value(key, &path)?;
            if current.as_deref() != expected { return Ok(CompareExchangeResult { swapped: false, current_value: current }); }
            if let Some(value) = value {
                let stored = crate::history_store::prepare(self.app_data_root(), read_file(&path)?.as_deref(), value)?.unwrap_or_else(|| value.into());
                write_atomic(&path, &stored)?;
            } else if path.exists() { fs::remove_file(&path).map_err(io)?; }
            write_atomic(&marker, if value.is_some() { "done" } else { "removed" })?;
            return Ok(CompareExchangeResult { swapped: true, current_value: self.read_value(key, &path)? });
        }
        if read_file(&path)?.as_deref() == expected {
            write_atomic(&marker, if value.is_some() { "done" } else { "removed" })?;
        }
        compare_exchange_file(&path, expected, value)
    }

    pub fn list(&self) -> Result<Vec<PersistentKvEntry>, String> {
        self.list_for_prefix(None)
    }

    pub fn migrate_secrets(&self) -> Result<usize, String> {
        self.migrate_secrets_with(crate::secrets::get_api_key, crate::secrets::set_api_key)
    }

    fn migrate_secrets_with(
        &self,
        mut get: impl FnMut(String) -> Result<Option<String>, String>,
        mut set: impl FnMut(String, String) -> Result<(), String>,
    ) -> Result<usize, String> {
        let _guard = StoreProcessLock::acquire(&self.directory)?;
        let mut migrated = 0;
        for item in fs::read_dir(&self.directory).map_err(io)? {
            let item = item.map_err(io)?;
            let name = item.file_name();
            let Some(id) = name.to_str().and_then(|n| n.strip_prefix("codeghost__key__")).and_then(|n| n.strip_suffix(".json")) else { continue };
            let id = id.replace("__", ".");
            let Some(value) = read_file(&item.path())? else { continue };
            let current = get(id.clone())?;
            if current.as_ref().is_some_and(|key| !key.is_empty() && key != &value) {
                return Err("旧凭据与系统凭据不同，已保留原数据等待处理".into());
            }
            if current.as_deref() != Some(value.as_str()) { set(id.clone(), value.clone())?; }
            if get(id)?.as_deref() != Some(value.as_str()) { return Err("旧凭据迁移读回校验失败".into()); }
            fs::remove_file(item.path()).map_err(io)?;
            migrated += 1;
        }
        Ok(migrated)
    }

    fn list_for_prefix(&self, prefix: Option<&str>) -> Result<Vec<PersistentKvEntry>, String> {
        let _guard = StoreProcessLock::acquire(&self.directory)?;
        let mut entries = Vec::new();
        for item in fs::read_dir(&self.directory).map_err(io)? {
            let item = item.map_err(io)?;
            let name = item.file_name();
            let Some((stem, markdown)) = name.to_str().and_then(|name| name.strip_suffix(".json").map(|stem|(stem,false))
                .or_else(||name.strip_suffix(".md").map(|stem|(stem,true)))) else { continue };
            let key = stem.replace("__", ".");
            // 项目规范索引只随当前工作区读取，不把所有项目的摘要载入启动配置。
            if key.starts_with("codeghost.project-conventions.") || key.starts_with("codeghost.kv-migrated.project-conventions.") { continue; }
            // 消息原图/附件只按显式资源引用读取，不能随启动配置全量进入JS内存。
            if key.starts_with("codeghost.message-resource.") || key.starts_with("codeghost.kv-migrated.message-resource.") { continue; }
            if validate_key(&key).is_err() { continue; }
            if markdown && !crate::memory_document::is_memory_key(&key) { continue; }
            if entries.iter().any(|entry: &PersistentKvEntry|entry.key == key) { continue; }
            if prefix.is_some_and(|prefix| !key.starts_with(prefix)) { continue; }
            if let Some(value) = self.read_value(&key, &self.path(&key)?)? { entries.push(PersistentKvEntry { key, value }); }
        }
        entries.sort_by(|left, right| left.key.cmp(&right.key));
        Ok(entries)
    }

    fn remove_legacy_memory(&self, key: &str, path: &Path) -> Result<(), String> {
        if crate::memory_document::is_memory_key(key) {
            let legacy = path.with_extension("json");
            if legacy.exists() { crate::history_catalog::unlinked(&legacy)?; fs::remove_file(legacy).map_err(io)?; }
        }
        Ok(())
    }

    fn commit_memory_value(&self, key: &str, path: &Path, value: Option<&str>, marker: &Path) -> Result<CompareExchangeResult, String> {
        if let Some(raw) = value { write_atomic(path, raw)?; }
        else {
            self.remove_legacy_memory(key, path)?;
            if path.exists() { fs::remove_file(path).map_err(io)?; }
        }
        write_atomic(marker, if value.is_some() { "done" } else { "removed" })?;
        Ok(CompareExchangeResult { swapped: true, current_value: self.read_value(key, path)? })
    }
}

fn app_store(app: &AppHandle) -> Result<PersistentKvStore, String> {
    let root = app.path().app_local_data_dir().map_err(|_| "无法解析应用本地数据目录".to_string())?;
    PersistentKvStore::from_app_data(&root)
}

async fn run_storage<ResultValue: Send + 'static>(
    lock: Arc<Mutex<()>>,
    operation: impl FnOnce() -> Result<ResultValue, String> + Send + 'static,
) -> Result<ResultValue, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = lock.lock().map_err(|_| "应用存储锁不可用".to_string())?;
        operation()
    }).await.map_err(|_| "应用存储后台任务失败".to_string())?
}

async fn with_store<ResultValue: Send + 'static>(
    app: &AppHandle,
    lock: &PersistentKvLock,
    operation: impl FnOnce(PersistentKvStore) -> Result<ResultValue, String> + Send + 'static,
) -> Result<ResultValue, String> {
    let app = app.clone();
    run_storage(lock.0.clone(), move || operation(app_store(&app)?)).await
}

fn compare_exchange_file(path: &Path, expected: Option<&str>, value: Option<&str>) -> Result<CompareExchangeResult, String> {
    let current = read_file(path)?;
    if current.as_deref() != expected {
        return Ok(CompareExchangeResult { swapped: false, current_value: current });
    }
    if let Some(value) = value {
        write_atomic(path, value)?;
    } else if current.is_some() {
        fs::remove_file(path).map_err(io)?;
    }
    Ok(CompareExchangeResult { swapped: true, current_value: value.map(String::from) })
}

fn notify_change(app: &AppHandle, key: &str) {
    for (label, window) in app.webview_windows() {
        if label != "companion" || key.starts_with("codeghost.companion") {
            let _ = window.emit("codeghost:kv-changed", key);
        }
    }
}

#[tauri::command]
pub async fn persistent_kv_compare_exchange(
    app: AppHandle,
    window: WebviewWindow,
    lock: State<'_, PersistentKvLock>,
    key: String,
    expected: Option<String>,
    value: Option<String>,
) -> Result<CompareExchangeResult, String> {
    allow_window_key(&window, &key)?;
    let storage_key = key.clone();
    let result = with_store(&app, &lock, move |store| {
        store.compare_exchange(&storage_key, expected.as_deref(), value.as_deref())
    }).await?;
    if result.swapped {
        notify_change(&app, &key);
    }
    Ok(result)
}

fn io(error: std::io::Error) -> String {
    format!("应用存储失败：{error}")
}

fn validate_key(key: &str) -> Result<(), String> {
    if key.is_empty() || key.len() > MAX_KEY_BYTES {
        return Err("STORAGE_KEY_INVALID: 存储键无效".into());
    }
    if !key.starts_with("codeghost.") || key.starts_with("codeghost.key.") {
        return Err("只允许保存 CodeGhost 应用键".into());
    }
    if !key
        .bytes()
        .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'-' | b'_'))
    {
        return Err("存储键包含非法字符".into());
    }
    Ok(())
}

/// 派生标记同样遵守键长度上限；短键保留原布局，长键使用独立命名空间的完整摘要。
fn migration_marker_key(key: &str) -> String {
    use sha2::{Digest, Sha256};
    let legacy = format!("codeghost.kv-migrated.{}", &key["codeghost.".len()..]);
    if legacy.len() <= MAX_KEY_BYTES { legacy }
    else { format!("codeghost.kv-migrated-sha256.{:x}", Sha256::digest(key.as_bytes())) }
}

fn file_name(key: &str) -> String {
    format!("{}.json", key.replace('.', "__"))
}

fn allow_window_key(window: &WebviewWindow, key: &str) -> Result<(), String> {
    if window.label() == "companion" && !key.starts_with("codeghost.companion") {
        return Err("桌面精灵只能保存自身状态".into());
    }
    Ok(())
}

fn validate_value_size(path: &Path, bytes: u64) -> Result<(), String> {
    let sessions = path.file_name().is_some_and(|name| name == "codeghost__sessions.json");
    let limit = if sessions { MAX_SESSION_BYTES } else { MAX_VALUE_BYTES };
    if bytes > limit as u64 {
        return Err(if sessions { "STORAGE_VALUE_TOO_LARGE: 会话记录超过 64 MiB 安全上限，请导出并归档不再使用的会话" }
            else { "STORAGE_VALUE_TOO_LARGE: 存储内容超过 8 MiB 安全上限" }.into());
    }
    Ok(())
}

fn write_atomic(path: &Path, value: &str) -> Result<(), String> {
    validate_value_size(path, value.len() as u64)?;
    let parent = path.parent().ok_or("存储路径无效")?;
    let markdown = path.extension().is_some_and(|value|value == "md");
    let encoded;
    let value = if markdown {
        crate::history_catalog::unlinked(parent)?;
        if path.exists() { crate::history_catalog::unlinked(path)?; }
        encoded = crate::memory_document::encode(value)?;
        validate_value_size(path, encoded.len() as u64)?;
        encoded.as_str()
    } else { value };
    // 迁移标记和未变化配置不重复替换，避免无效写盘与外部读取句柄发生竞争。
    // 只把完整字节相同视为成功；检查失败仍走原有原子写入，不改变权限或吞掉保存错误。
    if fs::metadata(path).is_ok_and(|info| info.is_file() && info.len() == value.len() as u64)
        && fs::read(path).is_ok_and(|current| current == value.as_bytes()) {
        return Ok(());
    }
    // tempfile的Windows提交直接调用Win32；仅提交路径使用规范父目录的verbatim拼写，
    // 不改变存储键/逻辑根，也不移除上方对原始路径的内存文档边界检查。
    #[cfg(windows)]
    let atomic_parent = parent.canonicalize().map_err(io)?;
    #[cfg(not(windows))]
    let atomic_parent = parent.to_path_buf();
    let destination = atomic_parent.join(path.file_name().ok_or("存储文件名无效")?);
    let mut temporary = tempfile::NamedTempFile::new_in(&atomic_parent).map_err(io)?;
    temporary.write_all(value.as_bytes()).map_err(io)?;
    temporary.as_file().sync_all().map_err(io)?;
    let mut delays = [40, 80, 160, 320].into_iter();
    loop {
        match temporary.persist(&destination) {
            Ok(_) => return Ok(()),
            Err(error) => {
                if cfg!(windows) && matches!(error.error.raw_os_error(), Some(5 | 32 | 33)) {
                    if let Some(delay) = delays.next() {
                        temporary = error.file;
                        std::thread::sleep(std::time::Duration::from_millis(delay));
                        continue;
                    }
                }
                let reason = if cfg!(windows) {
                    match error.error.raw_os_error() {
                        Some(32 | 33) => "STORAGE_FILE_BUSY: 存储文件被占用，短暂重试后仍无法原子替换",
                        Some(5) => "STORAGE_REPLACE_DENIED: 存储文件替换被拒绝，短暂重试后仍未恢复",
                        _ => "应用存储原子替换失败",
                    }
                } else { "应用存储原子替换失败" };
                return Err(format!("{reason}：{}", error.error));
            }
        }
    }
}

fn read_file(path: &Path) -> Result<Option<String>, String> {
    let markdown = path.extension().is_some_and(|value|value == "md");
    if markdown {
        crate::history_catalog::unlinked(path.parent().ok_or("记忆路径无效")?)?;
        if path.exists() { crate::history_catalog::unlinked(path)?; }
    }
    match fs::metadata(path) {
        Ok(metadata) => validate_value_size(path, metadata.len())?,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(io(error)),
    }
    match fs::read_to_string(path) {
        Ok(value) => {
            validate_value_size(path, value.len() as u64)?;
            Ok(Some(if markdown { crate::memory_document::decode(&value)? } else { value }))
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(io(error)),
    }
}

#[tauri::command]
pub async fn persistent_kv_get(
    app: AppHandle,
    window: WebviewWindow,
    lock: State<'_, PersistentKvLock>,
    key: String,
) -> Result<Option<String>, String> {
    allow_window_key(&window, &key)?;
    with_store(&app, &lock, move |store| store.get(&key)).await
}

#[tauri::command]
pub async fn persistent_kv_set(
    app: AppHandle,
    window: WebviewWindow,
    lock: State<'_, PersistentKvLock>,
    key: String,
    value: String,
) -> Result<serde_json::Value, String> {
    allow_window_key(&window, &key)?;
    let storage_key = key.clone();
    let receipt = with_store(&app, &lock, move |store| store.set_with_receipt(&storage_key, &value)).await?;
    notify_change(&app, &key);
    Ok(receipt)
}

#[tauri::command]
pub async fn persistent_kv_remove(
    app: AppHandle,
    window: WebviewWindow,
    lock: State<'_, PersistentKvLock>,
    key: String,
) -> Result<(), String> {
    allow_window_key(&window, &key)?;
    let storage_key = key.clone();
    with_store(&app, &lock, move |store| store.remove(&storage_key)).await?;
    notify_change(&app, &key);
    Ok(())
}

#[tauri::command]
pub async fn persistent_kv_list(
    app: AppHandle,
    window: WebviewWindow,
    lock: State<'_, PersistentKvLock>,
) -> Result<Vec<PersistentKvEntry>, String> {
    let companion = window.label() == "companion";
    with_store(&app, &lock, move |store| {
        if companion { store.list_for_prefix(Some("codeghost.companion")) } else { store.list() }
    }).await
}

#[tauri::command]
pub async fn persistent_kv_migrate_secrets(app: AppHandle, window: WebviewWindow, lock: State<'_, PersistentKvLock>) -> Result<usize, String> {
    if window.label() != "main" { return Ok(0); }
    with_store(&app, &lock, |store| store.migrate_secrets()).await
}

#[cfg(test)]
#[path = "persistent_kv_recovery_tests.rs"]
mod recovery_tests;

#[cfg(test)]
#[path = "persistent_kv_tests.rs"]
mod tests;
