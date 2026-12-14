use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{io::{self, BufRead}, path::PathBuf};

pub const PROTOCOL_VERSION: u32 = 1;
pub const MAX_FRAME_BYTES: usize = 512 * 1024;
pub const MAX_RUN_SECONDS: u64 = 24 * 60 * 60;

/// 免安装文件名可任意修改，宿主只根据此协议判断版本与能力；不读取模型或凭据。
pub fn runtime_info(version: &str) -> Value {
    serde_json::json!({
        "productId": "cn.modelghost.codeghost", "engine": "CodeGhost", "version": version.trim_start_matches('v'),
        "protocolVersion": PROTOCOL_VERSION, "maxRunSeconds": MAX_RUN_SECONDS,
        "capabilities": ["stream", "session", "approval", "cancel", "scoped-approval",
            "slash-commands", "agent-profiles", "reasoning-control", "attachments", "model-route",
            "inspect", "inspection-stdio", "sync", "configuration", "sessions", "history", "workspace-actions", "code-workspace", "model-catalog-refresh", "runtime-info", "plan-review", "steering", "autonomous-execution", "reference-roots",
            "interaction-modes", "run-access", "computer-use"],
        "networkRequests": 0
    })
}

/// 错误分类只返回平台说明，不能把磁盘路径、模型配置或上游错误正文带进界面。
pub fn inspection_error(message: &str) -> Value {
    let (code, text, retryable) = if message.contains("存储") || message.contains("PERSISTENT_KV") {
        ("storage_unavailable", "本地记录暂时无法读取，请重试；仍失败可运行本地诊断。", true)
    } else if message.contains("凭据") || message.contains("密钥") || message.contains("keyring") {
        ("credentials_unavailable", "系统凭据暂不可用，请重新打开 CodeGhost 后重试。", true)
    } else if message.contains("超时") || message.contains("deadline") || message.contains("timed out") {
        ("read_timeout", "首次启动或本地读取用时较长，请重试。", true)
    } else if message.contains("会话") || message.contains("历史") {
        ("session_unavailable", "此会话已变化或不属于当前项目，请刷新历史列表。", true)
    } else if message.contains("配置") || message.contains("模型") {
        ("configuration_invalid", "模型配置暂不可读，请检查模型设置后重试。", false)
    } else if message.contains("指纹") || message.contains("变化") || message.contains("比较") {
        ("review_conflict", "文件或记录已变化，请刷新后重试；没有覆盖外部修改。", true)
    } else if message.contains("工作区") || message.contains("正在运行") || message.contains("租约") {
        ("workspace_busy", "项目正在执行其他操作，请等待结束后重试。", true)
    } else if message.contains("协议") || message.contains("格式") || message.contains("范围") {
        ("request_invalid", "当前操作与运行程序不兼容，请重新识别程序。", false)
    } else {
        ("local_read_failed", "本地读取未完成，请重试或运行本地诊断。", true)
    };
    serde_json::json!({"code":code,"message":text,"retryable":retryable})
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct IdeInspectionRequest {
    pub payload: Option<Value>,
    pub protocol_version: u32,
    pub operation: String,
    pub workspace: String,
    pub session_id: Option<String>,
    pub before: Option<usize>,
}

impl IdeInspectionRequest {
    pub fn parse(raw: &str) -> Result<Self, String> {
        let request: Self = serde_json::from_str(raw).map_err(|_| "IDE 本地查询格式无效")?;
        if raw.len() > MAX_FRAME_BYTES {
            let audio = request.payload.as_ref().and_then(|payload| {
                if request.operation == "workspace" && payload["action"] == "voiceInput"
                    && matches!(payload["command"].as_str(), Some("prepare" | "transcribe")) { payload.get("audio") } else { None }
            }).ok_or("IDE 非语音消息超过大小上限")?;
            if audio["kind"] != "audio" || audio["mime"] != "audio/wav"
                || audio["size"].as_u64().is_none_or(|size| size == 0 || size > 1_920_044)
                || audio["content"].as_str().is_none_or(|content| content.len() > 2_560_060) {
                return Err("IDE 语音消息超过大小上限".into());
            }
        }
        if request.protocol_version != PROTOCOL_VERSION || !matches!(request.operation.as_str(), "sessions" | "history" | "models" | "agents" | "configuration" | "workspace" | "sync")
            || request.payload.is_some() && !matches!(request.operation.as_str(), "configuration" | "workspace" | "sync")
            || request.session_id.as_ref().is_some_and(|id| !valid_id(id))
            || request.operation == "history" && request.session_id.is_none()
            || request.operation != "history" && (request.session_id.is_some() || request.before.is_some()) {
            return Err("IDE 本地查询身份或范围无效".into());
        }
        let root = PathBuf::from(&request.workspace);
        if !root.is_absolute() || !root.is_dir() { return Err("IDE 项目必须是存在的本地绝对目录".into()); }
        Ok(request)
    }
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct IdeRequest {
    #[serde(default)]
    pub attachment_paths: Vec<String>,
    #[serde(default)]
    pub attachment_previews: std::collections::HashMap<String, String>,
    #[serde(rename = "type")]
    pub kind: String,
    pub protocol_version: u32,
    pub request_id: String,
    pub prompt: String,
    pub workspace: String,
    /// 仅由可信 IDE 宿主在用户选择目录后传入，不接受模型工具动态授权。
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub reference_roots: Vec<String>,
    #[serde(default)]
    pub allow_write: bool,
    pub session_id: Option<String>,
    pub model: Option<String>,
    pub provider_id: Option<String>,
    pub route_revision: Option<String>,
    pub agent_profile_id: Option<String>,
    pub reasoning: Option<String>,
    pub permission_mode: Option<String>,
    pub interaction_mode: Option<String>,
    pub access_scope: Option<String>,
    pub computer_target: Option<String>,
    #[serde(default)]
    pub session_allowed_tools: Vec<String>,
}

impl IdeRequest {
    /// 仅已验证的宿主模式可选择与桌面相同的命令策略，模型参数不能更改此决定。
    pub fn command_sandboxed(&self, enabled: bool) -> bool {
        enabled
    }

    pub fn parse(raw: &str) -> Result<Self, String> {
        let request: Self = serde_json::from_str(raw).map_err(|_| "IDE 请求格式无效")?;
        if request.kind != "run" || request.protocol_version != PROTOCOL_VERSION {
            return Err("IDE 协议版本不匹配，请更新 CodeGhost 和插件".into());
        }
        if request.reference_roots.len() > 16 || request.reference_roots.iter().any(|path| {
            path.len() > 4096 || !PathBuf::from(path).is_absolute() || !PathBuf::from(path).is_dir()
        }) { return Err("IDE 只读参考目录无效，最多支持16个存在的本地绝对目录".into()); }
        if request.attachment_paths.len() > 20 || request.attachment_paths.iter().any(|path| {
            let item = PathBuf::from(path);
            !item.is_absolute() || !item.is_file() || path.len() > 4096
        }) { return Err("IDE 附件路径无效".into()); }
        if request.attachment_previews.len() > 20 || request.attachment_previews.iter().any(|(path, preview)| {
            !request.attachment_paths.contains(path) || preview.len() >= 24000 || !preview.starts_with("data:image/jpeg;base64,")
                || !preview[23..].bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'+' | b'/' | b'='))
        }) { return Err("IDE 附件预览无效".into()); }
        if !valid_id(&request.request_id) || request.prompt.trim().is_empty() || request.prompt.len() > 128 * 1024 {
            return Err("IDE 请求身份或任务内容无效".into());
        }
        if request.session_id.as_ref().is_some_and(|id| !valid_id(id)) {
            return Err("IDE 会话身份无效".into());
        }
        if request.model.as_ref().is_some_and(|model| model.trim().is_empty() || model.len() > 256) {
            return Err("IDE 模型标识无效".into());
        }
        if request.provider_id.as_ref().is_some_and(|id| !valid_id(id))
            || request.route_revision.as_ref().is_some_and(|revision| revision.len() > 80 || revision.is_empty())
            || request.route_revision.is_some() && (request.provider_id.is_none() || request.model.is_none()) {
            return Err("IDE 模型连接身份无效".into());
        }
        if request.agent_profile_id.as_ref().is_some_and(|id| !valid_id(id)) {
            return Err("IDE Agent 标识无效".into());
        }
        if request.reasoning.as_deref().is_some_and(|value| !matches!(value, "inherit" | "off" | "on" | "低" | "中" | "高" | "超高" | "最高" | "极限")) {
            return Err("IDE 思考设置无效".into());
        }
        if let Some(mode) = request.permission_mode.as_deref() {
            if !matches!(mode, "read-only" | "confirm-changes" | "safe" | "ask-all" | "plan" | "fullauto")
                || request.allow_write == (mode == "read-only") {
                return Err("IDE 权限策略与读写边界不一致".into());
            }
        }
        if request.interaction_mode.as_deref().is_some_and(|mode| !matches!(mode, "chat" | "execute")) {
            return Err("IDE 任务模式无效".into());
        }
        if request.interaction_mode.as_deref() == Some("chat") && request.allow_write {
            return Err("对话模式不能申请本机写入授权".into());
        }
        if request.access_scope.as_deref().is_some_and(|scope| !matches!(scope, "project" | "machine"))
            || request.computer_target.as_ref().is_some_and(|target| target.is_empty() || target.len() > 1024)
            || request.computer_target.is_some() && (!request.allow_write || request.access_scope.as_deref() != Some("machine")) {
            return Err("IDE 电脑操作范围无效".into());
        }
        if request.session_allowed_tools.len() > 3 || request.session_allowed_tools.iter()
            .any(|tool| !["write_file", "replace_text", "create_dir"].contains(&tool.as_str()))
            || !request.session_allowed_tools.is_empty() && (request.session_id.is_none() || request.permission_mode.is_none()) {
            return Err("IDE 会话授权范围无效".into());
        }
        let root = PathBuf::from(&request.workspace);
        if !root.is_absolute() || !root.is_dir() {
            return Err("IDE 项目必须是存在的本地绝对目录".into());
        }
        Ok(request)
    }
}

