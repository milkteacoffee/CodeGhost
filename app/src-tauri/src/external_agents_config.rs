//! 官方 CLI 配置只保存程序位置和模型偏好，不读取或搬运登录凭据。
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

pub const CONFIG_KEY: &str = "codeghost.external-agents.v1";

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum AgentKind { Codex, Claude, Gemini, Qwen, Kimi, Zcode, Copilot }

impl AgentKind {
    pub fn command(self) -> &'static str {
        match self { Self::Codex => "codex", Self::Claude => "claude", Self::Gemini => "gemini",
            Self::Qwen => "qwen", Self::Kimi => "kimi", Self::Zcode => "zcode", Self::Copilot => "copilot" }
    }
    fn package(self) -> &'static str {
        match self { Self::Codex => "@openai/codex", Self::Claude => "@anthropic-ai/claude-code",
            Self::Gemini => "@google/gemini-cli", Self::Qwen => "@qwen-code/qwen-code", Self::Kimi | Self::Zcode => "", Self::Copilot => "@github/copilot" }
    }
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct AgentConfig { pub kind: AgentKind, pub program: String, pub model: String }

impl AgentConfig {
    pub fn validate(&self) -> Result<(), String> {
        if self.program.len() > 2048 || self.program.contains(['\0', '\r', '\n'])
            || !self.program.is_empty() && !Path::new(&self.program).is_absolute() {
            return Err("程序位置须留空自动查找，或填写已安装程序的绝对路径".into());
        }
        if self.kind == AgentKind::Zcode && !self.model.is_empty() {
            return Err("ZCode 使用其当前模型，请在 ZCode 中切换".into());
        }
        if self.model.len() > 200 || self.model.starts_with('-') || self.model.chars().any(char::is_control) {
            return Err("模型 ID 无效，请使用官方 CLI 支持的模型名称".into());
        }
        Ok(())
    }
}

pub fn read_configs(raw: Option<&str>) -> Result<Vec<AgentConfig>, String> {
    let configs: Vec<AgentConfig> = serde_json::from_str(raw.unwrap_or("[]")).map_err(|_| "CLI 配置格式无效，原配置已保留")?;
    if configs.len() > 7 { return Err("CLI 配置数量无效".into()); }
    for (index, config) in configs.iter().enumerate() {
        config.validate()?;
        if configs[..index].iter().any(|item| item.kind == config.kind) { return Err("CLI 配置身份重复".into()); }
    }
    Ok(configs)
}

/// 固定参数向量，不执行 shell 拼接，也不向 CLI 传递绕过审批的选项。
pub fn task_args(config: &AgentConfig, prompt: &str) -> Result<Vec<String>, String> {
    if prompt.trim().is_empty() || prompt.len() > 64000 || prompt.contains('\0') {
        return Err("任务需为 1 至 16000 字，且不能包含空字符".into());
    }
    config.validate()?;
    if matches!(config.kind, AgentKind::Zcode | AgentKind::Copilot) && prompt.trim_start().starts_with('-') {
        return Err("请在选项前写明任务，避免 CLI 将任务当作启动参数".into());
    }
    let values: &[&str] = match config.kind {
        // ZCode --prompt defaults to yolo. Explicit build mode keeps its normal approval checks.
        AgentKind::Zcode => &["--mode", "build", "--output-format", "text"],
        AgentKind::Copilot => &[],
        AgentKind::Codex => &["exec", "--json", "--sandbox", "workspace-write", "--color", "never"],
        AgentKind::Claude => &["-p", "--output-format", "stream-json", "--verbose", "--permission-mode", "default"],
        AgentKind::Gemini | AgentKind::Qwen => &["--output-format", "stream-json", "--approval-mode", "default"],
        AgentKind::Kimi => return Err("当前 Kimi --print 会自动批准工具；执行授权适配中，请先在官方终端使用".into()),
    };
    let mut args: Vec<String> = values.iter().map(|item| item.to_string()).collect();
    if !config.model.is_empty() { args.extend(["--model".into(), config.model.clone()]); }
    if matches!(config.kind, AgentKind::Gemini | AgentKind::Qwen | AgentKind::Zcode | AgentKind::Copilot) { args.push("--prompt".into()); }
    // 独立参数避免把以连字符开头的需求误作 CLI 选项。
    if matches!(config.kind, AgentKind::Codex | AgentKind::Claude) { args.push("--".into()); }
    args.push(prompt.into());
    Ok(args)
}

