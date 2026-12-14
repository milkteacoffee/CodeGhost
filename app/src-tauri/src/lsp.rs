use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs::File;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Stdio};
use std::sync::{mpsc, Mutex, Arc, atomic::{AtomicBool, Ordering}};
use std::time::{Duration, Instant};
use tauri::State;
use url::Url;

use crate::process_command::background_command;
use crate::system_resources::ResourceState;
use crate::workspace::WorkspaceState;

const RPC_TIMEOUT: Duration = Duration::from_secs(20);
const SEMANTIC_TIMEOUT: Duration = Duration::from_secs(60);
const DEFAULT_DIAGNOSTICS_WAIT_MS: u64 = 4_000;
const MAX_DIAGNOSTICS_WAIT_MS: u64 = 30_000;
const MAX_DIAGNOSTICS: usize = 100;
const MAX_MESSAGE_BYTES: usize = 4 * 1024 * 1024;
const MAX_DOCUMENT_BYTES: u64 = 2 * 1024 * 1024;

#[cfg(test)]
#[path = "lsp_audit_tests.rs"]
mod audit_tests;

#[derive(Default)]
pub struct LspState {
    servers: Mutex<HashMap<String, ManagedLanguageServer>>,
    cancelled: Arc<AtomicBool>,
}

impl LspState {
    /// 只发出停止信号，不等待持有服务器锁的 RPC，避免取消路径自锁。
    /// 服务器回收仍由 disconnect_all 或状态析构负责。
    pub(crate) fn cancel(&self) {
        self.cancelled.store(true, Ordering::Release);
    }
}

struct ManagedLanguageServer {
    child: Child,
    stdin: ChildStdin,
    messages: mpsc::Receiver<Result<Value, String>>,
    next_id: u64,
    signature: String,
    root: PathBuf,
    name: String,
    document_versions: HashMap<String, i32>,
    // None means this server does not report indexing readiness.
    quiescent: Option<bool>,
    cancelled: Arc<AtomicBool>,
}

impl Drop for ManagedLanguageServer {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[derive(Debug, Deserialize)]
pub struct LanguageServerRequest {
    pub server_id: String,
    pub name: String,
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    pub path: String,
    pub line: usize,
    pub column: Option<usize>,
    pub workspace_path: Option<String>,
    pub include_declaration: Option<bool>,
    pub max_results: Option<usize>,
    pub require_complete: Option<bool>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct LanguageLocation {
    pub relative_path: String,
    pub line: usize,
    pub column: usize,
    pub preview: String,
    pub server_name: String,
    pub semantic: bool,
}

#[derive(Clone, Copy)]
pub(crate) enum QueryKind {
    Definition,
    References,
}

#[tauri::command]
pub fn lsp_definition(
    workspace: State<'_, WorkspaceState>,
    state: State<'_, LspState>,
    resources: State<'_, ResourceState>,
    request: LanguageServerRequest,
) -> Result<Vec<LanguageLocation>, String> {
    execute_query(
        &workspace,
        &state,
        &resources,
        request,
        QueryKind::Definition,
    )
}

#[tauri::command]
pub fn lsp_references(
    workspace: State<'_, WorkspaceState>,
    state: State<'_, LspState>,
    resources: State<'_, ResourceState>,
    request: LanguageServerRequest,
) -> Result<Vec<LanguageLocation>, String> {
    execute_query(
        &workspace,
        &state,
        &resources,
        request,
        QueryKind::References,
    )
}

#[tauri::command]
pub fn lsp_disconnect_all(state: State<'_, LspState>) -> Result<(), String> {
    disconnect_all(&state)
}

pub(crate) fn disconnect_all(state: &LspState) -> Result<(), String> {
    state
        .servers
        .lock()
        .map_err(|_| "语言服务器管理器已锁定".to_string())?
        .clear();
    Ok(())
}

/// 只管理当前宿主、当前项目拥有的连接，绝不根据历史PID接管其他进程。
#[tauri::command]
pub fn lsp_runtime(workspace: State<'_, WorkspaceState>,state: State<'_,LspState>,workspace_path:String,server_id:Option<String>) -> Result<Value,String> {
    let root=workspace.root_for(Some(&workspace_path))?;
    let mut servers=state.servers.try_lock().map_err(|_| "语言服务器正在执行查询，请稍后刷新")?;
    if let Some(id)=server_id {
        if !servers.get(&id).is_some_and(|server|server.root==root) { return Err("当前项目没有这个托管连接".into()); }
        servers.remove(&id);
    }
    let mut rows=Vec::new();
    for (id,server) in servers.iter_mut().filter(|(_,server)|server.root==root) {
        let status=match server.child.try_wait().map_err(|_| "无法读取托管语言服务器状态")? {
            None=>"running",Some(code) if code.success()=>"stopped",Some(_)=>"crashed",
        };
        rows.push(json!({"id":id,"name":server.name,"status":status,"pid":server.child.id(),"memoryBytes":managed_memory(&server.child)}));
    }
    Ok(json!({"servers":rows,"scope":"current-host"}))
}

#[cfg(windows)]
fn managed_memory(child:&Child)->Option<u64>{
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::System::ProcessStatus::{GetProcessMemoryInfo,PROCESS_MEMORY_COUNTERS};
    let mut counters=PROCESS_MEMORY_COUNTERS::default();
    counters.cb=std::mem::size_of::<PROCESS_MEMORY_COUNTERS>() as u32;
    (unsafe{GetProcessMemoryInfo(child.as_raw_handle(),&mut counters,std::mem::size_of::<PROCESS_MEMORY_COUNTERS>() as u32)}!=0)
        .then_some(counters.WorkingSetSize as u64)
}

#[cfg(not(windows))]
fn managed_memory(_child:&Child)->Option<u64>{None}

fn acquire_server<'a>(
    servers: &'a mut HashMap<String, ManagedLanguageServer>,
    request: &LanguageServerRequest,
    root: &Path,
    resources: &ResourceState,
    signature: String,
    cancelled: &Arc<AtomicBool>,
) -> Result<&'a mut ManagedLanguageServer, String> {
    if cancelled.load(Ordering::Acquire) { return Err("语言服务器操作已取消".into()); }
    let should_restart = servers.get_mut(&request.server_id).map_or(false, |server| {
        server.signature != signature
            || server.root != root
            || server.child.try_wait().ok().flatten().is_some()
    });
    if should_restart {
        servers.remove(&request.server_id);
    }
    if !servers.contains_key(&request.server_id) {
        let server = start_server_cancellable(request, root, resources, signature, cancelled.clone())?;
        servers.insert(request.server_id.clone(), server);
    }
    servers
        .get_mut(&request.server_id)
        .ok_or_else(|| "语言服务器未能启动".to_string())
}

