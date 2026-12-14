#[path = "execution_log_policy.rs"]
mod policy;
use policy::{Category, Phase, Record, FILE_HEADER, MAX_BATCH, MAX_FILES, MAX_FILE_BYTES, RETENTION_DAYS};
pub use policy::LogEvent;
use crate::refactor_fs::{is_link, open_checked, workspace_identity};
use serde::{Deserialize, Serialize};
use std::{fs::{self, File, OpenOptions}, io::{BufRead, BufReader, Read, Write}, path::{Component, Path, PathBuf},
    sync::{Arc, Mutex}, time::{SystemTime, UNIX_EPOCH}};
use tauri::{Manager, State};
use zip::{write::SimpleFileOptions, CompressionMethod, ZipWriter};

const CONFIG_FILE: &str = "execution-log.json";
const MAX_CONFIG_BYTES: u64 = 16 * 1024;
const RETENTION_MS: u64 = RETENTION_DAYS * 86_400_000;
const PREFIX: &str = "codeghost-execution-";

fn now() -> u64 { SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64 }
fn io_error(error: std::io::Error) -> String { format!("日志文件操作失败（{:?}）；请检查目录权限或剩余空间", error.kind()) }

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Configuration { schema_version: u8, directory: PathBuf }

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LogStatus {
    directory: String,
    default_directory: String,
    configured: bool,
    active: bool,
    last_error: Option<String>,
    file_count: usize,
    total_bytes: u64,
    retention_days: u64,
    max_total_bytes: u64,
}

struct LogFile { path: PathBuf, modified: u64, bytes: u64 }
struct Writer {
    configuration_root: PathBuf,
    directory: PathBuf,
    default_directory: PathBuf,
    configured: bool,
    directory_identity: Option<String>,
    directory_guard: Option<File>,
    current: Option<(PathBuf, File, u64)>,
    run_id: String,
    sequence: u64,
    current_day: u64,
    last_error: Option<String>,
}

pub struct ExecutionLogState(Arc<Mutex<Writer>>);

