use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::BufReader;
use std::process::Stdio;
use std::sync::{Mutex, Arc, atomic::{AtomicBool, Ordering}};
use tauri::State;

use crate::process_command::background_command;
use crate::system_resources::ResourceState;
use crate::workspace::WorkspaceState;

const PROTOCOL_VERSION: &str = "2025-06-18";

/// Server 在 initialize 响应里声明的能力。
///
/// 只解析我们真正会用到的三项：tools / resources / prompts。
/// 未声明的能力一律视为不支持——客户端不能靠"试调用看会不会报错"来推断，
/// 那会对不支持的 Server 产生无意义的往返，并把协议错误混进工具结果。
#[derive(Debug, Clone, Default, Serialize)]
pub struct McpCapabilities {
    pub tools: bool,
    pub resources: bool,
    pub prompts: bool,
}

impl McpCapabilities {
    fn from_value(value: Option<&Value>) -> Self {
        let Some(value) = value else { return Self::default() };
        let enabled = |key: &str| {
            value
                .get(key)
                // 规范要求是对象；有些实现会写成 true，也按支持处理，
                // 但 null / false / 缺失一律视为不支持。
                .map(|item| !item.is_null() && item.as_bool() != Some(false))
                .unwrap_or(false)
        };
        Self {
            tools: enabled("tools"),
            resources: enabled("resources"),
            prompts: enabled("prompts"),
        }
    }
}

/// MCP 资源模板或具体资源。
#[derive(Debug, Clone, Serialize)]
pub struct McpResource {
    pub server_id: String,
    pub server_name: String,
    pub uri: String,
    pub name: String,
    pub description: String,
    pub mime_type: Option<String>,
}

/// MCP 提示词模板。
#[derive(Debug, Clone, Serialize)]
pub struct McpPrompt {
    pub server_id: String,
    pub server_name: String,
    pub name: String,
    pub description: String,
    /// 参数名清单；具体是否必填由 get 时的服务端校验决定。
    pub arguments: Vec<String>,
}

/// 读取资源的返回内容：文本与二进制走不同字段，避免把 base64 当文本塞进上下文。
#[derive(Debug, Clone, Serialize)]
pub struct McpResourceContent {
    pub uri: String,
    pub mime_type: Option<String>,
    pub text: Option<String>,
    /// 二进制内容以 base64 传输；体积过大时调用方应拒绝而不是静默截断。
    pub blob_base64: Option<String>,
}

/// 展开后的提示词消息，可直接作为对话消息使用。
#[derive(Debug, Clone, Serialize)]
pub struct McpPromptMessage {
    pub role: String,
    pub text: String,
}

#[derive(Default)]
pub struct McpState {
    servers: Mutex<HashMap<String, ManagedMcpServer>>,
    tickets: Mutex<HashMap<[u8; 32], CallTicket>>,
    cancel: Arc<AtomicBool>,
}

impl McpState {
    /// 每次 CLI 运行使用独立状态与取消信号，不影响桌面连接。
    #[cfg(feature = "native-cli-runtime")]
    pub(crate) fn with_cancel(cancel: Arc<AtomicBool>) -> Self {
        Self { cancel, ..Self::default() }
    }
}

struct ManagedMcpServer {
    #[cfg(windows)]
    job: Option<crate::command_job::CommandJob>,
    child: std::process::Child,
    stdin: std::process::ChildStdin,
    stdout: BufReader<crate::mcp_pipe::ResponsePipe>,
    next_id: u64,
    name: String,
    capabilities: McpCapabilities,
}

impl Drop for ManagedMcpServer {
    fn drop(&mut self) {
        self.stop();
    }
}