#[derive(Debug, Deserialize)]
pub struct LanguageDiagnosticsRequest {
    pub server_id: String,
    pub name: String,
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    pub path: String,
    pub workspace_path: Option<String>,
    /** 等待 publishDiagnostics 的毫秒数；超出即返回已收到的部分。 */
    pub wait_ms: Option<u64>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct LanguageDiagnostic {
    pub file: String,
    pub line: usize,
    pub column: usize,
    pub severity: String,
    pub message: String,
    pub code: Option<String>,
    pub server_name: String,
}

/**
 * 拉取单个文件的语言服务器诊断。
 *
 * 与定义/引用查询不同，这里不发请求而是同步文档后等待服务器主动推送
 * `textDocument/publishDiagnostics`：诊断本来就是通知而非请求响应，
 * 用请求去"问"没有对应方法。等不到就返回空列表，由调用方决定如何处理，
 * 不把"没有诊断"伪装成"没有错误"。
 */
#[tauri::command]
pub fn lsp_diagnostics(
    workspace: State<'_, WorkspaceState>,
    state: State<'_, LspState>,
    resources: State<'_, ResourceState>,
    request: LanguageDiagnosticsRequest,
) -> Result<Vec<LanguageDiagnostic>, String> {
    diagnostics_in_workspace(&workspace, &state, &resources, request)
}

pub(crate) fn diagnostics_in_workspace(
    workspace: &WorkspaceState,
    state: &LspState,
    resources: &ResourceState,
    request: LanguageDiagnosticsRequest,
) -> Result<Vec<LanguageDiagnostic>, String> {
    let query = LanguageServerRequest {
        server_id: request.server_id.clone(),
        name: request.name.clone(),
        command: request.command.clone(),
        args: request.args.clone(),
        path: request.path.clone(),
        line: 1,
        column: Some(1),
        workspace_path: request.workspace_path.clone(),
        include_declaration: None,
        max_results: None,
        require_complete: None,
    };
    validate_request(&query)?;
    let root = workspace.root_for(request.workspace_path.as_deref())?;
    let path = workspace.resolve_existing_for(request.workspace_path.as_deref(), &request.path)?;
    if !path.is_file() {
        return Err("语言服务器诊断目标必须是文件".to_string());
    }
    let metadata = path
        .metadata()
        .map_err(|error| format!("无法读取源文件信息：{error}"))?;
    if metadata.len() > MAX_DOCUMENT_BYTES {
        return Err("语言服务器诊断文件不能超过 2 MiB".to_string());
    }
    let text = crate::lsp_source::read(&root,&path)?;
    let relative = workspace_relative_path(&path, &root).unwrap_or_else(|| request.path.clone());
    let signature = format!("{}\0{}", query.command.trim(), query.args.join("\0"));
    let mut servers = state
        .servers
        .lock()
        .map_err(|_| "语言服务器管理器已锁定".to_string())?;
    let server = acquire_server(&mut servers, &query, &root, &resources, signature, &state.cancelled)?;
    let uri = file_url(&path, false)
        .map_err(|_| "无法把源文件转换为 file URI".to_string())?
        .to_string();
    let first_open = sync_document(server, &uri, &path, &text)?;
    if first_open {
        let _ = rpc(
            server,
            "textDocument/documentSymbol",
            json!({ "textDocument": { "uri": uri } }),
        );
    }
    let window = Duration::from_millis(
        request
            .wait_ms
            .unwrap_or(DEFAULT_DIAGNOSTICS_WAIT_MS)
            .clamp(500, MAX_DIAGNOSTICS_WAIT_MS),
    );
    collect_diagnostics(server, &uri, &relative, window)
}

/// 在时间窗内等待目标文件的诊断发布；期间继续应答服务器的反向请求。
fn collect_diagnostics(
    server: &mut ManagedLanguageServer,
    uri: &str,
    relative: &str,
    window: Duration,
) -> Result<Vec<LanguageDiagnostic>, String> {
    let deadline = Instant::now() + window;
    loop {
        let Some(message) = receive_cancellable(&server.messages, &server.cancelled, deadline)? else { return Ok(Vec::new()); };
        if message.get("method").is_some() && message.get("id").is_some() {
            respond_to_server_request(server, &message, deadline)?;
            continue;
        }
        let method = message.get("method").and_then(Value::as_str);
        if method == Some("experimental/serverStatus") {
            if let Some(ready) = message.pointer("/params/quiescent").and_then(Value::as_bool) {
                server.quiescent = Some(ready);
            }
            continue;
        }
        if method != Some("textDocument/publishDiagnostics") {
            continue;
        }
        if message.pointer("/params/uri").and_then(Value::as_str) != Some(uri) {
            continue;
        }
        return Ok(parse_diagnostics(&message, relative, &server.name));
    }
}

fn parse_diagnostics(message: &Value, relative: &str, server_name: &str) -> Vec<LanguageDiagnostic> {
    let items = message
        .pointer("/params/diagnostics")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let mut diagnostics = Vec::new();
    for item in items.iter().take(MAX_DIAGNOSTICS) {
        let line = item
            .pointer("/range/start/line")
            .and_then(Value::as_u64)
            .unwrap_or(0) as usize
            + 1;
        let column = item
            .pointer("/range/start/character")
            .and_then(Value::as_u64)
            .unwrap_or(0) as usize
            + 1;
        let message = item
            .get("message")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        if message.is_empty() {
            continue;
        }
        let code = item
            .get("code")
            .and_then(|value| match value {
                Value::String(text) => Some(text.clone()),
                other if other.is_number() => Some(other.to_string()),
                _ => None,
            })
            .filter(|value| !value.is_empty());
        diagnostics.push(LanguageDiagnostic {
            file: relative.to_string(),
            line,
            column,
            severity: diagnostic_severity(item.get("severity").and_then(Value::as_u64)).to_string(),
            message: message.chars().take(1_000).collect(),
            code,
            server_name: server_name.to_string(),
        });
    }
    diagnostics
}

/// LSP severity 1..4 对应 Error/Warning/Information/Hint。缺失或越界按错误对待，
/// 避免把真实的编译错误降级成提示。
fn diagnostic_severity(value: Option<u64>) -> &'static str {
    match value.unwrap_or(1) {
        2 => "warning",
        3 | 4 => "info",
        _ => "error",
    }
}