/// Windows npm 的 .cmd 入口解析到包内声明的 JS；不借 cmd /c 转义用户需求。
pub fn resolve_program(config: &AgentConfig, workspace: &Path) -> Result<(PathBuf, Vec<String>), String> {
    config.validate()?;
    let candidates = if config.program.is_empty() {
        std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default())
            .filter_map(|directory| directory.is_absolute().then(|| directory.canonicalize().ok()).flatten())
            .filter(|directory| !directory.starts_with(workspace)).flat_map(|directory| {
                #[cfg(windows)]
                let suffixes = [".exe", ".cmd", ""];
                #[cfg(not(windows))]
                let suffixes = [""];
                suffixes.into_iter().map(move |suffix| directory.join(format!("{}{suffix}", config.kind.command())))
            }).collect::<Vec<_>>()
    } else { vec![PathBuf::from(&config.program)] };
    let path = candidates.into_iter().find(|path| path.is_file()).ok_or("未找到官方 CLI；请按官方指引安装，或填写程序的绝对路径")?;
    resolve_entry(&path, config.kind)
}

pub fn resolve_entry(path: &Path, kind: AgentKind) -> Result<(PathBuf, Vec<String>), String> {
    resolve_entry_at(path, kind, 0)
}

fn resolve_entry_at(path: &Path, kind: AgentKind, depth: usize) -> Result<(PathBuf, Vec<String>), String> {
    if depth > 2 { return Err("CLI 包入口出现循环或嵌套包装，请填写 JS 或原生入口".into()); }
    let extension = path.extension().and_then(|part| part.to_str()).unwrap_or("").to_ascii_lowercase();
    if extension == "cmd" {
        if kind.package().is_empty() { return Err("此 CLI 不支持 npm 包装器，请填写官方原生程序".into()); }
        let package = path.parent().ok_or("CLI 路径无效")?.join("node_modules").join(kind.package());
        let manifest: serde_json::Value = serde_json::from_slice(&std::fs::read(package.join("package.json"))
            .map_err(|_| "无法定位 npm CLI 包，请填写其原生程序或 JS 入口绝对路径")?).map_err(|_| "CLI 包描述无效")?;
        let entry = manifest["bin"].as_str().or_else(|| manifest["bin"][kind.command()].as_str()).ok_or("CLI 包没有声明对应入口")?;
        let root = package.canonicalize().map_err(|_| "CLI 包路径不可读")?;
        let script = package.join(entry).canonicalize().map_err(|_| "CLI 入口不存在")?;
        if !script.starts_with(&root) { return Err("CLI 入口超出安装包目录".into()); }
        return resolve_entry_at(&script, kind, depth + 1);
    }
    if matches!(extension.as_str(), "bat" | "ps1" | "sh") { return Err("请填写官方原生程序或 JS 入口；不执行 shell 脚本包装器".into()); }
    let resolved = path.canonicalize().map_err(|_| "CLI 程序路径不可读")?;
    if !resolved.is_file() { return Err("CLI 入口必须是文件".into()); }
    if matches!(extension.as_str(), "js" | "mjs" | "cjs") {
        let argument = crate::process_command::command_working_directory(&resolved);
        return Ok((PathBuf::from("node"), vec![argument.to_string_lossy().into_owned()]));
    }
    Ok((resolved, Vec::new()))
}