fn prepare_directory(path: &Path) -> Result<String, String> {
    if !path.is_absolute() || path.parent().is_none() { return Err("请选择本地文件夹的绝对路径，不能使用磁盘根目录".into()); }
    let mut current = PathBuf::new();
    for component in path.components() {
        if matches!(component, Component::CurDir | Component::ParentDir) { return Err("日志目录不能包含相对路径段".into()); }
        #[cfg(windows)]
        if let Component::Prefix(prefix) = component {
            if !matches!(prefix.kind(), std::path::Prefix::Disk(_) | std::path::Prefix::VerbatimDisk(_)) {
                return Err("日志仅支持本地磁盘目录，不支持网络或设备路径".into());
            }
        }
        current.push(component);
        if matches!(component, Component::Prefix(_)) { continue; }
        match fs::symlink_metadata(&current) {
            Ok(metadata) if metadata.is_dir() && !is_link(&metadata) => {},
            Ok(_) => return Err("日志目录包含链接或不是普通目录".into()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => fs::create_dir(&current).map_err(io_error)?,
            Err(error) => return Err(io_error(error)),
        }
    }
    let identity = workspace_identity(path).map_err(|_| "日志目录身份检查失败，不接受链接目录")?;
    let mut probe = tempfile::NamedTempFile::new_in(path).map_err(io_error)?;
    probe.write_all(b"CodeGhost log permission check").map_err(io_error)?;
    Ok(identity)
}

fn load_configuration(root: &Path) -> Result<Option<Configuration>, String> {
    let path = root.join(CONFIG_FILE);
    if !path.try_exists().map_err(io_error)? { return Ok(None); }
    let file = open_checked(&path, false).map_err(|_| "日志设置不是可读取的普通文件")?;
    if file.metadata().map_err(io_error)?.len() > MAX_CONFIG_BYTES { return Err("日志设置过大，请重新选择目录".into()); }
    let configuration: Configuration = serde_json::from_reader(file).map_err(|_| "日志设置损坏，请重新确认目录")?;
    if configuration.schema_version != 1 || !configuration.directory.is_absolute() { return Err("日志设置版本或目录无效，请重新确认".into()); }
    Ok(Some(configuration))
}

fn managed_name(name: &str) -> bool {
    let Some(identity) = name.strip_prefix(PREFIX).and_then(|value| value.strip_suffix(".jsonl")) else { return false; };
    identity.len() >= 8 && identity.len() <= 96 && identity.bytes().all(|value| value.is_ascii_hexdigit() || value == b'-')
}

impl Writer {
    fn check_directory(&self) -> Result<(), String> {
        let actual = workspace_identity(&self.directory).map_err(|_| "日志目录不可用或已被替换，请重新选择")?;
        if self.directory_identity.as_ref() != Some(&actual) { return Err("日志目录身份发生变化，请重新选择".into()); }
        Ok(())
    }

    fn files(&self) -> Result<Vec<LogFile>, String> {
        self.check_directory()?;
        let mut files = Vec::new();
        for entry in fs::read_dir(&self.directory).map_err(io_error)? {
            let entry = entry.map_err(io_error)?;
            if !managed_name(&entry.file_name().to_string_lossy()) { continue; }
            let Ok(mut file) = open_checked(&entry.path(), false) else { continue; };
            let metadata = file.metadata().map_err(io_error)?;
            let mut header = vec![0; FILE_HEADER.len()];
            if file.read_exact(&mut header).is_err() || header != FILE_HEADER.as_bytes() { continue; }
            let modified = metadata.modified().unwrap_or(UNIX_EPOCH).duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64;
            files.push(LogFile { path: entry.path(), modified, bytes: metadata.len() });
        }
        files.sort_by(|left, right| left.modified.cmp(&right.modified).then_with(|| left.path.cmp(&right.path)));
        Ok(files)
    }

    fn prune(&mut self, reserve: usize) -> Result<(), String> {
        let files = self.files()?;
        let mut remaining = files.len();
        for file in files {
            let current = self.current.as_ref().is_some_and(|value| value.0 == file.path);
            if !current && (file.modified.saturating_add(RETENTION_MS) < now() || remaining + reserve > MAX_FILES) {
                self.check_directory()?;
                open_checked(&file.path, false).map_err(|_| "旧日志被替换，已停止清理")?;
                fs::remove_file(&file.path).map_err(io_error)?;
                remaining -= 1;
            }
        }
        Ok(())
    }

    fn rotate(&mut self) -> Result<(), String> {
        self.current = None;
        self.prune(1)?;
        let path = self.directory.join(format!("{PREFIX}{}-{:x}.jsonl", self.run_id, self.sequence));
        let mut file = OpenOptions::new().read(true).append(true).create_new(true).open(&path).map_err(io_error)?;
        file.write_all(FILE_HEADER.as_bytes()).map_err(io_error)?;
        self.current = Some((path, file, FILE_HEADER.len() as u64));
        self.current_day = now() / 86_400_000;
        Ok(())
    }

    fn append(&mut self, events: Vec<LogEvent>) -> Result<(), String> {
        if events.len() > MAX_BATCH { return Err("单批执行日志超过100条限制".into()); }
        self.check_directory()?;
        for event in events {
            self.sequence = self.sequence.saturating_add(1);
            let record = Record { schema_version: 1, timestamp: now(), run_id: self.run_id.clone(), sequence: self.sequence, event: event.sanitized() };
            let mut bytes = serde_json::to_vec(&record).map_err(|_| "执行日志编码失败")?;
            bytes.push(b'\n');
            if self.current_day != now() / 86_400_000 || self.current.as_ref().is_none_or(|file| file.2 + bytes.len() as u64 > MAX_FILE_BYTES) { self.rotate()?; }
            let (path, file, length) = self.current.as_mut().ok_or("日志文件未打开")?;
            if crate::refactor_fs::identity(file).map_err(|_| "日志文件检查失败")?.1 != 1 || is_link(&fs::symlink_metadata(path).map_err(io_error)?) {
                return Err("日志文件被替换或存在硬链接，已停止写入".into());
            }
            file.write_all(&bytes).map_err(io_error)?;
            *length += bytes.len() as u64;
        }
        if let Some((_, file, _)) = self.current.as_mut() { file.flush().map_err(io_error)?; }
        self.last_error = None;
        Ok(())
    }

    fn status(&mut self) -> LogStatus {
        let files = match self.prune(0).and_then(|_| self.files()) {
            Ok(files) => files,
            Err(error) => { self.last_error = Some(error); Vec::new() }
        };
        LogStatus { directory: self.directory.to_string_lossy().into_owned(), default_directory: self.default_directory.to_string_lossy().into_owned(),
            configured: self.configured, active: self.last_error.is_none(), last_error: self.last_error.clone(), file_count: files.len(),
            total_bytes: files.iter().map(|file| file.bytes).sum(), retention_days: RETENTION_DAYS, max_total_bytes: MAX_FILE_BYTES * MAX_FILES as u64 }
    }

    fn configure(&mut self, directory: PathBuf) -> Result<LogStatus, String> {
        let identity = prepare_directory(&directory)?;
        let guard = open_checked(&directory, true).map_err(|_| "无法锁定日志目录")?;
        prepare_directory(&self.configuration_root)?;
        let destination = self.configuration_root.join(CONFIG_FILE);
        if destination.try_exists().map_err(io_error)? { open_checked(&destination, false).map_err(|_| "日志设置文件包含链接，拒绝覆盖")?; }
        let mut staged = tempfile::NamedTempFile::new_in(&self.configuration_root).map_err(io_error)?;
        serde_json::to_writer(staged.as_file_mut(), &Configuration { schema_version: 1, directory: directory.clone() }).map_err(|_| "日志设置编码失败")?;
        staged.as_file().sync_all().map_err(io_error)?;
        staged.persist(destination).map_err(|error| io_error(error.error))?;
        self.current = None;
        self.directory = directory;
        self.directory_identity = Some(identity);
        self.directory_guard = Some(guard);
        self.configured = true;
        let result = self.append(vec![LogEvent::new(Category::App, Phase::Success, "configure")]);
        if let Err(error) = result { self.last_error = Some(error); }
        Ok(self.status())
    }
}

impl ExecutionLogState {
    pub fn new(configuration_root: PathBuf, default_directory: PathBuf) -> Self {
        let configuration = load_configuration(&configuration_root);
        let (directory, configured, error) = match configuration {
            Ok(Some(value)) => (value.directory, true, None),
            Ok(None) => (default_directory.clone(), false, None),
            Err(error) => (default_directory.clone(), false, Some(error)),
        };
        let mut writer = Writer { configuration_root, directory: directory.clone(), default_directory, configured,
            directory_identity: None, directory_guard: None, current: None,
            run_id: format!("{:x}-{:x}", SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_nanos(), std::process::id()),
            sequence: 0, current_day: 0, last_error: None };
        let initialized = prepare_directory(&directory).and_then(|identity| {
            writer.directory_guard = Some(open_checked(&directory, true).map_err(|_| "无法锁定日志目录")?);
            writer.directory_identity = Some(identity);
            writer.append(vec![LogEvent::new(Category::App, Phase::Start, "startup")])
        });
        writer.last_error = initialized.err().or(error);
        Self(Arc::new(Mutex::new(writer)))
    }

    pub fn record(&self, event: LogEvent) {
        if let Ok(mut writer) = self.0.lock() {
            if let Err(error) = writer.append(vec![event]) { writer.last_error = Some(error); }
        }
    }

    pub fn install_panic_hook(&self) {
        let writer = self.0.clone();
        let previous = std::panic::take_hook();
        std::panic::set_hook(Box::new(move |information| {
            if let Ok(mut writer) = writer.try_lock() { let _ = writer.append(vec![LogEvent::new(Category::Runtime, Phase::Failure, "panic")]); }
            previous(information);
        }));
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportReceipt { file_count: usize, event_count: usize, skipped_records: usize, bytes: u64 }

fn export_snapshot(writer: &mut Writer, path: &Path, product_version: &str, dropped_events: u32) -> Result<ExportReceipt, String> {
    if !path.is_absolute() || !path.extension().is_some_and(|value| value.eq_ignore_ascii_case("zip")) { return Err("日志包必须保存为绝对路径的 ZIP 文件".into()); }
    if path.try_exists().map_err(io_error)? { return Err("目标文件已存在，请更换文件名，避免覆盖已有文件".into()); }
    let parent = path.parent().ok_or("日志包没有有效的父目录")?;
    workspace_identity(parent).map_err(|_| "导出目录不可用或包含链接")?;
    let files: Vec<_> = writer.files()?.into_iter().filter(|file| file.modified.saturating_add(RETENTION_MS) >= now())
        .rev().take(MAX_FILES).collect();
    let mut staged = tempfile::NamedTempFile::new_in(parent).map_err(io_error)?;
    let mut event_count = 0;
    let mut skipped_records = 0;
    let mut file_count = 0;
    {
        let mut archive = ZipWriter::new(staged.as_file_mut());
        let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated).unix_permissions(0o600);
        for entry in files {
            if entry.bytes > MAX_FILE_BYTES { skipped_records += 1; continue; }
            let file = open_checked(&entry.path, false).map_err(|_| "日志文件不可读或已被替换")?;
            let reader = BufReader::new(file.take(MAX_FILE_BYTES + 1));
            let name = entry.path.file_name().and_then(|value| value.to_str()).ok_or("日志文件名无效")?;
            archive.start_file(name, options).map_err(|_| "无法创建日志压缩条目")?;
            archive.write_all(FILE_HEADER.as_bytes()).map_err(io_error)?;
            for line in reader.lines().skip(1) {
                let line = line.map_err(io_error)?;
                let record = serde_json::from_str::<Record>(&line).ok().and_then(Record::sanitized);
                if let Some(record) = record {
                    serde_json::to_writer(&mut archive, &record).map_err(|_| "无法写入安全日志条目")?;
                    archive.write_all(b"\n").map_err(io_error)?;
                    event_count += 1;
                } else { skipped_records += 1; }
            }
            file_count += 1;
        }
        let version = if product_version.len() <= 32 && product_version.starts_with('v')
            && product_version[1..].chars().all(|value| value.is_ascii_digit() || value == '.') { product_version } else { "unknown" };
        archive.start_file("manifest.json", options).map_err(|_| "无法创建日志清单")?;
        serde_json::to_writer_pretty(&mut archive, &serde_json::json!({ "format": "codeghost.execution.bundle.v1", "generatedAt": now(),
            "productVersion": version, "runtimeVersion": env!("CARGO_PKG_VERSION"), "platform": std::env::consts::OS,
            "architecture": std::env::consts::ARCH, "fileCount": file_count, "eventCount": event_count,
            "skippedRecords": skipped_records, "clientDroppedEvents": dropped_events, "logWriteHealthy": writer.last_error.is_none(),
            "privacy": "仅含操作名、状态、耗时、协议、HTTP状态码与错误分类；供应商、模型、会话为本次运行编号；不含请求/响应正文、凭据、URL、项目路径或命令参数。" })).map_err(|_| "无法写入日志清单")?;
        archive.start_file("说明.txt", options).map_err(|_| "无法创建排查说明")?;
        archive.write_all("CodeGhost 本地执行日志\n时间 timestamp 为 Unix 毫秒；runId 区分运行，traceId 关联开始/结束，sequence 为原生写入顺序。\nphase=failure 表示失败，cancelled 表示取消；HTTP 2xx 只说明请求返回，不证明任务或生成完成。\nproviderRef/modelRef/sessionRef 仅为本次运行匿名编号。errorCode 为安全分类，不是供应商原始报错正文。\n启动后没有 shutdown 可能是进程异常退出，但不能单凭这一点断定崩溃。\n仅包含仍在保留期内的受管日志；被跳过或丢失的记录计数见 manifest.json。\n发送前请检查内容；日志不会自动上传，也不包含项目文件或对话原文。\n".as_bytes()).map_err(io_error)?;
        archive.finish().map_err(|_| "日志压缩包写入未完成")?;
    }
    let bytes = staged.as_file().metadata().map_err(io_error)?.len();
    staged.as_file().sync_all().map_err(io_error)?;
    staged.persist_noclobber(path).map_err(|error| io_error(error.error))?;
    Ok(ExportReceipt { file_count, event_count, skipped_records, bytes })
}

#[tauri::command]
pub async fn execution_log_status(state: State<'_, ExecutionLogState>) -> Result<LogStatus, String> {
    let shared = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || shared.lock().map_err(|_| "日志服务锁不可用".to_string()).map(|mut writer| writer.status()))
        .await.map_err(|_| "日志状态读取任务失败")?
}

#[tauri::command]
pub async fn configure_execution_log(directory: String, state: State<'_, ExecutionLogState>) -> Result<LogStatus, String> {
    let shared = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || shared.lock().map_err(|_| "日志服务锁不可用".to_string())?.configure(PathBuf::from(directory)))
        .await.map_err(|_| "日志设置任务失败")?
}

