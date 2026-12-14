use std::{io::Write, sync::atomic::Ordering, time::Duration};
#[cfg(not(windows))]
use std::sync::{Arc, atomic::AtomicBool};
use serde_json::json;

pub fn run(args:&[String])->i32 {
    super::attach_parent_console();
    if args.len()==1 && matches!(args[0].as_str(),"--help"|"-h") {
        return if writeln!(std::io::stdout().lock(),"用法：codeghost review [--staged] [-w <目录>]\n独立只读审查，使用已选模型，可能产生费用；默认整个工作区，--staged 仅暂存区。返回 JSON，完成不代表代码无问题，请核对 findings。").is_ok() {0}else{6};
    }
    #[cfg(windows)]
    let interrupt = match super::interrupt::InterruptGuard::install() {
        Ok(value) => value,
        Err(_) => { eprintln!("无法注册审查中断处理器"); return 6; }
    };
    #[cfg(windows)]
    let cancelled = interrupt.cancelled.clone();
    #[cfg(not(windows))]
    let cancelled = Arc::new(AtomicBool::new(false));
    let result=(||{
        let mut workspace=None;let mut staged=false;let mut index=0;
        while index<args.len() {
            match args[index].as_str() {
                "--staged" if !staged=>staged=true,
                "--workspace"|"-w" if workspace.is_none()=>{
                    index+=1;
                    let value=args.get(index).filter(|value|!value.trim().is_empty() && !value.starts_with('-')).ok_or((2,"工作区参数缺少有效目录".to_string()))?;
                    workspace=Some(value.clone());
                }
                _=>return Err((2,"review 参数无效或重复".into())),
            }
            index+=1;
        }
        let root=super::resolve_workspace(&workspace).map_err(|error|(2,error))?;
        let data=crate::workspace_lock::headless_app_data_dir().map_err(|error|(6,error))?;
        let source=format!("(async()=>JSON.stringify(await CodeGhostCore.nativeReview({},{})))()",json!(root.to_string_lossy()),staged);
        tauri::async_runtime::block_on(crate::js_runtime::evaluate_scoped(&source,&data,Some(&root),cancelled.clone(),Duration::from_secs(300))).map_err(|_| {
            if cancelled.load(Ordering::Acquire) { (5,"审查已由用户中断".into()) }
            else { (6,"审查运行失败或超时".into()) }
        })
    })();
    let value=match result { Ok(value)=>value, Err((code,error))=>json!({"success":false,"exitCode":code,"error":error}) };
    let code=value["exitCode"].as_i64().filter(|code|(0..=6).contains(code)).unwrap_or(6) as i32;
    if writeln!(std::io::stdout().lock(),"{value}").is_err() {return 6;}code
}
