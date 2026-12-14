//! 原生 run 启动层：只负责宿主 I/O，Agent 编排仍来自内嵌 TypeScript。
use super::{HeadlessRequest, OutputFormat, SecretArgument};
use crate::js_runtime::{evaluate_with_graceful_cli_key, EventSink};
use serde_json::{json, Value};
use std::{io::Write, path::Path, sync::{Arc, atomic::{AtomicBool, Ordering}}, time::Duration};
use super::interrupt;

pub(super) fn run(request: &HeadlessRequest, workspace: &Path, api_key: Option<SecretArgument>) -> i32 {
    if api_key.is_some() { eprintln!("警告：--api-key 会暴露在 shell 历史和进程列表中，请优先使用环境变量或系统凭据库。"); }
    #[cfg(windows)]
    let interrupt = match interrupt::InterruptGuard::install() {
        Ok(value)=>value,
        Err(error)=>{ eprintln!("{error}"); return 6; }
    };
    #[cfg(windows)]
    let cancelled = interrupt.cancelled.clone();
    #[cfg(not(windows))]
    let cancelled = Arc::new(AtomicBool::new(false));
    let format = request.output_format;
    let sink: EventSink = Arc::new(move |raw| {
        if format == OutputFormat::StreamJson {
            let mut output=std::io::stdout().lock();
            output.write_all(raw.as_bytes()).and_then(|_|output.write_all(b"\n")).and_then(|_|output.flush()).map_err(|_|"标准输出不可用".to_string())?;
        } else {
            let event:Value=serde_json::from_str(raw).map_err(|_|"事件格式无效")?;
            if event["type"]=="notice" || event["type"]=="error" {
                let mut output=std::io::stderr().lock();
                writeln!(output,"{}",event["message"].as_str().unwrap_or("任务通知")).map_err(|_|"标准错误输出不可用")?;
            }
        }
        Ok(())
    });
    let result = (|| {
        let data=crate::workspace_lock::headless_app_data_dir()?;
        tauri::async_runtime::block_on(execute(request,workspace,&data,cancelled.clone(),sink.clone(),api_key.map(|value| value.0)))
    })();
    let result=match result {
        Ok(result)=>result,
        Err(error)=> {
            let code=if cancelled.load(Ordering::Acquire) {5} else {6};
            let result=json!({"success":false,"text":error,"exitCode":code,"payload":{"success":false,"error":error,"exitCode":code}});
            if format==OutputFormat::StreamJson {
                if sink(&json!({"type":"result","success":false,"text":error,"exitCode":code}).to_string()).is_err() { return 6; }
            }
            result
        }
    };
    let code=result["exitCode"].as_i64().filter(|v|(0..=6).contains(v)).unwrap_or(6) as i32;
    if format!=OutputFormat::StreamJson {
        let text=if format==OutputFormat::Json { serde_json::to_string(&result["payload"]).unwrap_or_default() }
            else { result["text"].as_str().unwrap_or("").to_owned() };
        if writeln!(std::io::stdout().lock(),"{text}").is_err() { return 6; }
    }
    code
}

async fn execute(request:&HeadlessRequest,workspace:&Path,data:&Path,cancelled:Arc<AtomicBool>,sink:EventSink,api_key:Option<String>)->Result<Value,String> {
    let payload=serde_json::to_string(request).map_err(|_|"无法序列化任务")?;
    // 双重 JSON 编码，不把用户提示词或路径直接插入 JS 语法。
    let encoded=serde_json::to_string(&payload).map_err(|_|"无法编码任务")?;
    let source=format!("(async()=>{{const controller=new AbortController();const poll=()=>{{if(__codeghostCancellationRequested())controller.abort(new DOMException('用户中断任务','AbortError'));}};poll();const timer=setInterval(poll,10);try{{return JSON.stringify(await CodeGhostCore.runNativeHeadless({encoded},{{sanitizeProviderErrors:true,signal:controller.signal,onEvent:event=>__codeghostEmitEvent(JSON.stringify(event))}}));}}finally{{clearInterval(timer);}}}})()");
    evaluate_with_graceful_cli_key(&source,data,Some(workspace),request.allow_write,crate::command_sandbox::probe().available,cancelled,Duration::from_secs(1800),Some(sink),api_key).await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn native_launch_without_model_uses_no_external_runtime() {
        let directory=tempfile::tempdir().unwrap();
        let request=HeadlessRequest {prompt:"引号\"与换行\n不应成为 JS".into(),workspace:directory.path().to_string_lossy().into(),output_format:OutputFormat::StreamJson,allow_write:false,model:None,max_rounds:Some(1)};
        let events=Arc::new(std::sync::Mutex::new(Vec::new()));
        let received=events.clone();
        let sink:EventSink=Arc::new(move |raw|{received.lock().unwrap().push(serde_json::from_str::<Value>(raw).unwrap());Ok(())});
        let result=tauri::async_runtime::block_on(execute(&request,directory.path(),&directory.path().join("data"),Arc::new(AtomicBool::new(false)),sink,None)).unwrap();
        assert_eq!(result["exitCode"],3);
        let events=events.lock().unwrap();
        assert_eq!(events.len(),1);
        assert_eq!(events[0]["type"],"result");
        assert_eq!(events[0]["exitCode"],3);
    }
}