pub(super) fn valid_id(value: &str) -> bool {
    !value.is_empty() && value.len() <= 256 && value.chars().all(|value| value.is_ascii_alphanumeric() || matches!(value, '-' | '_'))
}

#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase", deny_unknown_fields)]
pub enum IdeControl {
    Steer { #[serde(rename = "requestId")] request_id: String, text: String },
    Plan { #[serde(rename = "requestId")] request_id: String, #[serde(rename = "planId")] plan_id: String,
        decision: String, note: Option<String> },
    Cancel { #[serde(rename = "requestId")] request_id: String },
    Approval { #[serde(rename = "requestId")] request_id: String,
        #[serde(rename = "approvalId")] approval_id: String, decision: String },
}

impl IdeControl {
    pub fn parse(raw: &str, expected_id: &str) -> Result<Self, String> {
        let control: Self = serde_json::from_str(raw).map_err(|_| "IDE 控制消息无效")?;
        let request_id = match &control {
            Self::Steer { request_id, text } => {
                if text.trim().is_empty() || text.chars().count() > 4000 { return Err("追加要求过长或为空".into()); }
                request_id
            },
            Self::Plan { request_id, plan_id, decision, note } => {
                if !valid_id(plan_id) || !matches!(decision.as_str(), "approve" | "reject")
                    || note.as_ref().is_some_and(|text| text.chars().count() > 4000) { return Err("计划审批内容无效".into()); }
                request_id
            },
            Self::Cancel { request_id } => request_id,
            Self::Approval { request_id, approval_id, decision } => {
                if !valid_id(approval_id) || !matches!(decision.as_str(), "approve" | "approve-session" | "reject") {
                    return Err("IDE 审批内容无效".into());
                }
                request_id
            }
        };
        if request_id != expected_id { return Err("IDE 控制消息不属于当前任务".into()); }
        Ok(control)
    }
}

pub fn read_frame(reader: &mut impl BufRead) -> io::Result<Option<String>> {
    read_bounded_frame(reader, MAX_FRAME_BYTES)
}

/// 录音WAV最多60秒，base64约2.56MB；仅扩展本地检查通道，不扩大Agent控制帧。
pub fn read_inspection_frame(reader: &mut impl BufRead) -> io::Result<Option<String>> {
    read_bounded_frame(reader, 3 * 1024 * 1024)
}

fn read_bounded_frame(reader: &mut impl BufRead, maximum: usize) -> io::Result<Option<String>> {
    let mut bytes = Vec::new();
    loop {
        let available = reader.fill_buf()?;
        if available.is_empty() {
            return if bytes.is_empty() { Ok(None) }
                else { Err(io::Error::new(io::ErrorKind::UnexpectedEof, "IDE 消息未完整结束")) };
        }
        let count = available.iter().position(|byte| *byte == b'\n').map_or(available.len(), |index| index + 1);
        if bytes.len() + count > maximum {
            return Err(io::Error::new(io::ErrorKind::InvalidData, "IDE 消息超过大小上限"));
        }
        bytes.extend_from_slice(&available[..count]);
        reader.consume(count);
        if bytes.last() == Some(&b'\n') {
            return String::from_utf8(bytes).map(|value| Some(value.trim_end_matches(['\r', '\n']).into()))
                .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "IDE 消息必须使用 UTF-8"));
        }
    }
}

#[cfg(test)]
#[path = "cli_ide_protocol_tests.rs"]
mod tests;