pub(crate) fn execute_query(
    workspace: &WorkspaceState,
    state: &LspState,
    resources: &ResourceState,
    request: LanguageServerRequest,
    kind: QueryKind,
) -> Result<Vec<LanguageLocation>, String> {
    validate_request(&request)?;
    let root = workspace.root_for(request.workspace_path.as_deref())?;
    let path = workspace.resolve_existing_for(request.workspace_path.as_deref(), &request.path)?;
    if !path.is_file() {
        return Err("语言服务器查询目标必须是文件".to_string());
    }
    let metadata = path
        .metadata()
        .map_err(|error| format!("无法读取源文件信息：{error}"))?;
    if metadata.len() > MAX_DOCUMENT_BYTES {
        return Err("语言服务器查询文件不能超过 2 MiB".to_string());
    }
    let text = std::fs::read_to_string(&path)
        .map_err(|error| format!("源文件不是有效 UTF-8 文本：{error}"))?;
    validate_position(&text, request.line, request.column.unwrap_or(1))?;

    let signature = format!("{}\0{}", request.command.trim(), request.args.join("\0"));
    let mut servers = state
        .servers
        .lock()
        .map_err(|_| "语言服务器管理器已锁定".to_string())?;
    let server = acquire_server(&mut servers, &request, &root, resources, signature, &state.cancelled)?;
    let uri = file_url(&path, false)
        .map_err(|_| "无法把源文件转换为 file URI".to_string())?
        .to_string();
    let first_open = sync_document(server, &uri, &path, &text)?;
    if first_open {
        // 部分服务器会在 initialize 返回后继续异步建立项目索引。文档符号请求作为
        // 通用的首文档就绪屏障；不支持该能力的服务器会返回错误，此处安全忽略。
        let _ = rpc(
            server,
            "textDocument/documentSymbol",
            json!({ "textDocument": { "uri": uri } }),
        );
    }
    let position = json!({
        "line": request.line - 1,
        "character": request.column.unwrap_or(1) - 1,
    });
    let result = semantic_query(
        server,
        kind,
        &uri,
        &position,
        request.include_declaration.unwrap_or(true),
        first_open,
    )?;
    if request.require_complete == Some(true) {
        return complete_locations(result, &root, &server.name);
    }
    locations_from_result(
        result,
        &root,
        &server.name,
        request.max_results.unwrap_or(100).clamp(1, 500),
    )
}

fn complete_locations(result: Value, root: &std::path::Path, name: &str) -> Result<Vec<LanguageLocation>, String> {
    let expected = match &result { Value::Null => 0, Value::Array(items) => items.len(), Value::Object(_) => 1,
        _ => return Err("语言服务器位置响应格式无效".into()) };
    if expected > 500 { return Err("语义引用超过500项，禁止截断后重命名".into()); }
    let locations = locations_from_result(result, root, name, 500)?;
    if locations.len() != expected { return Err("语义引用包含越界或无效位置，禁止部分结果重命名".into()); }
    Ok(locations)
}

fn semantic_query(
    server: &mut ManagedLanguageServer,
    kind: QueryKind,
    uri: &str,
    position: &Value,
    include_declaration: bool,
    wait_for_index: bool,
) -> Result<Value, String> {
    let wait_for_index = wait_for_index || server.quiescent == Some(false);
    let attempts = if wait_for_index { 241 } else { 4 };
    let deadline = Instant::now() + SEMANTIC_TIMEOUT;
    let mut result = Value::Null;
    let mut transient_retries = 0;
    for attempt in 0..attempts {
        if Instant::now() >= deadline {
            return Err("语言服务器语义查询超过总等待时限，请稍后重试".to_string());
        }
        let response = match kind {
            QueryKind::Definition => rpc_until(
                server,
                "textDocument/definition",
                json!({ "textDocument": { "uri": uri }, "position": position }),
                deadline,
            ),
            QueryKind::References => rpc_until(
                server,
                "textDocument/references",
                json!({
                    "textDocument": { "uri": uri },
                    "position": position,
                    "context": { "includeDeclaration": include_declaration }
                }),
                deadline,
            ),
        };
        match response {
            Ok(value) => result = value,
            Err(error) if is_content_modified_error(&error) && transient_retries < 3 && attempt + 1 < attempts => {
                transient_retries += 1;
                std::thread::sleep(Duration::from_millis(250).min(deadline.saturating_duration_since(Instant::now())));
                continue;
            }
            Err(error) => return Err(error),
        }
        let has_result = match result.as_array() {
            Some(items) => !items.is_empty(),
            None => !result.is_null(),
        };
        if has_result || !wait_for_index || attempt + 1 == attempts {
            break;
        }
        // Only servers explicitly reporting ongoing indexing get the longer cold-start window.
        if attempt >= 20 && server.quiescent != Some(false) {
            break;
        }
        std::thread::sleep(Duration::from_millis(250).min(deadline.saturating_duration_since(Instant::now())));
    }
    validate_semantic_result(&result, server.quiescent)?;
    Ok(result)
}

