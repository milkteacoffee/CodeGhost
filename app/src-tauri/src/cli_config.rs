use std::{io::Write, sync::{Arc, atomic::AtomicBool}, time::Duration};
use serde_json::json;

pub fn run(args: &[String]) -> i32 {
    super::attach_parent_console();
    if args.len() == 1 && matches!(args[0].as_str(), "--help" | "-h") {
        return if writeln!(std::io::stdout().lock(), "用法：codeghost config get <键> | set <键> <值>\n读写桌面普通偏好；布尔/数字/路径数组使用 JSON 值，其他字段使用字符串。禁止保存 API Key 或令牌。尚未保存的键返回 3。").is_ok() {0} else {6};
    }
    let valid = matches!(args.first().map(String::as_str), Some("get")) && args.len() == 2
        || matches!(args.first().map(String::as_str), Some("set")) && args.len() == 3;
    let result = if !valid {
        json!({"success":false,"exitCode":2,"error":"config 参数无效"})
    } else {
        let source = format!("(async()=>JSON.stringify(await CodeGhostCore.cliPreference({},{},{})))()", json!(args[0]), json!(args[1]), json!(args.get(2)));
        match crate::workspace_lock::headless_app_data_dir().and_then(|data|
            tauri::async_runtime::block_on(crate::js_runtime::evaluate_scoped(&source, &data, None, Arc::new(AtomicBool::new(false)), Duration::from_secs(15)))) {
            Ok(value) => value,
            Err(_) => json!({"success":false,"exitCode":6,"error":"配置存储读取或更新失败，未输出原始内容"}),
        }
    };
    let code = result["exitCode"].as_i64().filter(|value| [0,2,3,6].contains(value)).unwrap_or(6) as i32;
    if writeln!(std::io::stdout().lock(), "{result}").is_err() {return 6;}
    code
}
