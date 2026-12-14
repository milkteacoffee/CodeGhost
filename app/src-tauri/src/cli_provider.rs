use std::{io::Write, sync::{Arc, atomic::AtomicBool}, time::Duration};
use serde_json::json;

pub fn run(args: &[String]) -> i32 {
    super::attach_parent_console();
    if args.len() == 1 && matches!(args[0].as_str(), "--help" | "-h") {
        return if writeln!(std::io::stdout().lock(), "用法：codeghost provider list | test <id>\nlist 仅检查本地凭据存在性；test 使用该供应商第一个模型发送小额探测请求，可能产生费用，不执行项目工具，不自动切换供应商。").is_ok() {0} else {6};
    }
    let valid = matches!(args.first().map(String::as_str), Some("list")) && args.len() == 1
        || matches!(args.first().map(String::as_str), Some("test")) && args.len() == 2;
    let result = if !valid {
        json!({"success":false,"exitCode":2,"error":"provider 参数无效"})
    } else {
        let source = format!("(async()=>JSON.stringify(await CodeGhostCore.nativeProvider({},{})))()", json!(args[0]), json!(args.get(1)));
        match crate::workspace_lock::headless_app_data_dir().and_then(|data|
            tauri::async_runtime::block_on(crate::js_runtime::evaluate_scoped(&source, &data, None, Arc::new(AtomicBool::new(false)), Duration::from_secs(45)))) {
            Ok(value) => value,
            Err(_) => json!({"success":false,"exitCode":6,"error":"供应商管理执行失败，未输出原始配置"}),
        }
    };
    let code = result["exitCode"].as_i64().filter(|value| [0,2,3,4,6].contains(value)).unwrap_or(6) as i32;
    if writeln!(std::io::stdout().lock(), "{result}").is_err() {return 6;}
    code
}