fn is_content_modified_error(error: &str) -> bool {
    error.strip_prefix("语言服务器返回错误：")
        .and_then(|payload| serde_json::from_str::<Value>(payload).ok())
        .and_then(|value| value.get("code").and_then(Value::as_i64)) == Some(-32801)
}

fn validate_semantic_result(result: &Value, quiescent: Option<bool>) -> Result<(), String> {
    if quiescent == Some(false)
        && (result.is_null() || result.as_array().is_some_and(Vec::is_empty))
    {
        return Err("语言服务器仍在索引工作区，请稍后重试；当前不能判定为没有定义或引用".to_string());
    }
    Ok(())
}

#[cfg(test)]
fn start_server(
    request: &LanguageServerRequest,
    root: &Path,
    resources: &ResourceState,
    signature: String,
) -> Result<ManagedLanguageServer, String> {
    start_server_cancellable(request, root, resources, signature, Arc::new(AtomicBool::new(false)))
}

fn start_server_cancellable(request: &LanguageServerRequest, root: &Path, resources: &ResourceState,
    signature: String, cancelled: Arc<AtomicBool>) -> Result<ManagedLanguageServer, String> {
    if cancelled.load(Ordering::Acquire) { return Err("语言服务器操作已取消".into()); }
    crate::local_components::validate_automatic_server(&request.server_id, request.command.trim(), &request.args, root)?;
    let mut command = background_command(request.command.trim());
    command
        .args(&request.args)
        .current_dir(root)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped());
    command.stderr(Stdio::null());
    let mut child = command
        .spawn()
        .map_err(|error| format!("无法启动语言服务器 {}：{error}", request.name.trim()))?;
    if let Err(error) = resources.attach_child(&child) {
        let _ = child.kill();
        let _ = child.wait();
        return Err(error);
    }
    let stdin = child
        .stdin
        .take()
        .ok_or_else(|| "无法打开语言服务器 stdin".to_string())?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "无法打开语言服务器 stdout".to_string())?;
    let (sender, messages) = mpsc::channel();
    std::thread::spawn(move || {
        let mut reader = BufReader::new(stdout);
        loop {
            let message = read_message(&mut reader);
            let finished = message.is_err();
            if sender.send(message).is_err() || finished {
                break;
            }
        }
    });
    let mut server = ManagedLanguageServer {
        child,
        stdin,
        messages,
        next_id: 1,
        signature,
        root: root.to_path_buf(),
        name: request.name.trim().to_string(),
        document_versions: HashMap::new(),
        quiescent: None,
        cancelled,
    };
    let root_uri = file_url(root, true)
        .map_err(|_| "无法把工作区转换为 file URI".to_string())?
        .to_string();
    rpc(
        &mut server,
        "initialize",
        json!({
            "processId": std::process::id(),
            "initializationOptions": initialization_options(&request.command),
            "rootUri": root_uri,
            "workspaceFolders": [{ "uri": root_uri, "name": root.file_name().and_then(|v| v.to_str()).unwrap_or("workspace") }],
            "capabilities": {
                "experimental": { "serverStatusNotification": true },
                "workspace": { "configuration": true, "workspaceFolders": true },
                "textDocument": {
                    "synchronization": { "dynamicRegistration": false, "didSave": true, "willSave": false, "willSaveWaitUntil": false },
                    "documentSymbol": {},
                    "definition": { "linkSupport": true },
                    "references": {}
                }
            },
            "clientInfo": { "name": "CodeGhost", "version": env!("CARGO_PKG_VERSION") }
        }),
    )?;
    notify(&mut server, "initialized", json!({}))?;
    notify(
        &mut server,
        "workspace/didChangeConfiguration",
        json!({ "settings": {} }),
    )?;
    Ok(server)
}

fn initialization_options(command: &str) -> Value {
    if Path::new(command.trim()).file_stem().is_some_and(|name| name.eq_ignore_ascii_case("rust-analyzer")) {
        json!({ "cachePriming": { "enable": false } })
    } else { Value::Null }
}

fn sync_document(
    server: &mut ManagedLanguageServer,
    uri: &str,
    path: &Path,
    text: &str,
) -> Result<bool, String> {
    let language_id = language_id(path);
    match server.document_versions.get(uri).copied() {
        Some(previous_version) => {
            let version = previous_version.saturating_add(1);
            notify(
                server,
                "textDocument/didChange",
                json!({
                    "textDocument": { "uri": uri, "version": version },
                    "contentChanges": [{ "text": text }]
                }),
            )?;
            server.document_versions.insert(uri.to_string(), version);
            Ok(false)
        }
        None => {
            notify(
                server,
                "textDocument/didOpen",
                json!({
                    "textDocument": { "uri": uri, "languageId": language_id, "version": 1, "text": text }
                }),
            )?;
            server.document_versions.insert(uri.to_string(), 1);
            Ok(true)
        }
    }
}

fn language_id(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
        .as_str()
    {
        "rs" => "rust",
        "ts" => "typescript",
        "tsx" => "typescriptreact",
        "js" => "javascript",
        "jsx" => "javascriptreact",
        "py" => "python",
        "go" => "go",
        "c" => "c",
        "h" | "hpp" | "cc" | "cpp" | "cxx" => "cpp",
        "java" => "java",
        "kt" | "kts" => "kotlin",
        "cs" => "csharp",
        "vue" => "vue",
        "svelte" => "svelte",
        "json" => "json",
        "toml" => "toml",
        _ => "plaintext",
    }
}

