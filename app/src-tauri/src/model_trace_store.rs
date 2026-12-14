use crate::{
    persistent_kv_process_lock::StoreProcessLock,
    refactor_fs::{is_link, open_checked},
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};
#[path = "model_trace_export.rs"]
mod export;
#[cfg(test)]
#[path = "model_trace_tests.rs"]
mod tests;

const MAX_TOTAL_BYTES: u64 = 128 * 1024 * 1024;
const MAX_EVENT_BYTES: u64 = 6 * 1024 * 1024;
const MAX_FILES: usize = 4000;
static SEQUENCE: AtomicU64 = AtomicU64::new(0);
fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
fn io_error(_: std::io::Error) -> String {
    "模型 Trace 存储失败，请检查目录权限、占用与剩余空间".into()
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Mode {
    #[default]
    Off,
    Metadata,
    Content,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Policy {
    mode: Mode,
    retention_days: u64,
}
impl Default for Policy {
    fn default() -> Self {
        Self {
            mode: Mode::Off,
            retention_days: 30,
        }
    }
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Context {
    provider_id: Option<String>,
    model: Option<String>,
    protocol: Option<String>,
    session_id: Option<String>,
    request_id: Option<String>,
    probe: Option<bool>,
    trace_id: Option<String>,
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Event {
    trace_id: String,
    phase: String,
    timestamp: u64,
    context: Context,
    endpoint: Option<String>,
    operation: Option<String>,
    body_state: Option<String>,
    request_body: Option<Value>,
    request_parameters: Option<Value>,
    http_status: Option<u16>,
    upstream_request_id: Option<String>,
    duration_ms: Option<u64>,
    response_bytes: Option<u64>,
    outcome: Option<String>,
    input_tokens: Option<u64>,
    output_tokens: Option<u64>,
    estimated: Option<bool>,
    error_code: Option<String>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    #[serde(flatten)]
    policy: Policy,
    directory: String,
    file_count: usize,
    total_bytes: u64,
    max_total_bytes: u64,
    max_files: usize,
}
struct TraceFile {
    path: PathBuf,
    bytes: u64,
    timestamp: u64,
}
pub struct TraceStore {
    directory: PathBuf,
}

fn checked_directory(path: &Path) -> Result<(), String> {
    if !path.is_absolute() {
        return Err("Trace 目录必须是应用数据绝对路径".into());
    }
    for ancestor in path.ancestors() {
        if ancestor.as_os_str().is_empty() {
            continue;
        }
        let metadata = fs::symlink_metadata(ancestor).map_err(io_error)?;
        if !metadata.is_dir() || is_link(&metadata) {
            return Err("Trace 目录不能包含符号链接或目录联接".into());
        }
    }
    Ok(())
}
fn read_checked(path: &Path, limit: u64) -> Result<Vec<u8>, String> {
    let mut file = open_checked(path, false).map_err(|_| "Trace 文件不是安全的普通文件")?;
    if file.metadata().map_err(io_error)?.len() > limit {
        return Err("Trace 文件超出安全上限".into());
    }
    let mut buffer = Vec::new();
    (&mut file)
        .take(limit + 1)
        .read_to_end(&mut buffer)
        .map_err(io_error)?;
    if buffer.len() as u64 > limit {
        return Err("Trace 文件读取时大小改变".into());
    }
    Ok(buffer)
}
fn atomic_write(directory: &Path, path: &Path, content: &[u8]) -> Result<(), String> {
    if path.exists() {
        open_checked(path, false).map_err(|_| "Trace 目标不可覆盖链接")?;
    }
    let mut staged = tempfile::NamedTempFile::new_in(directory).map_err(io_error)?;
    staged.write_all(content).map_err(io_error)?;
    staged.as_file().sync_all().map_err(io_error)?;
    staged
        .persist(path)
        .map_err(|error| io_error(error.error))?;
    Ok(())
}
impl TraceStore {
    pub fn from_app_data(root: &Path) -> Result<Self, String> {
        checked_directory(root)?;
        let directory = root.join("model-trace");
        if !directory.exists() {
            match fs::create_dir(&directory) {
                Ok(()) => {}
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
                Err(error) => return Err(io_error(error)),
            }
        }
        checked_directory(&directory)?;
        let lock = directory.join(".transaction.lock");
        if lock.exists() {
            open_checked(&lock, false).map_err(|_| "Trace 锁文件不安全")?;
        }
        Ok(Self { directory })
    }
    fn policy(&self) -> Result<Policy, String> {
        let path = self.directory.join("policy.json");
        if !path.exists() {
            return Ok(Policy::default());
        }
        let policy: Policy = serde_json::from_slice(&read_checked(&path, 4096)?)
            .map_err(|_| "Trace 策略损坏，未自动恢复或扩大采集范围")?;
        if ![7, 30, 90].contains(&policy.retention_days) {
            return Err("Trace 保留期无效".into());
        }
        Ok(policy)
    }
    fn files(&self) -> Result<Vec<TraceFile>, String> {
        let mut files = Vec::new();
        for entry in fs::read_dir(&self.directory).map_err(io_error)? {
            let entry = entry.map_err(io_error)?;
            let name = entry.file_name();
            let Some(name) = name.to_str() else { continue };
            let Some(stem) = name
                .strip_prefix("trace-")
                .and_then(|text| text.strip_suffix(".json"))
            else {
                continue;
            };
            let parts: Vec<_> = stem.split('-').collect();
            if parts.len() != 3
                || parts[0].len() != 13
                || parts[2].len() != 10
                || parts[1].len() > 10
                || parts
                    .iter()
                    .any(|part| part.is_empty() || !part.bytes().all(|byte| byte.is_ascii_digit()))
            {
                continue;
            }
            let timestamp = parts[0].parse::<u64>().map_err(|_| "Trace 文件时间无效")?;
            let path = entry.path();
            let file =
                open_checked(&path, false).map_err(|_| "Trace 文件包含链接，已停止清理或导出")?;
            let metadata = file.metadata().map_err(io_error)?;
            files.push(TraceFile {
                path,
                bytes: metadata.len(),
                timestamp,
            });
        }
        files.sort_by(|left, right| {
            left.timestamp
                .cmp(&right.timestamp)
                .then_with(|| left.path.cmp(&right.path))
        });
        Ok(files)
    }
    fn prune(&self, policy: &Policy, incoming_bytes: u64) -> Result<(), String> {
        let files = self.files()?;
        let mut total: u64 = files.iter().map(|file| file.bytes).sum();
        let mut count = files.len();
        let limit = MAX_FILES - usize::from(incoming_bytes > 0);
        for file in files {
            if file
                .timestamp
                .saturating_add(policy.retention_days * 86_400_000)
                >= now()
                && total + incoming_bytes <= MAX_TOTAL_BYTES
                && count <= limit
            {
                continue;
            }
            open_checked(&file.path, false).map_err(|_| "清理前 Trace 文件身份改变")?;
            fs::remove_file(file.path).map_err(io_error)?;
            total = total.saturating_sub(file.bytes);
            count -= 1;
        }
        Ok(())
    }
    pub fn get_policy(&self) -> Result<Policy, String> {
        let _lock = StoreProcessLock::acquire(&self.directory)?;
        self.policy()
    }
    pub fn status(&self) -> Result<Status, String> {
        let _lock = StoreProcessLock::acquire(&self.directory)?;
        let policy = self.policy()?;
        self.prune(&policy, 0)?;
        let files = self.files()?;
        Ok(Status {
            policy,
            directory: self.directory.to_string_lossy().into(),
            file_count: files.len(),
            total_bytes: files.iter().map(|file| file.bytes).sum(),
            max_total_bytes: MAX_TOTAL_BYTES,
            max_files: MAX_FILES,
        })
    }
    pub fn configure(&self, policy: Policy, content_acknowledged: bool) -> Result<Status, String> {
        if ![7, 30, 90].contains(&policy.retention_days)
            || matches!(policy.mode, Mode::Content) && !content_acknowledged
        {
            return Err("正文采集须明确确认敏感内容风险，保留期仅支持7/30/90天".into());
        }
        {
            let _lock = StoreProcessLock::acquire(&self.directory)?;
            atomic_write(
                &self.directory,
                &self.directory.join("policy.json"),
                &serde_json::to_vec(&policy).map_err(|_| "Trace 策略编码失败")?,
            )?;
        }
        self.status()
    }
    pub fn append(&self, mut event: Event) -> Result<(), String> {
        validate_event(&event)?;
        let _lock = StoreProcessLock::acquire(&self.directory)?;
        let policy = self.policy()?;
        if matches!(policy.mode, Mode::Off) {
            return Ok(());
        }
        if !matches!(policy.mode, Mode::Content) {
            event.request_body = None;
            if event.phase == "request" {
                event.body_state = Some("metadata-only".into());
            }
        }
        let payload = serde_json::to_vec(
            &json!({"format":"codeghost.model-trace.event.v1", "recordedAt":now(), "event":event}),
        )
        .map_err(|_| "Trace 编码失败")?;
        if payload.len() as u64 > MAX_EVENT_BYTES {
            return Err("Trace 记录超出6 MiB上限，未保存；不视为完整审计".into());
        }
        self.prune(&policy, payload.len() as u64)?;
        let path = self.directory.join(format!(
            "trace-{:013}-{}-{:010}.json",
            now(),
            std::process::id(),
            SEQUENCE.fetch_add(1, Ordering::Relaxed)
        ));
        let mut file = tempfile::NamedTempFile::new_in(&self.directory).map_err(io_error)?;
        file.write_all(&payload).map_err(io_error)?;
        file.as_file().sync_all().map_err(io_error)?;
        file.persist_noclobber(path)
            .map_err(|error| io_error(error.error))?;
        Ok(())
    }
    pub fn export(
        &self,
        path: &Path,
        product_version: &str,
        client_dropped_events: u32,
    ) -> Result<Value, String> {
        export::write(self, path, product_version, client_dropped_events)
    }
}
fn validate_event(event: &Event) -> Result<(), String> {
    let strings = [
        &event.context.provider_id,
        &event.context.model,
        &event.context.protocol,
        &event.context.session_id,
        &event.context.request_id,
        &event.context.trace_id,
        &event.operation,
        &event.upstream_request_id,
        &event.body_state,
        &event.error_code,
    ];
    if event.trace_id.is_empty()
        || event.trace_id.len() > 80
        || !event
            .trace_id
            .bytes()
            .all(|value| value.is_ascii_alphanumeric() || value == b'-')
        || !["request", "headers", "transport-end", "result"].contains(&event.phase.as_str())
        || strings.iter().any(|text| {
            text.as_ref()
                .is_some_and(|text| text.len() > 800 || text.contains('\0'))
        })
        || event.outcome.as_ref().is_some_and(|value| {
            !["success", "failure", "cancelled", "completed", "error"].contains(&value.as_str())
        })
        || event
            .http_status
            .is_some_and(|status| !(100..=599).contains(&status))
    {
        return Err("模型 Trace 元数据无效".into());
    }
    if let Some(endpoint) = &event.endpoint {
        let url = url::Url::parse(endpoint).map_err(|_| "Trace 服务地址无效")?;
        if !["https", "http"].contains(&url.scheme())
            || url.origin().ascii_serialization() != *endpoint
        {
            return Err("Trace 仅保留服务源站，不接受路径、查询或认证信息".into());
        }
    }
    if event.request_body.is_some()
        && (event.phase != "request" || event.body_state.as_deref() != Some("redacted-json"))
    {
        return Err("Trace 正文范围无效".into());
    }
    if let Some(parameters) = &event.request_parameters {
        validate_parameters(parameters)?;
    }
    Ok(())
}
fn validate_parameters(parameters: &Value) -> Result<(), String> {
    let object = parameters.as_object().ok_or("Trace 参数必须为白名单对象")?;
    let primitive = |value: &Value| {
        value.is_null()
            || value.is_number()
            || value.is_boolean()
            || value
                .as_str()
                .is_some_and(|text| text.len() <= 800 && !text.contains('\0'))
    };
    for (key, value) in object {
        let nested: &[&str] = match key.as_str() {
            "model"
            | "max_tokens"
            | "max_completion_tokens"
            | "max_output_tokens"
            | "stream"
            | "reasoning_effort" => {
                if !primitive(value) {
                    return Err("Trace 请求参数无效".into());
                }
                continue;
            }
            "reasoning" => &["effort", "summary"],
            "thinking" => &["type", "budget_tokens"],
            "output_config" => &["effort"],
            _ => return Err("Trace 请求参数不在白名单内".into()),
        };
        let fields = value.as_object().ok_or("Trace 推理配置必须是白名单对象")?;
        if fields
            .iter()
            .any(|(field, item)| !nested.contains(&field.as_str()) || !primitive(item))
        {
            return Err("Trace 推理参数无效".into());
        }
    }
    Ok(())
}

pub fn dispatch(root: &Path, command: &str, args: &Value) -> Result<Value, String> {
    let store = TraceStore::from_app_data(root)?;
    match command {
        "model_trace_policy" => Ok(json!(store.get_policy()?)),
        "model_trace_status" => Ok(json!(store.status()?)),
        "append_model_trace" => {
            store.append(
                serde_json::from_value(args["event"].clone()).map_err(|_| "Trace 事件结构无效")?,
            )?;
            Ok(Value::Null)
        }
        _ => Err("原生运行时不能更改或导出审计策略，请使用桌面设置".into()),
    }
}