impl ManagedMcpServer {
    fn stop(&mut self) {
        #[cfg(windows)]
        drop(self.job.take()); // 独立 Job 关闭时终止整棵树，不影响其它服务。
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[derive(Debug, Deserialize)]
pub struct McpConnectRequest {
    pub server_id: String,
    pub name: String,
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub env: HashMap<String, String>,
    pub cwd: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct McpTool {
    pub server_id: String,
    pub server_name: String,
    pub name: String,
    pub description: String,
    pub input_schema: Value,
}

#[derive(Debug, Serialize)]
pub struct McpServerSnapshot {
    pub server_id: String,
    pub name: String,
    pub pid: u32,
    pub connected: bool,
    pub tools: Vec<McpTool>,
    pub capabilities: McpCapabilities,
}

#[tauri::command]
pub fn mcp_connect(
    workspace: State<'_, WorkspaceState>,
    state: State<'_, McpState>,
    resources: State<'_, ResourceState>,
    request: McpConnectRequest,
) -> Result<McpServerSnapshot, String> {
    mcp_connect_in_state(&workspace, &state, &resources, request)
}

/// 桌面与原生 CLI 共用连接生命周期；调用方必须先完成启动授权。
pub(crate) fn mcp_connect_in_state(
    workspace: &WorkspaceState,
    state: &McpState,
    resources: &ResourceState,
    request: McpConnectRequest,
) -> Result<McpServerSnapshot, String> {
    validate_identifier(&request.server_id)?;
    if state.cancel.load(Ordering::Acquire) { return Err("MCP 调用已取消".into()); }
    let command = request.command.trim();
    if command.is_empty() || command.contains(['\r', '\n']) {
        return Err("MCP 启动程序不能为空或包含换行".to_string());
    }
    let cwd = match request.cwd {
        Some(value) if !value.trim().is_empty() => workspace.resolve_existing(&value)?,
        _ => workspace.root()?,
    };
    if !cwd.is_dir() {
        return Err("MCP 工作目录必须位于当前工作区内".to_string());
    }

    let mut command_builder = background_command(command);
    command_builder
        .args(&request.args)
        .envs(request.env)
        .current_dir(cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    let (mut child, job) = crate::command_job::CommandJob::spawn(&mut command_builder, |child| resources.attach_child(child))?;
    #[cfg(not(windows))]
    let mut child = command_builder
        .spawn()
        .map_err(|error| format!("无法启动 MCP Server：{error}"))?;
    #[cfg(not(windows))]
    if let Err(error) = resources.attach_child(&child) {
        let _ = child.kill();
        let _ = child.wait();
        return Err(error);
    }
    let stdin = child
        .stdin
        .take()
        .ok_or_else(|| "无法打开 MCP stdin".to_string())?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "无法打开 MCP stdout".to_string())?;
    let mut server = ManagedMcpServer {
        #[cfg(windows)]
        job: Some(job),
        child,
        stdin,
        stdout: BufReader::new(crate::mcp_pipe::ResponsePipe::new(stdout)),
        next_id: 1,
        name: request.name.trim().to_string(),
        capabilities: McpCapabilities::default(),
    };
    server.stdout.get_mut().set_cancel(state.cancel.clone());

    // 声明客户端能力。roots 表示"我能在被询问时告诉 Server 工作区边界"；
    // sampling 涉及把用户的模型额度借给 Server 生成内容，默认不开放。
    let init = rpc(
        &mut server,
        "initialize",
        json!({
            "protocolVersion": PROTOCOL_VERSION,
            "capabilities": {
                "roots": { "listChanged": true },
            },
            "clientInfo": { "name": "CodeGhost", "version": env!("CARGO_PKG_VERSION") }
        }),
    );
    let init = match init {
        Ok(value) => value,
        Err(error) => return Err(format!("MCP 初始化失败：{error}")),
    };
    // 记录 Server 声明的能力，后续 resources/prompts 调用以此为准，不做试错推断。
    server.capabilities = McpCapabilities::from_value(init.get("capabilities"));
    notify(&mut server, "notifications/initialized", json!({}))?;
    // tools/list 无条件尝试：历史上有 Server 不声明 tools 却仍提供工具，
    // 且这是本客户端的核心用途；失败时按"无工具"处理而不是判定连接失败。
    let tools = match list_tools_for(&request.server_id, &mut server) {
        Ok(value) => value,
        Err(error) => {
            if server.capabilities.tools {
                return Err(error);
            }
            Vec::new()
        }
    };
    let snapshot = McpServerSnapshot {
        server_id: request.server_id.clone(),
        name: server.name.clone(),
        pid: server.child.id(),
        connected: true,
        tools,
        capabilities: server.capabilities.clone(),
    };
    let mut servers = state.servers.lock().map_err(|_| "MCP 连接管理器已锁定")?;
    invalidate_calls(state, &request.server_id)?;
    servers.insert(request.server_id, server);
    Ok(snapshot)
}

#[tauri::command]
pub fn mcp_list_tools(state: State<'_, McpState>) -> Result<Vec<McpTool>, String> {
    mcp_list_tools_in_state(&state)
}

pub(crate) fn mcp_list_tools_in_state(state: &McpState) -> Result<Vec<McpTool>, String> {
    let mut servers = state
        .servers
        .lock()
        .map_err(|_| "MCP 连接管理器已锁定".to_string())?;
    let mut result = Vec::new();
    for (server_id, server) in servers.iter_mut() {
        if server
            .child
            .try_wait()
            .map_err(|error| error.to_string())?
            .is_some()
        {
            continue;
        }
        result.extend(list_tools_for(server_id, server)?);
    }
    Ok(result)
}

#[tauri::command]
pub fn mcp_list_servers(state: State<'_, McpState>) -> Result<Vec<McpServerSnapshot>, String> {
    mcp_list_servers_in_state(&state)
}

pub(crate) fn mcp_list_servers_in_state(state: &McpState) -> Result<Vec<McpServerSnapshot>, String> {
    let mut servers = state
        .servers
        .lock()
        .map_err(|_| "MCP 连接管理器已锁定".to_string())?;
    let stopped = servers
        .iter_mut()
        .filter_map(|(server_id, server)| match server.child.try_wait() {
            Ok(Some(_)) => Some(server_id.clone()),
            _ => None,
        })
        .collect::<Vec<_>>();
    for server_id in stopped {
        servers.remove(&server_id);
    }
    let mut snapshots = Vec::new();
    for (server_id, server) in servers.iter_mut() {
        snapshots.push(McpServerSnapshot {
            server_id: server_id.clone(),
            name: server.name.clone(),
            pid: server.child.id(),
            connected: true,
            tools: list_tools_for(server_id, server)?,
            capabilities: server.capabilities.clone(),
        });
    }
    Ok(snapshots)
}

/// 列举所有已连接且声明 resources 能力的 Server 提供的资源。
#[tauri::command]
pub fn mcp_list_resources(state: State<'_, McpState>) -> Result<Vec<McpResource>, String> {
    mcp_list_resources_in_state(&state)
}

pub(crate) fn mcp_list_resources_in_state(state: &McpState) -> Result<Vec<McpResource>, String> {
    let mut servers = state
        .servers
        .lock()
        .map_err(|_| "MCP 连接管理器已锁定".to_string())?;
    let mut result = Vec::new();
    for (server_id, server) in servers.iter_mut() {
        if server
            .child
            .try_wait()
            .map_err(|error| error.to_string())?
            .is_some()
        {
            continue;
        }
        if !server.capabilities.resources {
            continue;
        }
        result.extend(list_resources_for(server_id, server)?);
    }
    Ok(result)
}

/// 读取指定资源的完整内容。
#[tauri::command]
pub fn mcp_read_resource(
    state: State<'_, McpState>,
    server_id: String,
    uri: String,
) -> Result<McpResourceContent, String> {
    mcp_read_resource_in_state(&state, server_id, uri)
}

pub(crate) fn mcp_read_resource_in_state(
    state: &McpState,
    server_id: String,
    uri: String,
) -> Result<McpResourceContent, String> {
    validate_identifier(&server_id)?;
    if uri.trim().is_empty() {
        return Err("MCP 资源 URI 不能为空".to_string());
    }
    let mut servers = state
        .servers
        .lock()
        .map_err(|_| "MCP 连接管理器已锁定".to_string())?;
    let server = servers
        .get_mut(&server_id)
        .ok_or_else(|| "MCP Server 尚未连接，请先在设置中连接".to_string())?;
    if !server.capabilities.resources {
        return Err("该 MCP Server 未声明 resources 能力".to_string());
    }
    let result = rpc(server, "resources/read", json!({ "uri": uri }))?;
    parse_resource_content(&uri, &result)
}

/// 列举所有已连接且声明 prompts 能力的 Server 提供的提示词模板。
#[tauri::command]
pub fn mcp_list_prompts(state: State<'_, McpState>) -> Result<Vec<McpPrompt>, String> {
    mcp_list_prompts_in_state(&state)
}

pub(crate) fn mcp_list_prompts_in_state(state: &McpState) -> Result<Vec<McpPrompt>, String> {
    let mut servers = state
        .servers
        .lock()
        .map_err(|_| "MCP 连接管理器已锁定".to_string())?;
    let mut result = Vec::new();
    for (server_id, server) in servers.iter_mut() {
        if server
            .child
            .try_wait()
            .map_err(|error| error.to_string())?
            .is_some()
        {
            continue;
        }
        if !server.capabilities.prompts {
            continue;
        }
        result.extend(list_prompts_for(server_id, server)?);
    }
    Ok(result)
}

/// 按参数展开一个提示词模板，返回可直接使用的消息列表。
#[tauri::command]
pub fn mcp_get_prompt(
    state: State<'_, McpState>,
    server_id: String,
    prompt_name: String,
    arguments: Option<HashMap<String, String>>,
) -> Result<Vec<McpPromptMessage>, String> {
    mcp_get_prompt_in_state(&state, server_id, prompt_name, arguments)
}

pub(crate) fn mcp_get_prompt_in_state(
    state: &McpState,
    server_id: String,
    prompt_name: String,
    arguments: Option<HashMap<String, String>>,
) -> Result<Vec<McpPromptMessage>, String> {
    validate_identifier(&server_id)?;
    if prompt_name.trim().is_empty() {
        return Err("MCP 提示词名不能为空".to_string());
    }
    let mut servers = state
        .servers
        .lock()
        .map_err(|_| "MCP 连接管理器已锁定".to_string())?;
    let server = servers
        .get_mut(&server_id)
        .ok_or_else(|| "MCP Server 尚未连接，请先在设置中连接".to_string())?;
    if !server.capabilities.prompts {
        return Err("该 MCP Server 未声明 prompts 能力".to_string());
    }
    let params = match arguments {
        Some(map) => json!({ "name": prompt_name, "arguments": map }),
        None => json!({ "name": prompt_name }),
    };
    let result = rpc(server, "prompts/get", params)?;
    parse_prompt_messages(&result)
}

/// 解析 resources/list 的返回。
fn list_resources_for(
    server_id: &str,
    server: &mut ManagedMcpServer,
) -> Result<Vec<McpResource>, String> {
    let result = rpc(server, "resources/list", json!({}))?;
    let raw = result
        .get("resources")
        .and_then(Value::as_array)
        .ok_or_else(|| "MCP resources/list 返回格式无效".to_string())?;
    Ok(raw
        .iter()
        .filter_map(|value| {
            let uri = value.get("uri")?.as_str()?.trim();
            if uri.is_empty() {
                return None;
            }
            Some(McpResource {
                server_id: server_id.to_string(),
                server_name: server.name.clone(),
                uri: uri.to_string(),
                name: value
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or(uri)
                    .to_string(),
                description: value
                    .get("description")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                mime_type: value
                    .get("mimeType")
                    .and_then(Value::as_str)
                    .map(|value| value.to_string()),
            })
        })
        .collect())
}

/// 解析 resources/read 的返回。
///
/// 文本与二进制分开处理：二进制内容以 base64 原样交给前端，
/// 前端再决定是否放进上下文——绝不在这一层把二进制当字符串截断。
fn parse_resource_content(uri: &str, result: &Value) -> Result<McpResourceContent, String> {
    let contents = result
        .get("contents")
        .and_then(Value::as_array)
        .ok_or_else(|| "MCP resources/read 返回格式无效".to_string())?;
    let first = contents
        .first()
        .ok_or_else(|| "MCP resources/read 未返回任何内容".to_string())?;
    Ok(McpResourceContent {
        uri: first
            .get("uri")
            .and_then(Value::as_str)
            .unwrap_or(uri)
            .to_string(),
        mime_type: first
            .get("mimeType")
            .and_then(Value::as_str)
            .map(|value| value.to_string()),
        text: first
            .get("text")
            .and_then(Value::as_str)
            .map(|value| value.to_string()),
        blob_base64: first
            .get("blob")
            .and_then(Value::as_str)
            .map(|value| value.to_string()),
    })
}

/// 解析 prompts/list 的返回。
fn list_prompts_for(
    server_id: &str,
    server: &mut ManagedMcpServer,
) -> Result<Vec<McpPrompt>, String> {
    let result = rpc(server, "prompts/list", json!({}))?;
    let raw = result
        .get("prompts")
        .and_then(Value::as_array)
        .ok_or_else(|| "MCP prompts/list 返回格式无效".to_string())?;
    Ok(raw
        .iter()
        .filter_map(|value| {
            let name = value.get("name")?.as_str()?.trim();
            if name.is_empty() {
                return None;
            }
            let arguments = value
                .get("arguments")
                .and_then(Value::as_array)
                .map(|items| {
                    items
                        .iter()
                        .filter_map(|item| item.get("name").and_then(Value::as_str))
                        .map(|value| value.to_string())
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();
            Some(McpPrompt {
                server_id: server_id.to_string(),
                server_name: server.name.clone(),
                name: name.to_string(),
                description: value
                    .get("description")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                arguments,
            })
        })
        .collect())
}

/// 解析 prompts/get 的返回，展平成可直接注入对话的消息。
fn parse_prompt_messages(result: &Value) -> Result<Vec<McpPromptMessage>, String> {
    let messages = result
        .get("messages")
        .and_then(Value::as_array)
        .ok_or_else(|| "MCP prompts/get 返回格式无效".to_string())?;
    let parsed = messages
        .iter()
        .filter_map(|value| {
            let role = value.get("role").and_then(Value::as_str).unwrap_or("user");
            let content = value.get("content")?;
            // content 可能是字符串，也可能是 {type,text} 结构，两种都要支持。
            let text = match content {
                Value::String(text) => text.clone(),
                other => other
                    .get("text")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
            };
            if text.trim().is_empty() {
                return None;
            }
            Some(McpPromptMessage {
                role: role.to_string(),
                text,
            })
        })
        .collect::<Vec<_>>();
    if parsed.is_empty() {
        return Err("MCP prompts/get 未返回可用消息".to_string());
    }
    Ok(parsed)
}

struct CallTicket {
    server_id: String,
    digest: String,
    deadline: std::time::Instant,
}

// 修改连接和签发、消费凭据时，先锁定 servers，再锁定 tickets。
fn invalidate_calls(state: &McpState, id: &str) -> Result<(), String> {
    state.tickets.lock().map_err(|_| "MCP 凭据不可用")?
        .retain(|_, call| call.server_id != id);
    Ok(())
}

fn call_digest(server_id: &str, tool_name: &str, arguments: &Value) -> Result<String, String> {
    validate_identifier(server_id)?;
    if tool_name.trim().is_empty() || !arguments.is_object() {
        return Err("MCP 工具名或参数无效".into());
    }
    let bytes = serde_json::to_vec(&(server_id, tool_name, arguments)).map_err(|_| "MCP 参数无效")?;
    if bytes.len() > 4 * 1024 * 1024 { return Err("MCP 参数超过 4 MiB 上限".into()); }
    Ok(crate::container_journal::digest(&bytes))
}

fn check_call_cancelled(state: &McpState, servers: &mut HashMap<String, ManagedMcpServer>) -> Result<(), String> {
    if !state.cancel.load(Ordering::Acquire) { return Ok(()); }
    // CLI 的取消标志属于整次运行。进入 RPC 前取消也要关闭该运行的进程树。
    servers.clear();
    state.tickets.lock().map_err(|_| "MCP 凭据不可用")?.clear();
    Err("MCP 调用已取消".into())
}

pub(crate) fn prepare_call(state: &McpState, server_id: &str, tool_name: &str, arguments: &Value) -> Result<String, String> {
    let digest = call_digest(server_id, tool_name, arguments)?;
    let mut servers = state.servers.lock().map_err(|_| "MCP 连接管理器已锁定")?;
    check_call_cancelled(state, &mut servers)?;
    if !servers.contains_key(server_id) { return Err("MCP Server 尚未连接，请先在设置中连接".into()); }
    let mut tickets = state.tickets.lock().map_err(|_| "MCP 凭据不可用")?;
    let now = std::time::Instant::now();
    tickets.retain(|_, call| call.deadline > now);
    if tickets.len() >= 64 { return Err("待确认的 MCP 调用过多".into()); }
    let mut key = [0; 32];
    getrandom::fill(&mut key).map_err(|_| "无法生成 MCP 凭据")?;
    tickets.insert(key, CallTicket { server_id: server_id.into(), digest,
        deadline: now + std::time::Duration::from_secs(600) });
    Ok(key.iter().map(|b| format!("{b:02x}")).collect())
}

pub(crate) fn discard_call(state: &McpState, ticket: &str) -> Result<(), String> {
    state.tickets.lock().map_err(|_| "MCP 凭据不可用")?.remove(&crate::run_access::parse_key(ticket)?);
    Ok(())
}

#[tauri::command]
pub fn mcp_prepare_call(state: State<'_, McpState>, server_id: String, tool_name: String, arguments: Value) -> Result<String, String> {
    prepare_call(&state, &server_id, &tool_name, &arguments)
}

#[tauri::command]
pub fn mcp_discard_call(state: State<'_, McpState>, ticket: String) -> Result<(), String> {
    discard_call(&state, &ticket)
}

#[tauri::command]
pub fn mcp_call_tool(
    state: State<'_, McpState>,
    server_id: String,
    tool_name: String,
    arguments: Value,
    ticket: String,
) -> Result<Value, String> {
    execute_call(&state, server_id, tool_name, arguments, &ticket)
}

#[cfg(test)]
pub(crate) fn mcp_call_tool_in_state(
    state: &McpState,
    server_id: String,
    tool_name: String,
    arguments: Value,
) -> Result<Value, String> {
    let ticket = prepare_call(state, &server_id, &tool_name, &arguments)?;
    execute_call(state, server_id, tool_name, arguments, &ticket)
}

pub(crate) fn execute_call(state: &McpState, server_id: String, tool_name: String, arguments: Value, ticket: &str) -> Result<Value, String> {
    let mut servers = state
        .servers
        .lock()
        .map_err(|_| "MCP 连接管理器已锁定".to_string())?;
    check_call_cancelled(state, &mut servers)?;
    let pending = state.tickets.lock().map_err(|_| "MCP 凭据不可用")?
        .remove(&crate::run_access::parse_key(ticket)?).ok_or("MCP 凭据已失效，尚未发送")?;
    if pending.deadline <= std::time::Instant::now() || pending.server_id != server_id
        || pending.digest != call_digest(&server_id, &tool_name, &arguments)? {
        return Err("MCP 调用或连接已变化，尚未发送，请重新确认".into());
    }
    let server = servers
        .get_mut(&server_id)
        .ok_or_else(|| "MCP Server 尚未连接，请先在设置中连接".to_string())?;
    rpc(
        server,
        "tools/call",
        json!({ "name": tool_name, "arguments": arguments }),
    )
}

#[tauri::command]
pub fn mcp_disconnect(state: State<'_, McpState>, server_id: String) -> Result<(), String> {
    mcp_disconnect_in_state(&state, server_id)
}

pub(crate) fn mcp_disconnect_in_state(state: &McpState, server_id: String) -> Result<(), String> {
    validate_identifier(&server_id)?;
    let mut servers = state.servers.lock().map_err(|_| "MCP 连接管理器已锁定")?;
    invalidate_calls(state, &server_id)?;
    servers.remove(&server_id);
    Ok(())
}

fn list_tools_for(server_id: &str, server: &mut ManagedMcpServer) -> Result<Vec<McpTool>, String> {
    let result = rpc(server, "tools/list", json!({}))?;
    let raw_tools = result
        .get("tools")
        .and_then(Value::as_array)
        .ok_or_else(|| "MCP tools/list 返回格式无效".to_string())?;
    Ok(raw_tools
        .iter()
        .filter_map(|value| {
            let name = value.get("name")?.as_str()?.trim();
            if name.is_empty() {
                return None;
            }
            Some(McpTool {
                server_id: server_id.to_string(),
                server_name: server.name.clone(),
                name: name.to_string(),
                description: value
                    .get("description")
                    .and_then(Value::as_str)
                    .unwrap_or("MCP 工具")
                    .to_string(),
                input_schema: value
                    .get("inputSchema")
                    .cloned()
                    .unwrap_or_else(|| json!({ "type": "object", "properties": {} })),
            })
        })
        .collect())
}

fn rpc(server: &mut ManagedMcpServer, method: &str, params: Value) -> Result<Value, String> {
    rpc_with_timeout(server, method, params, std::time::Duration::from_secs(30))
}

fn rpc_with_timeout(server: &mut ManagedMcpServer, method: &str, params: Value, timeout: std::time::Duration) -> Result<Value, String> {
    if server.stdout.get_ref().cancelled() {
        server.stop();
        return Err("MCP 调用已取消".into());
    }
    if server
        .child
        .try_wait()
        .map_err(|error| error.to_string())?
        .is_some()
    {
        return Err("MCP Server 已退出".to_string());
    }
    let id = server.next_id;
    server.next_id += 1;
    let request = json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params });
    send_request(server, &request, timeout)?;

    server.stdout.get_mut().begin_response(timeout);
    let deadline = std::time::Instant::now() + timeout;
    loop {
        if server.stdout.get_ref().cancelled() {
            server.stop();
            return Err("MCP 调用已取消".into());
        }
        // 即使服务不停发无关通知，缓冲区始终非空，也不能绕过请求总期限。
        if std::time::Instant::now() >= deadline {
            server.stop();
            return Err("MCP 响应超时".to_string());
        }
        let line = match crate::mcp_frame::read_frame(&mut server.stdout, crate::mcp_frame::MAX_FRAME_BYTES) {
            Ok(line) => line,
            Err(error) => {
                // 无法继续确定帧边界，关闭此连接；不能把残余数据用于下一次请求。
                server.stop();
                return Err(error);
            }
        };
        let Ok(message) = serde_json::from_str::<Value>(line.trim()) else {
            continue;
        };
        if message.get("id").and_then(Value::as_u64) != Some(id) {
            continue;
        }
        if let Some(error) = message.get("error") {
            return Err(format!("MCP 返回错误：{error}"));
        }
        return message
            .get("result")
            .cloned()
            .ok_or_else(|| "MCP 响应缺少 result".to_string());
    }
}

fn notify(server: &mut ManagedMcpServer, method: &str, params: Value) -> Result<(), String> {
    if server.stdout.get_ref().cancelled() { return Err("MCP 调用已取消".into()); }
    let request = json!({ "jsonrpc": "2.0", "method": method, "params": params });
    send_request(server, &request, std::time::Duration::from_secs(30))
}

fn send_request(server: &mut ManagedMcpServer, request: &Value, timeout: std::time::Duration) -> Result<(), String> {
    let mut bytes = serde_json::to_vec(request).map_err(|_| "MCP 请求序列化失败".to_string())?;
    bytes.push(b'\n');
    let result = crate::mcp_write::write_request(&mut server.stdin, &bytes, timeout, server.stdout.get_ref().cancel_signal());
    if result.is_err() {
        server.stop();
    }
    result
}

fn validate_identifier(value: &str) -> Result<(), String> {
    if value.is_empty()
        || value.len() > 128
        || !value
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_'))
    {
        return Err("MCP Server ID 无效".to_string());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{list_tools_for, notify, rpc, validate_identifier, ManagedMcpServer, McpCapabilities};
    use crate::process_command::background_command;
    use serde_json::json;
    use std::io::BufReader;
    use std::process::Stdio;

    #[test]
    fn server_identifier_rejects_protocol_or_shell_content() {
        assert!(validate_identifier("mcp-local_1").is_ok());
        assert!(validate_identifier("../../server").is_err());
        assert!(validate_identifier("server;calc").is_err());
    }

    #[test]
    #[cfg(windows)]
    fn disconnect_cleans_server_descendants_without_stopping_another_server() {
        use std::os::windows::io::{FromRawHandle, OwnedHandle, AsRawHandle};
        use windows_sys::Win32::System::Threading::{OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE};
        let directory = tempfile::tempdir().unwrap();
        let workspace = crate::workspace::WorkspaceState::new(directory.path().to_path_buf());
        let resources = crate::system_resources::ResourceState::new();
        let state = super::McpState::default();
        let script = r#"const p=require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});require('readline').createInterface({input:process.stdin}).on('line',l=>{const r=JSON.parse(l);if(!('id'in r))return;const result=r.method==='initialize'?{capabilities:{tools:{}}}:r.method==='tools/list'?{tools:[]}:{pid:p.pid};console.log(JSON.stringify({jsonrpc:'2.0',id:r.id,result}))})"#;
        for id in ["first", "second"] {
            super::mcp_connect_in_state(&workspace, &state, &resources, super::McpConnectRequest {
                server_id:id.into(),name:id.into(),command:"node.exe".into(),
                args:vec!["-e".into(),script.into()],env:Default::default(),cwd:None,
            }).unwrap();
        }
        let pid = super::mcp_call_tool_in_state(&state, "first".into(), "pid".into(), json!({})).unwrap()["pid"].as_u64().unwrap() as u32;
        let raw = unsafe { OpenProcess(PROCESS_SYNCHRONIZE, 0, pid) };
        assert!(!raw.is_null());
        let descendant = unsafe { OwnedHandle::from_raw_handle(raw) };
        super::mcp_disconnect_in_state(&state, "first".into()).unwrap();
        assert_eq!(unsafe { WaitForSingleObject(descendant.as_raw_handle(), 2000) }, 0);
        assert!(super::mcp_call_tool_in_state(&state, "second".into(), "pid".into(), json!({})).is_ok());
        let listed = super::mcp_list_servers_in_state(&state).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].server_id, "second");
        let second_pid = super::mcp_call_tool_in_state(&state, "second".into(), "pid".into(), json!({})).unwrap()["pid"].as_u64().unwrap() as u32;
        let second_raw = unsafe { OpenProcess(PROCESS_SYNCHRONIZE, 0, second_pid) };
        assert!(!second_raw.is_null());
        let second_descendant = unsafe { OwnedHandle::from_raw_handle(second_raw) };
        let prepared = super::prepare_call(&state, "second", "pid", &json!({})).unwrap();
        state.cancel.store(true, std::sync::atomic::Ordering::Release);
        assert!(super::execute_call(&state, "second".into(), "pid".into(), json!({}), &prepared).unwrap_err().contains("取消"));
        assert!(state.tickets.lock().unwrap().is_empty());
        assert!(super::mcp_call_tool_in_state(&state, "second".into(), "pid".into(), json!({})).unwrap_err().contains("取消"));
        assert_eq!(unsafe { WaitForSingleObject(second_descendant.as_raw_handle(), 2000) }, 0);
        super::mcp_disconnect_in_state(&state, "second".into()).unwrap();
    }

    #[test]
    #[cfg(windows)]
    fn blocked_stdin_write_times_out_or_cancels_and_closes_connection() {
        for cancel_run in [false, true] {
            let mut child = background_command("node").args(["-e", "setInterval(()=>{},1000)"])
                .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null())
                .spawn().unwrap();
            let stdin = child.stdin.take().unwrap();
            let cancel = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
            let mut pipe = crate::mcp_pipe::ResponsePipe::new(child.stdout.take().unwrap());
            pipe.set_cancel(cancel.clone());
            let mut server = ManagedMcpServer {
                job: None, child, stdin, stdout: BufReader::new(pipe), next_id: 1, name: "Blocked stdin".into(),
                capabilities: McpCapabilities::default(),
            };
            let worker = cancel_run.then(|| std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_millis(200));
                cancel.store(true, std::sync::atomic::Ordering::Release);
            }));
            let timeout = std::time::Duration::from_millis(if cancel_run { 30_000 } else { 200 });
            let start = std::time::Instant::now();
            let error = super::rpc_with_timeout(&mut server, "tools/call", json!({"payload":"x".repeat(1024 * 1024)}), timeout).unwrap_err();
            if let Some(worker) = worker { worker.join().unwrap(); }
            assert!(error.contains(if cancel_run { "取消" } else { "写入超时" }), "{error}");
            assert!(start.elapsed() < std::time::Duration::from_secs(2));
            assert!(server.child.try_wait().unwrap().is_some());
        }
    }

    #[test]
    #[cfg(windows)]
    fn cancellation_interrupts_pending_response_and_closes_connection() {
        for behavior in ["", "process.stdout.write('{')"] {
            let script = format!("process.stdin.once('data',()=>{{{behavior}}});setInterval(()=>{{}},1000)");
            let mut child = background_command("node").args(["-e", &script])
                .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null())
                .spawn().unwrap();
            let stdin = child.stdin.take().unwrap();
            let cancel = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
            let mut pipe = crate::mcp_pipe::ResponsePipe::new(child.stdout.take().unwrap());
            pipe.set_cancel(cancel.clone());
            let mut server = ManagedMcpServer {
                job: None, child, stdin, stdout: BufReader::new(pipe), next_id: 1, name: "Cancel".into(),
                capabilities: McpCapabilities::default(),
            };
            let worker = std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_millis(200));
                cancel.store(true, std::sync::atomic::Ordering::Release);
            });
            let start = std::time::Instant::now();
            assert!(rpc(&mut server, "initialize", json!({})).unwrap_err().contains("取消"));
            worker.join().unwrap();
            assert!(start.elapsed() < std::time::Duration::from_secs(2));
            assert!(server.child.try_wait().unwrap().is_some());
            assert!(notify(&mut server, "notifications/initialized", json!({})).unwrap_err().contains("取消"));
        }
    }

    #[test]
    #[cfg(windows)]
    fn response_deadline_closes_silent_partial_and_noisy_servers() {
        for behavior in ["", "process.stdout.write('{')", "setInterval(()=>process.stdout.write('{}\\n'),1)"] {
            let script = format!("process.stdin.once('data',()=>{{{behavior}}});setInterval(()=>{{}},1000)");
            let mut child = background_command("node").args(["-e", &script])
                .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null())
                .spawn().unwrap();
            let stdin = child.stdin.take().unwrap();
            let stdout = BufReader::new(crate::mcp_pipe::ResponsePipe::new(child.stdout.take().unwrap()));
            let mut server = ManagedMcpServer {
                job: None, child, stdin, stdout, next_id: 1, name: "Deadline".into(),
                capabilities: McpCapabilities::default(),
            };
            let start = std::time::Instant::now();
            let error = super::rpc_with_timeout(&mut server, "initialize", json!({}), std::time::Duration::from_millis(200)).unwrap_err();
            assert!(error.contains("超时"), "{error}");
            assert!(start.elapsed() < std::time::Duration::from_secs(2));
            assert!(server.child.try_wait().unwrap().is_some());
        }
    }

    #[test]
    fn malformed_stdio_frame_closes_connection() {
        let mut child = background_command("node")
            .args(["-e", "process.stdin.once('data',()=>process.stdout.write(Buffer.from([255,10])));setInterval(()=>{},1000)"])
            .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null())
            .spawn().expect("node is required for the MCP smoke test");
        let stdin = child.stdin.take().unwrap();
        let stdout = BufReader::new(crate::mcp_pipe::ResponsePipe::new(child.stdout.take().unwrap()));
        let mut server = ManagedMcpServer {
            #[cfg(windows)]
            job: None,
            child, stdin, stdout, next_id: 1, name: "Invalid frame".into(),
            capabilities: McpCapabilities::default(),
        };
        assert!(rpc(&mut server, "initialize", json!({})).unwrap_err().contains("UTF-8"));
        assert!(server.child.try_wait().unwrap().is_some());
        assert!(rpc(&mut server, "tools/list", json!({})).unwrap_err().contains("已退出"));
    }

    #[test]
    fn stdio_server_completes_initialize_list_and_call() {
        let script = r#"const rl=require('readline').createInterface({input:process.stdin});rl.on('line',l=>{const r=JSON.parse(l);if(!('id'in r))return;let result={};if(r.method==='initialize')result={protocolVersion:'2025-06-18',capabilities:{tools:{}}};if(r.method==='tools/list')result={tools:[{name:'echo',description:'Echo text',inputSchema:{type:'object',properties:{text:{type:'string'}},required:['text']}}]};if(r.method==='tools/call')result={content:[{type:'text',text:r.params.arguments.text}]};process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:r.id,result})+'\n')})"#;
        let mut child = background_command("node")
            .args(["-e", script])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .expect("node is required for the MCP smoke test");
        let stdin = child.stdin.take().unwrap();
        let stdout = child.stdout.take().unwrap();
        let mut server = ManagedMcpServer {
            #[cfg(windows)]
            job: None,
            child,
            stdin,
            stdout: BufReader::new(crate::mcp_pipe::ResponsePipe::new(stdout)),
            next_id: 1,
            name: "Mock".to_string(),
            // 测试 fixture 起的是裸 mock 服务，能力位默认关闭；断言的是协议往返，不是能力协商。
            capabilities: McpCapabilities::default(),
        };
        let initialized = rpc(&mut server, "initialize", json!({})).unwrap();
        assert_eq!(initialized["protocolVersion"], "2025-06-18");
        notify(&mut server, "notifications/initialized", json!({})).unwrap();
        let tools = list_tools_for("mock", &mut server).unwrap();
        assert_eq!(tools.len(), 1);
        assert_eq!(tools[0].name, "echo");
        let called = rpc(
            &mut server,
            "tools/call",
            json!({"name":"echo","arguments":{"text":"hello"}}),
        )
        .unwrap();
        assert_eq!(called["content"][0]["text"], "hello");

        // 不依赖 Tauri State：原生 CLI 与桌面入口调用同一连接管理器。
        let state = super::McpState::default();
        state.servers.lock().unwrap().insert("mock".into(), server);
        let args = json!({"text":"one"});
        let issue = || super::prepare_call(&state, "mock", "echo", &args).unwrap();
        let send = |key: &str| super::execute_call(&state, "mock".into(), "echo".into(), args.clone(), key);
        let expired = issue();
        state.tickets.lock().unwrap().get_mut(&crate::run_access::parse_key(&expired).unwrap()).unwrap().deadline = std::time::Instant::now();
        assert!(send(&expired).is_err());
        let changed = issue();
        assert!(super::execute_call(&state, "mock".into(), "other".into(), args.clone(), &changed).is_err());
        assert!(send(&changed).is_err());
        let ticket = issue();
        let barrier = std::sync::Barrier::new(4);
        std::thread::scope(|scope| {
            let threads: Vec<_> = (0..4).map(|_| scope.spawn(|| {
                barrier.wait();
                send(&ticket).is_ok()
            })).collect();
            assert_eq!(threads.into_iter().map(|t| t.join().unwrap()).filter(|ok| *ok).count(), 1);
        });
        assert!(state.tickets.lock().unwrap().is_empty());
        assert_eq!(super::mcp_list_tools_in_state(&state).unwrap().len(), 1);
        assert_eq!(super::mcp_list_servers_in_state(&state).unwrap().len(), 1);
        assert!(super::mcp_list_resources_in_state(&state).unwrap().is_empty());
        assert!(super::mcp_list_prompts_in_state(&state).unwrap().is_empty());
        assert!(super::mcp_read_resource_in_state(&state, "mock".into(), "test://one".into()).is_err());
        assert!(super::mcp_get_prompt_in_state(&state, "mock".into(), "test".into(), None).is_err());
        let result = super::mcp_call_tool_in_state(
            &state, "mock".into(), "echo".into(), json!({"text":"共享连接"}),
        ).unwrap();
        assert_eq!(result["content"][0]["text"], "共享连接");
        super::mcp_disconnect_in_state(&state, "mock".into()).unwrap();
        assert!(super::mcp_list_servers_in_state(&state).unwrap().is_empty());
        assert!(super::mcp_call_tool_in_state(&state, "mock".into(), "echo".into(), json!({})).is_err());
    }
}