fn validate_request(request: &LanguageServerRequest) -> Result<(), String> {
    let identifier_ok = !request.server_id.is_empty()
        && request.server_id.len() <= 128
        && request
            .server_id
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_'));
    if !identifier_ok {
        return Err("语言服务器 ID 无效".to_string());
    }
    if request.name.trim().is_empty() || request.name.len() > 120 {
        return Err("语言服务器名称无效".to_string());
    }
    let command = request.command.trim();
    if command.is_empty() || command.len() > 1_024 || command.contains(['\r', '\n']) {
        return Err("语言服务器启动程序不能为空、过长或包含换行".to_string());
    }
    if request.args.len() > 64
        || request
            .args
            .iter()
            .any(|value| value.len() > 2_048 || value.contains(['\r', '\n']))
    {
        return Err("语言服务器启动参数过多、过长或包含换行".to_string());
    }
    if request.line == 0 || request.column == Some(0) {
        return Err("行号和列号从 1 开始".to_string());
    }
    Ok(())
}

fn validate_position(text: &str, line: usize, column: usize) -> Result<(), String> {
    if line == 0 || column == 0 {
        return Err("行号和列号从 1 开始".to_string());
    }
    let selected = text
        .lines()
        .nth(line - 1)
        .ok_or_else(|| "行号超出源文件范围".to_string())?;
    if column - 1 > selected.encode_utf16().count() {
        return Err("列号超出该行范围（按 UTF-16 计数）".to_string());
    }
    Ok(())
}

fn rpc(server: &mut ManagedLanguageServer, method: &str, params: Value) -> Result<Value, String> {
    rpc_until(server, method, params, Instant::now() + RPC_TIMEOUT)
}

fn receive_cancellable(messages: &mpsc::Receiver<Result<Value, String>>, cancelled: &AtomicBool,
    deadline: Instant) -> Result<Option<Value>, String> {
    loop {
        if cancelled.load(Ordering::Acquire) { return Err("语言服务器操作已取消".into()); }
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() { return Ok(None); }
        match messages.recv_timeout(remaining.min(Duration::from_millis(50))) {
            Ok(value) => {
                if cancelled.load(Ordering::Acquire) { return Err("语言服务器操作已取消".into()); }
                return value.map(Some);
            }
            Err(mpsc::RecvTimeoutError::Timeout) => continue,
            Err(mpsc::RecvTimeoutError::Disconnected) => return Err("语言服务器已断开".into()),
        }
    }
}

fn request_deadline(now: Instant, overall: Instant) -> Instant {
    (now + RPC_TIMEOUT).min(overall)
}

fn rpc_until(server: &mut ManagedLanguageServer, method: &str, params: Value, overall: Instant) -> Result<Value, String> {
    if server.cancelled.load(Ordering::Acquire) { return Err("语言服务器操作已取消".into()); }
    let deadline = request_deadline(Instant::now(), overall);
    if Instant::now() >= deadline {
        return Err("语言服务器请求已超过等待时限".to_string());
    }
    if server
        .child
        .try_wait()
        .map_err(|error| error.to_string())?
        .is_some()
    {
        return Err(format!("语言服务器 {} 已退出", server.name));
    }
    let id = server.next_id;
    server.next_id += 1;
    write_server_message(
        server,
        &json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params }),
        deadline,
    )?;
    loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err(format!("语言服务器 {} 响应超时", server.name));
        }
        let message = receive_cancellable(&server.messages, &server.cancelled, deadline)?
            .ok_or_else(|| format!("语言服务器 {} 响应超时", server.name))?;
        if message.get("method").is_some() && message.get("id").is_some() {
            respond_to_server_request(server, &message, deadline)?;
            continue;
        }
        if message.get("id").and_then(Value::as_u64) != Some(id) {
            if message.get("method").and_then(Value::as_str) == Some("experimental/serverStatus") {
                if let Some(ready) = message.pointer("/params/quiescent").and_then(Value::as_bool) {
                    server.quiescent = Some(ready);
                }
            }
            continue;
        }
        if let Some(error) = message.get("error") {
            return Err(format!("语言服务器返回错误：{error}"));
        }
        return Ok(message.get("result").cloned().unwrap_or(Value::Null));
    }
}

fn respond_to_server_request(
    server: &mut ManagedLanguageServer,
    request: &Value,
    deadline: Instant,
) -> Result<(), String> {
    let id = request.get("id").cloned().unwrap_or(Value::Null);
    let method = request.get("method").and_then(Value::as_str).unwrap_or("");
    let result = match method {
        "workspace/configuration" => {
            let count = request
                .pointer("/params/items")
                .and_then(Value::as_array)
                .map(Vec::len)
                .unwrap_or(0);
            Value::Array(vec![Value::Null; count])
        }
        "workspace/workspaceFolders" => {
            let uri = file_url(&server.root, true)
                .map_err(|_| "无法把工作区转换为 file URI".to_string())?
                .to_string();
            json!([{ "uri": uri, "name": server.root.file_name().and_then(|value| value.to_str()).unwrap_or("workspace") }])
        }
        _ => Value::Null,
    };
    write_server_message(
        server,
        &json!({ "jsonrpc": "2.0", "id": id, "result": result }),
        deadline,
    )
}

fn notify(server: &mut ManagedLanguageServer, method: &str, params: Value) -> Result<(), String> {
    write_server_message(
        server,
        &json!({ "jsonrpc": "2.0", "method": method, "params": params }),
        Instant::now() + RPC_TIMEOUT,
    )
}

