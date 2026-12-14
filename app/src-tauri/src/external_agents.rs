//! 原生订阅由官方 CLI 自行认证；PC 与 IDEA 共用配置和托管执行入口。
#[path = "external_agents_config.rs"]
mod config;
#[path = "external_agents_runtime.rs"]
mod runtime;
#[cfg(test)]
#[path = "external_agents_tests.rs"]
mod tests;

use config::{AgentConfig, AgentKind, CONFIG_KEY};
use serde::Deserialize;
use serde_json::{json, Value};
use std::path::Path;
use tauri::{AppHandle, Manager, State};

#[derive(Deserialize)]
#[serde(tag = "command", rename_all = "camelCase", deny_unknown_fields)]
pub enum Request {
    Read {},
    UsageHistory {},
    Save { config: AgentConfig, expected: Option<AgentConfig> },
    Probe { kind: AgentKind },
    Start { kind: AgentKind, prompt: String, #[serde(rename = "sessionKey")] session_key: Option<String> },
    Status { #[serde(rename = "runId")] run_id: String },
    Stop { #[serde(rename = "runId")] run_id: String },
}

pub fn execute(data: &Path, root: Option<&Path>, request: Request) -> Result<Value, String> {
    let store = crate::persistent_kv::PersistentKvStore::from_app_data(data)?;
    if matches!(request, Request::UsageHistory {}) { return Ok(json!(crate::external_usage_store::history(&store)?)); }
    if let Request::Status { run_id } | Request::Stop { run_id } = &request {
        return runtime::observe(root.ok_or("请先选择项目目录")?, run_id, matches!(request, Request::Stop { .. }));
    }
    let raw = store.get(CONFIG_KEY)?;
    let mut configs = config::read_configs(raw.as_deref())?;
    if let Request::Save { config, expected } = &request {
        config.validate()?;
        if configs.iter().find(|item| item.kind == config.kind) != expected.as_ref() {
            return Err("CLI 配置已在另一端修改，请重新读取后保存；当前草稿保留".into());
        }
        configs.retain(|item| item.kind != config.kind);
        configs.push(config.clone());
        let value = serde_json::to_string(&configs).map_err(|_| "CLI 配置无法编码")?;
        if !store.compare_exchange(CONFIG_KEY, raw.as_deref(), Some(&value))?.swapped {
            return Err("CLI 配置正在被另一端修改，请重试保存".into());
        }
    }
    let (kind, prompt, session_key) = match &request {
        Request::Probe { kind } => (*kind, None, None),
        Request::Start { kind, prompt, session_key } => {
            if store.get("codeghost.model-egress.v1")?.is_some_and(|value| value != "selected-provider") {
                return Err("已启用模型仅连接本机；官方 CLI 可能连接远程模型，未启动任务".into());
            }
            // 外部 Agent 有独立的工具循环，只有用户已配置本机访问时才允许交接。
            let prefs: Value = serde_json::from_str(&store.get("codeghost.prefs.v1")?.unwrap_or_else(|| "{}".into()))
                .map_err(|_| "权限设置不可读，未启动 CLI")?;
            if prefs["executionAccess"]["accessScope"] != "machine" {
                return Err("请先在「安全与权限」允许本机访问，再交由官方 CLI 执行；它沿用自己的工具审批".into());
            }
            (*kind, Some(prompt.as_str()), session_key.as_deref())
        },
        _ => return Ok(json!({ "configs": configs })),
    };
    let config = configs.iter().find(|item| item.kind == kind).cloned()
        .unwrap_or(AgentConfig { kind, program: String::new(), model: String::new() });
    runtime::start(data, root.ok_or("请先选择项目目录")?, &config, prompt, session_key)
}

/// IDEA 查询错误只返回可操作的平台说明，不透传命令、路径或上游认证输出。
pub fn public_error(error: &str) -> &'static str {
    if error.contains("仅连接本机") { return "已启用模型仅连接本机，请在安全与权限调整后再使用远程 CLI"; }
    if error.contains("安全与权限") { return "请先在安全与权限允许本机访问，再交由官方 CLI 执行"; }
    if error.contains("未找到官方 CLI") { return "未找到官方 CLI，请按官方指引安装或填写正确的绝对路径"; }
    if error.contains("自动批准") { return "此 CLI 的执行授权仍在适配，请先使用官方终端"; }
    if error.contains("配置已在另一端") || error.contains("配置正在被另一端") { return "CLI 配置已在另一端修改，当前草稿保留，请重新读取后保存"; }
    if error.contains("不属于此项目") { return "CLI 任务不属于此项目或此宿主运行，未接管其他进程"; }
    if error.contains("会话已有运行任务") { return "此会话已有运行任务，未启动 CLI。请先停止或等待任务结束"; }
    if error.contains("工作区") || error.contains("租约") { return "项目正由其他任务使用或目录不可用，请检查后重试"; }
    "CLI 操作未完成，请核对程序位置、官方安装与登录；不会自动重试任务"
}

#[tauri::command]
pub async fn external_agent(app: AppHandle, workspace: State<'_, crate::workspace::WorkspaceState>,
    window: tauri::WebviewWindow, workspace_path: Option<String>, request: Request) -> Result<Value, String> {
    if window.label() != "main" { return Err("此窗口没有官方 CLI 操作权限".into()); }
    let data = app.path().app_local_data_dir().map_err(|_| "应用数据目录不可用")?;
    let root = workspace_path.map(|path| workspace.root_for(Some(&path))).transpose()?;
    tauri::async_runtime::spawn_blocking(move || execute(&data, root.as_deref(), request))
        .await.map_err(|_| "CLI 本地操作异常中断")?
}