#[tauri::command]
pub async fn append_execution_logs(events: Vec<LogEvent>, state: State<'_, ExecutionLogState>) -> Result<(), String> {
    let shared = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut writer = shared.lock().map_err(|_| "日志服务锁不可用")?;
        let result = writer.append(events);
        if let Err(error) = &result { writer.last_error = Some(error.clone()); }
        result
    }).await.map_err(|_| "日志写入任务失败")?
}

#[tauri::command]
pub async fn export_execution_logs(path: String, product_version: String, dropped_events: u32, state: State<'_, ExecutionLogState>) -> Result<ExportReceipt, String> {
    let shared = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut writer = shared.lock().map_err(|_| "日志服务锁不可用")?;
        if let Err(error) = writer.append(vec![LogEvent::new(Category::App, Phase::Info, "export")]) { writer.last_error = Some(error); }
        export_snapshot(&mut writer, Path::new(&path), &product_version, dropped_events)
    }).await.map_err(|_| "日志导出任务失败")?
}

pub fn initialize(app: &tauri::App) -> Result<(), String> {
    let root = app.path().app_data_dir().map_err(|_| "无法定位日志设置目录")?;
    let home = app.path().home_dir().map_err(|_| "无法定位用户目录")?;
    let directory = if cfg!(debug_assertions) { home.join("CodeGhost/dev/log") } else { home.join("CodeGhost/log") };
    let state = ExecutionLogState::new(root, directory);
    state.install_panic_hook();
    app.manage(state);
    Ok(())
}

pub fn record_shutdown<Runtime: tauri::Runtime>(app: &tauri::AppHandle<Runtime>) {
    if let Some(state) = app.try_state::<ExecutionLogState>() { state.record(LogEvent::new(Category::App, Phase::Info, "shutdown")); }
}

#[cfg(test)]
#[path = "execution_log_tests.rs"]
mod tests;