fn write_server_message(server: &mut ManagedLanguageServer, message: &Value, deadline: Instant) -> Result<(), String> {
    let mut frame = Vec::new();
    write_message(&mut frame, message)?;
    let result = crate::mcp_write::write_bounded(&mut server.stdin, &frame,
        deadline.saturating_duration_since(Instant::now()), server.cancelled.clone(), "语言服务器");
    if result.is_err() {
        // 部分帧可能已发送，禁止复用损坏的协议流。
        let _ = server.child.kill();
        let _ = server.child.wait();
    }
    result
}

fn write_message(writer: &mut impl Write, message: &Value) -> Result<(), String> {
    let body =
        serde_json::to_vec(message).map_err(|error| format!("无法编码语言服务器请求：{error}"))?;
    if body.len() > MAX_MESSAGE_BYTES {
        return Err("语言服务器请求过大".to_string());
    }
    write!(writer, "Content-Length: {}\r\n\r\n", body.len())
        .and_then(|_| writer.write_all(&body))
        .and_then(|_| writer.flush())
        .map_err(|error| format!("写入语言服务器请求失败：{error}"))
}

fn read_message(reader: &mut impl BufRead) -> Result<Value, String> {
    let mut content_length = None;
    loop {
        let mut line = String::new();
        if reader
            .read_line(&mut line)
            .map_err(|error| format!("读取语言服务器响应头失败：{error}"))?
            == 0
        {
            return Err("语言服务器在响应前退出".to_string());
        }
        let trimmed = line.trim_end_matches(['\r', '\n']);
        if trimmed.is_empty() {
            break;
        }
        if let Some(value) = trimmed
            .strip_prefix("Content-Length:")
            .or_else(|| trimmed.strip_prefix("content-length:"))
        {
            content_length = Some(
                value
                    .trim()
                    .parse::<usize>()
                    .map_err(|_| "语言服务器 Content-Length 无效".to_string())?,
            );
        }
    }
    let length = content_length.ok_or_else(|| "语言服务器响应缺少 Content-Length".to_string())?;
    if length == 0 || length > MAX_MESSAGE_BYTES {
        return Err("语言服务器响应大小无效".to_string());
    }
    let mut body = vec![0_u8; length];
    reader
        .read_exact(&mut body)
        .map_err(|error| format!("读取语言服务器响应失败：{error}"))?;
    serde_json::from_slice(&body).map_err(|error| format!("语言服务器返回了无效 JSON：{error}"))
}

fn locations_from_result(
    value: Value,
    root: &Path,
    server_name: &str,
    max_results: usize,
) -> Result<Vec<LanguageLocation>, String> {
    let canonical_root = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
    let values = match value {
        Value::Null => return Ok(Vec::new()),
        Value::Array(values) => values,
        value @ Value::Object(_) => vec![value],
        _ => return Err("语言服务器位置响应格式无效".to_string()),
    };
    let mut result = Vec::new();
    for value in values.into_iter().take(max_results) {
        let uri = value
            .get("uri")
            .or_else(|| value.get("targetUri"))
            .and_then(Value::as_str);
        let range = value
            .get("range")
            .or_else(|| value.get("targetSelectionRange"))
            .or_else(|| value.get("targetRange"));
        let Some((uri, range)) = uri.zip(range) else {
            continue;
        };
        let Some(start) = range.get("start") else {
            continue;
        };
        let Some(line) = start
            .get("line")
            .and_then(Value::as_u64)
            .map(|value| value as usize + 1)
        else {
            continue;
        };
        let column = start
            .get("character")
            .and_then(Value::as_u64)
            .map(|value| value as usize + 1)
            .unwrap_or(1);
        let Ok(url) = Url::parse(uri) else { continue };
        let Ok(path) = url.to_file_path() else {
            continue;
        };
        let Ok(canonical) = path.canonicalize() else {
            continue;
        };
        if !canonical.is_file() {
            continue;
        }
        let Some(relative_path) = workspace_relative_path(&canonical, &canonical_root) else {
            continue;
        };
        result.push(LanguageLocation {
            relative_path,
            line,
            column,
            preview: preview_line(&canonical, line),
            server_name: server_name.to_string(),
            semantic: true,
        });
    }
    Ok(result)
}

fn preview_line(path: &Path, line: usize) -> String {
    File::open(path)
        .ok()
        .and_then(|file| BufReader::new(file).lines().nth(line.saturating_sub(1)))
        .and_then(Result::ok)
        .map(|value| value.trim().chars().take(240).collect())
        .unwrap_or_default()
}

fn workspace_relative_path(path: &Path, root: &Path) -> Option<String> {
    if let Ok(relative) = path.strip_prefix(root) {
        return Some(relative.to_string_lossy().replace('\\', "/"));
    }
    #[cfg(windows)]
    {
        let target = path.to_string_lossy().replace('/', "\\");
        let base = root.to_string_lossy().replace('/', "\\");
        let target_lower = target.to_lowercase();
        let base_lower = base.trim_end_matches('\\').to_lowercase();
        let prefix = format!("{base_lower}\\");
        if target_lower.starts_with(&prefix) {
            let relative = path
                .components()
                .skip(root.components().count())
                .collect::<PathBuf>();
            return Some(relative.to_string_lossy().replace('\\', "/"));
        }
    }
    None
}

fn file_url(path: &Path, directory: bool) -> Result<Url, ()> {
    #[cfg(windows)]
    let normalized = {
        let value = path.to_string_lossy();
        let path = if let Some(rest) = value.strip_prefix(r"\\?\UNC\") {
            PathBuf::from(format!(r"\\{rest}"))
        } else if let Some(rest) = value.strip_prefix(r"\\?\") {
            PathBuf::from(rest)
        } else {
            path.to_path_buf()
        };
        let mut value = path.to_string_lossy().to_string();
        if value.as_bytes().get(1) == Some(&b':') {
            value.replace_range(0..1, &value[0..1].to_ascii_lowercase());
        }
        PathBuf::from(value)
    };
    #[cfg(not(windows))]
    let normalized = path.to_path_buf();
    let url = if directory {
        Url::from_directory_path(normalized)
    } else {
        Url::from_file_path(normalized)
    }?;
    #[cfg(windows)]
    {
        let mut value = url.to_string();
        if value.starts_with("file:///") && value.as_bytes().get(9) == Some(&b':') {
            value.replace_range(8..9, &value[8..9].to_ascii_lowercase());
            return Url::parse(&value).map_err(|_| ());
        }
    }
    Ok(url)
}

