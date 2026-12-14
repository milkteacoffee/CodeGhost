use std::{io::Write, sync::{Arc,atomic::AtomicBool}, time::Duration};
use serde_json::json;

pub fn run(args:&[String])->i32 {
    super::attach_parent_console();
    if args.len()==1 && matches!(args[0].as_str(),"--help"|"-h") {
        return if writeln!(std::io::stdout().lock(),"用法：codeghost doctor [-w <目录>] [--allow-write]\n检查本地配置、凭据存在性和白名单，不发模型请求；--allow-write 只检查写模式配置，不修改项目文件或执行命令。缺配置返回 3。").is_ok() {0}else{6};
    }
    let result=(||{
        let mut workspace=None;let mut allow_write=false;let mut index=0;
        while index<args.len() {
            match args[index].as_str() {
                "--allow-write" if !allow_write=>allow_write=true,
                "--workspace"|"-w" if workspace.is_none()=>{
                    index+=1;
                    let value=args.get(index).filter(|value|!value.trim().is_empty() && !value.starts_with("--")).ok_or((2,"工作区参数缺少有效目录".to_string()))?;
                    workspace=Some(value.clone());
                }
                _=>return Err((2,"doctor 参数无效或重复".into())),
            }
            index+=1;
        }
        let root=super::resolve_workspace(&workspace).map_err(|error|(2,error))?;
        let data=crate::workspace_lock::headless_app_data_dir().map_err(|error|(6,error))?;
        let source=format!("(async()=>JSON.stringify(await CodeGhostCore.nativeDoctor({},{})))()",json!(root.to_string_lossy()),allow_write);
        tauri::async_runtime::block_on(crate::js_runtime::evaluate_scoped(&source,&data,Some(&root),Arc::new(AtomicBool::new(false)),Duration::from_secs(15))).map_err(|error|(6,error))
    })();
    let (code,value)=match result {
        Ok(data)=>{ let code=data["exitCode"].as_i64().filter(|code|[0,3].contains(code)).unwrap_or(6) as i32;
            (code,json!({"success":code==0,"exitCode":code,"data":data})) },
        Err((code,error))=>(code,json!({"success":false,"exitCode":code,"error":error})),
    };
    if writeln!(std::io::stdout().lock(),"{value}").is_err() {return 6;}code
}
