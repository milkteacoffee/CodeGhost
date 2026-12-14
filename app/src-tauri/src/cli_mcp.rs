use std::{io::Write, sync::{Arc, atomic::{AtomicBool, Ordering}}, time::Duration};
use serde_json::{json, Value};

pub fn run(args: &[String]) -> i32 {
    super::attach_parent_console();
    if args.len() == 1 && matches!(args[0].as_str(), "--help" | "-h") {
        return if writeln!(std::io::stdout().lock(), "用法：codeghost mcp list\n      codeghost mcp call <服务 ID> <工具> [--args <JSON对象>] [-w <目录>] --allow-write\n列举仅显示配置摘要，不启动服务。调用可能修改外部系统。远程凭据沿用桌面系统凭据库；首次 OAuth 授权请在桌面完成。返回 JSON。参数可能进入 shell 历史，请勿传入密钥。").is_ok() { 0 } else { 6 };
    }
    #[cfg(windows)]
    let interrupt = match super::interrupt::InterruptGuard::install() {
        Ok(value) => value,
        Err(_) => { eprintln!("无法注册 MCP 中断处理器"); return 6; }
    };
    #[cfg(windows)]
    let cancelled = interrupt.cancelled.clone();
    #[cfg(not(windows))]
    let cancelled = Arc::new(AtomicBool::new(false));
    let value = execute(args, cancelled.clone()).unwrap_or_else(|(code, error)| json!({"success":false,"exitCode":code,"error":error}));
    let code = value["exitCode"].as_i64().filter(|code| (0..=6).contains(code)).unwrap_or(6) as i32;
    if writeln!(std::io::stdout().lock(), "{value}").is_err() { return 6; }
    code
}

fn execute(args: &[String], cancelled: Arc<AtomicBool>) -> Result<Value, (i32, String)> {
    let operation = args.first().map(String::as_str).unwrap_or("");
    let mut workspace = None;
    let mut allowed = false;
    let mut arguments = None;
    let (server, tool) = match operation {
        "list" if args.len() == 1 => (None, None),
        "call" if args.len() >= 3 && args[1..3].iter().all(|v| !v.trim().is_empty() && !v.starts_with('-')) => {
            let mut index = 3;
            while index < args.len() {
                match args[index].as_str() {
                    "--allow-write" if !allowed => allowed = true,
                    "--args" if arguments.is_none() => {
                        index += 1;
                        let raw = args.get(index).filter(|v| v.len() <= 1024 * 1024).ok_or((2, "缺少 JSON 参数或参数超过 1 MiB".into()))?;
                        let value: Value = serde_json::from_str(raw).map_err(|_| (2, "工具参数必须是有效 JSON 对象".into()))?;
                        if !value.is_object() { return Err((2, "工具参数必须是 JSON 对象".into())); }
                        arguments = Some(value);
                    }
                    "-w" | "--workspace" if workspace.is_none() => {
                        index += 1;
                        workspace = Some(args.get(index).filter(|v| !v.trim().is_empty() && !v.starts_with('-')).ok_or((2, "缺少工作区目录".into()))?.clone());
                    }
                    _ => return Err((2, "MCP 参数无效或重复".into())),
                }
                index += 1;
            }
            if !allowed { return Err((2, "调用 MCP 必须显式传入 --allow-write".into())); }
            (Some(&args[1]), Some(&args[2]))
        }
        _ => return Err((2, "用法：mcp list 或 mcp call <服务 ID> <工具> --allow-write".into())),
    };
    let root = if operation == "call" { Some(super::resolve_workspace(&workspace).map_err(|e| (2, e))?) } else { None };
    let data = crate::workspace_lock::headless_app_data_dir().map_err(|e| (6, e))?;
    let source = format!("(async()=>JSON.stringify(await CodeGhostCore.nativeMcp({},{},{},{},{},{})))()",
        json!(operation), json!(root.as_ref().map(|p| p.to_string_lossy()).unwrap_or_default()), json!(server), json!(tool), arguments.unwrap_or(json!({})), allowed);
    tauri::async_runtime::block_on(crate::js_runtime::evaluate_authorized(&source, &data, root.as_deref(), allowed, cancelled.clone(), Duration::from_secs(120)))
        .map_err(|_| if cancelled.load(Ordering::Acquire) { (5, "MCP 已由用户中断".into()) } else { (6, "MCP 原生运行失败或超时".into()) })
}