#[cfg(test)]
mod tests {
    use super::{
        locations_from_result, read_message, rpc, semantic_query, start_server, sync_document,
        validate_position, write_message, LanguageServerRequest, QueryKind,
    };
    use crate::process_command::background_command;
    use crate::system_resources::ResourceState;
    use serde_json::json;
    use std::io::{BufReader, Cursor};
    use tempfile::tempdir;

    #[test]
    #[ignore = "仅由管道阻塞测试作为独立子进程启动"]
    fn stalled_stdin_probe() {
        if std::env::var_os("CODEGHOST_LSP_STALLED_PROBE").is_some() {
            std::thread::sleep(std::time::Duration::from_secs(15));
        }
    }

    #[cfg(windows)]
    #[test]
    fn blocked_lsp_write_is_cancelled_and_process_is_reaped() {
        use std::sync::{Arc, atomic::{AtomicBool, Ordering}};
        use std::time::{Duration, Instant};
        let mut child = background_command(std::env::current_exe().unwrap())
            .args(["--exact", "lsp::tests::stalled_stdin_probe", "--ignored"])
            .env("CODEGHOST_LSP_STALLED_PROBE", "1")
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null()).spawn().unwrap();
        let stdin = child.stdin.take().unwrap();
        let (_sender, messages) = std::sync::mpsc::channel();
        let cancelled = Arc::new(AtomicBool::new(false));
        let mut server = super::ManagedLanguageServer {
            child, stdin, messages, next_id: 1, signature: String::new(),
            root: std::path::PathBuf::new(), name: "阻塞测试".into(),
            document_versions: Default::default(), quiescent: None,
            cancelled: cancelled.clone(),
        };
        let signal = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(150));
            cancelled.store(true, Ordering::Release);
        });
        let start = Instant::now();
        let result = super::write_server_message(&mut server,
            &json!({"text": "x".repeat(2 * 1024 * 1024)}), start + Duration::from_secs(10));
        signal.join().unwrap();
        assert!(result.unwrap_err().contains("取消"));
        assert!(start.elapsed() < Duration::from_secs(3));
        assert!(server.child.try_wait().unwrap().is_some());
    }

    #[test]
    fn state_cancellation_does_not_wait_for_server_lock() {
        let state = super::LspState::default();
        let _guard = state.servers.lock().unwrap();
        state.cancel();
        assert!(state.cancelled.load(std::sync::atomic::Ordering::Acquire));
    }

    #[test]
    fn pending_receive_observes_cancellation_before_total_timeout() {
        let (_sender, receiver) = std::sync::mpsc::channel();
        let cancelled = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let signal = cancelled.clone();
        let worker = std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(30));
            signal.store(true, std::sync::atomic::Ordering::Release);
        });
        let start = std::time::Instant::now();
        let result = super::receive_cancellable(&receiver, &cancelled,
            start + std::time::Duration::from_secs(20));
        worker.join().unwrap();
        assert!(result.unwrap_err().contains("取消"));
        assert!(start.elapsed() < std::time::Duration::from_secs(2));
    }

    #[test]
    fn cancelled_receive_never_accepts_a_queued_success() {
        let (sender, receiver) = std::sync::mpsc::channel();
        sender.send(Ok(json!({"result": []}))).unwrap();
        let cancelled = std::sync::atomic::AtomicBool::new(true);
        assert!(super::receive_cancellable(&receiver, &cancelled,
            std::time::Instant::now() + std::time::Duration::from_secs(1))
            .unwrap_err().contains("取消"));
    }

    #[test]
    fn receive_distinguishes_deadline_from_disconnection() {
        let (sender, receiver) = std::sync::mpsc::channel();
        let cancelled = std::sync::atomic::AtomicBool::new(false);
        assert!(super::receive_cancellable(&receiver, &cancelled,
            std::time::Instant::now()).unwrap().is_none());
        drop(sender);
        assert!(super::receive_cancellable(&receiver, &cancelled,
            std::time::Instant::now() + std::time::Duration::from_secs(1))
            .unwrap_err().contains("断开"));
    }

    #[test]
    fn only_structured_content_modified_can_retry_semantic_reads() {
        assert!(super::is_content_modified_error("语言服务器返回错误：{\"code\":-32801,\"message\":\"content modified\"}"));
        for error in ["content modified -32801", "语言服务器返回错误：not json", "语言服务器返回错误：null",
            "语言服务器返回错误：{\"code\":-32800,\"message\":\"content modified\"}",
            "语言服务器返回错误：{\"code\":-32802}", "语言服务器返回错误：{\"code\":\"-32801\"}"] {
            assert!(!super::is_content_modified_error(error));
        }
    }

    #[test]
    fn strict_rename_locations_never_truncate_or_drop_invalid_entries() {
        let directory = tempdir().unwrap();
        let root = directory.path().canonicalize().unwrap();
        let path = root.join("a.ts");
        std::fs::write(&path, "const value = 1;").unwrap();
        let location = json!({"uri": super::file_url(&path, false).unwrap().as_str(),
            "range": {"start":{"line":0,"character":6},"end":{"line":0,"character":11}}});
        assert_eq!(super::complete_locations(json!([location.clone()]), &root, "test").unwrap().len(), 1);
        assert!(super::complete_locations(json!(null), &root, "test").unwrap().is_empty());
        assert!(super::complete_locations(json!(12), &root, "test").is_err());
        assert!(super::complete_locations(json!([location.clone(), {"uri":"https://invalid"}]), &root, "test").is_err());
        assert!(super::complete_locations(json!(vec![location; 501]), &root, "test").is_err());
    }

    #[test]
    fn content_length_transport_round_trips_unicode_json() {
        let value = json!({ "jsonrpc": "2.0", "id": 7, "result": "中文位置" });
        let mut bytes = Vec::new();
        write_message(&mut bytes, &value).unwrap();
        let decoded = read_message(&mut BufReader::new(Cursor::new(bytes))).unwrap();
        assert_eq!(decoded, value);
    }

    #[test]
    fn position_uses_one_based_lines_and_utf16_columns() {
        assert!(validate_position("let 图标 = \"👻\";\n", 1, 14).is_ok());
        assert!(validate_position("one\n", 0, 1).is_err());
        assert!(validate_position("one\n", 1, 10).is_err());
    }

    #[test]
    fn indexing_is_not_reported_as_missing_definitions() {
        for empty in [json!(null), json!([])] {
            assert!(super::validate_semantic_result(&empty, Some(false)).is_err());
            assert!(super::validate_semantic_result(&empty, Some(true)).is_ok());
            assert!(super::validate_semantic_result(&empty, None).is_ok());
        }
        // A usable response may precede the next server-status notification.
        assert!(super::validate_semantic_result(&json!([{ "uri": "file:///example.rs" }]), Some(false)).is_ok());
    }

    #[test]
    fn retries_share_an_absolute_response_deadline() {
        use std::time::{Duration, Instant};
        let start = Instant::now();
        let overall = start + Duration::from_secs(60);
        assert_eq!(super::request_deadline(start, overall), start + Duration::from_secs(20));
        assert_eq!(super::request_deadline(start + Duration::from_secs(55), overall), overall);
        assert_eq!(super::request_deadline(start + Duration::from_secs(61), overall), overall);
    }

    #[test]
    fn locations_are_limited_to_the_workspace() {
        let dir = tempdir().unwrap();
        let source = dir.path().join("src.rs");
        std::fs::write(&source, "fn target() {}\n").unwrap();
        let uri = super::file_url(&source, false).unwrap().to_string();
        let values = json!([{ "uri": uri, "range": { "start": { "line": 0, "character": 3 }, "end": { "line": 0, "character": 9 } } }]);
        let result = locations_from_result(values, dir.path(), "测试服务器", 10).unwrap();
        assert_eq!(result.len(), 1);
        assert_eq!(result[0].relative_path, "src.rs");
        assert!(result[0].semantic);
    }

    #[test]
    fn rust_analyzer_uses_on_demand_queries_without_eager_cache_priming() {
        assert_eq!(super::initialization_options("rust-analyzer"), json!({"cachePriming":{"enable":false}}));
        assert_eq!(super::initialization_options("C:/tools/rust-analyzer.exe"), json!({"cachePriming":{"enable":false}}));
        assert_eq!(super::initialization_options("typescript-language-server"), serde_json::Value::Null);
    }

    #[test]
    fn real_rust_analyzer_resolves_a_definition_when_available() {
        if !background_command("rust-analyzer")
            .arg("--version")
            .status()
            .map(|status| status.success())
            .unwrap_or(false)
        {
            eprintln!("rust-analyzer 不可用，跳过真实 LSP 烟测");
            return;
        }
        let dir = tempdir().unwrap();
        std::fs::create_dir(dir.path().join("src")).unwrap();
        std::fs::write(
            dir.path().join("Cargo.toml"),
            "[package]\nname = \"lsp-smoke\"\nversion = \"0.1.0\"\nedition = \"2021\"\n",
        )
        .unwrap();
        let source = dir.path().join("src/lib.rs");
        let text = "mod helper;\npub fn use_it() -> u32 { helper::target() }\n";
        std::fs::write(dir.path().join("src/helper.rs"), "pub fn target() -> u32 { 1 }\n").unwrap();
        std::fs::write(&source, text).unwrap();
        let root = dir.path().canonicalize().unwrap();
        let request = LanguageServerRequest {
            server_id: "rust-smoke".to_string(),
            name: "Rust Analyzer".to_string(),
            command: "rust-analyzer".to_string(),
            args: Vec::new(),
            path: source.to_string_lossy().to_string(),
            line: 2,
            column: Some(text.lines().nth(1).unwrap().find("target").unwrap() + 2),
            workspace_path: Some(root.to_string_lossy().to_string()),
            include_declaration: Some(true),
            max_results: Some(10),
            require_complete: None,
        };
        let resources = ResourceState::default();
        let mut server = start_server(&request, &root, &resources, "rust-analyzer".to_string())
            .expect("真实 rust-analyzer 应完成 initialize");
        let uri = super::file_url(&source, false).unwrap().to_string();
        assert!(sync_document(&mut server, &uri, &source, text).unwrap());
        let symbols = rpc(
            &mut server,
            "textDocument/documentSymbol",
            json!({ "textDocument": { "uri": uri } }),
        )
        .unwrap();
        assert!(symbols
            .as_array()
            .map(|items| !items.is_empty())
            .unwrap_or(false));
        let result = semantic_query(
            &mut server,
            QueryKind::Definition,
            &uri,
            &json!({ "line": 1, "character": request.column.unwrap() - 1 }),
            true,
            true,
        )
        .expect("真实 rust-analyzer 应返回定义结果");
        let raw_result = result.clone();
        let locations = locations_from_result(result, &root, "Rust Analyzer", 10).unwrap();
        assert!(
            locations
                .iter()
                .any(|item| item.relative_path == "src/helper.rs" && item.line == 1),
            "真实响应：{raw_result}；语义位置：{locations:?}"
        );
    }
}
