use std::{io::Write, sync::{Arc, atomic::AtomicBool}, time::Duration};
use serde_json::json;

fn parse(args: &[String]) -> Result<(u32, String, String), &'static str> {
    let (mut days, mut by, mut format) = (7, "purpose".to_owned(), "table".to_owned());
    let mut seen = std::collections::HashSet::new();
    let mut index = 0;
    while index < args.len() {
        let key = args[index].as_str();
        if !seen.insert(key) { return Err("参数重复"); }
        let value = args.get(index + 1).ok_or("参数缺少值")?;
        match key {
            "--days" if value.bytes().all(|c| c.is_ascii_digit()) => {
                days = value.parse().map_err(|_| "统计天数无效")?;
                if !(1..=60).contains(&days) { return Err("统计天数必须为 1–60"); }
            }
            "--by" if ["purpose", "model", "session"].contains(&value.as_str()) => by = value.clone(),
            "--format" if ["table", "json", "csv"].contains(&value.as_str()) => format = value.clone(),
            _ => return Err("未知参数或参数值"),
        }
        index += 2;
    }
    Ok((days, by, format))
}

pub fn run(args: &[String]) -> i32 {
    super::attach_parent_console();
    if args.len() == 1 && matches!(args[0].as_str(), "--help" | "-h") {
        return if writeln!(std::io::stdout().lock(), "用法：codeghost usage [--days 7] [--by purpose|model|session] [--format table|json|csv]\n只读取本地用量，不发送模型请求；供应商、模型与会话以报告内匿名编号显示。").is_ok() { 0 } else { 6 };
    }
    let (days, by, format) = match parse(args) { Ok(value) => value, Err(error) => { let _ = writeln!(std::io::stderr().lock(), "{error}"); return 2; } };
    let source = format!("(async()=>JSON.stringify(await CodeGhostCore.nativeUsage({days},{},{})))()", json!(by), json!(format));
    let result = crate::workspace_lock::headless_app_data_dir().and_then(|data|
        tauri::async_runtime::block_on(crate::js_runtime::evaluate_scoped(&source, &data, None,
            Arc::new(AtomicBool::new(false)), Duration::from_secs(15))));
    match result {
        Ok(value) => {
            let Some(output) = value["output"].as_str() else { return 6 };
            let code = value["exitCode"].as_i64().filter(|code| [0, 2].contains(code)).unwrap_or(6) as i32;
            if write!(std::io::stdout().lock(), "{output}").is_err() { return 6; }
            code
        }
        Err(_) => { let _ = writeln!(std::io::stderr().lock(), "用量读取失败，请检查本地存储；未将错误伪装成零用量"); 6 }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn usage_arguments_are_strict() {
        assert_eq!(parse(&[]).unwrap(), (7, "purpose".into(), "table".into()));
        let strings = |args: &[&str]| args.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert_eq!(parse(&strings(&["--by", "session", "--format", "csv", "--days", "60"])).unwrap(), (60, "session".into(), "csv".into()));
        for args in [vec!["--days", "0"], vec!["--days", "61"], vec!["--days", "-1"], vec!["--days"],
            vec!["--by", "x"], vec!["--format", "xml"], vec!["--days", "7", "--days", "8"], vec!["--allow-write", "true"]] {
            assert!(parse(&strings(&args)).is_err());
        }
    }
}
