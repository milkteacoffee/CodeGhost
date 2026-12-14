//! 交互终端只处理输入/输出，逐轮调用共享 TS Agent 和 GUI 会话存储。
use std::{io::Write, sync::{Arc,Mutex,atomic::Ordering}, time::Duration};
use serde_json::{json,Value};
use super::input::{Reader,Input};
use crate::js_runtime::{EventSink,InputPoll,evaluate_interactive};

fn output(text:&str)->Result<(),String> {
    let safe:String=text.chars().filter(|c| !c.is_control() || *c=='\n' || *c=='\t').collect();
    let mut out=std::io::stdout().lock();
    out.write_all(safe.as_bytes()).and_then(|_|out.flush()).map_err(|_|"终端输出不可用".into())
}
pub fn run(args:&[String])->i32 {
    super::attach_parent_console();
    if args.len()==1 && matches!(args[0].as_str(),"--help"|"-h") {
        return if output("用法：codeghost chat [-w 目录] [--allow-write] [--session 会话ID]\n默认只读；写权限须显式开启，高风险工具用 y/n/a 确认。/help 列出共享命令，/exit 退出。Ctrl+C 停止当前任务，再按一次退出；输入新任务后重新计数。使用已配置模型，可能产生费用。\n").is_ok(){0}else{6};
    }
    match execute(args) {Ok(code)=>code,Err((code,error))=>{eprintln!("{error}");code}}
}
fn execute(args:&[String])->Result<i32,(i32,String)> {
    let mut workspace=None;let mut session=None::<String>;let mut allow=false;let mut i=0;
    while i<args.len() {
        match args[i].as_str() {
            "--allow-write" if !allow=>allow=true,
            "-w"|"--workspace" if workspace.is_none()=>{
                i+=1;workspace=Some(args.get(i).filter(|s|!s.trim().is_empty()&&!s.starts_with('-')).ok_or((2,"缺少工作区目录".into()))?.clone());
            },
            "--session" if session.is_none()=>{
                i+=1;session=Some(args.get(i).filter(|s|!s.trim().is_empty()&&!s.starts_with('-')&&s.len()<=256).ok_or((2,"缺少有效会话 ID".into()))?.clone());
            },
            _=>return Err((2,"chat 参数无效或重复".into())),
        }
        i+=1;
    }
    let root=super::resolve_workspace(&workspace).map_err(|e|(2,e))?;
    let data=crate::workspace_lock::headless_app_data_dir().map_err(|e|(6,e))?;
    let reader=Arc::new(Mutex::new(Reader::stdin().map_err(|e|(6,e))?));
    let guard=super::interrupt::InterruptGuard::install().map_err(|e|(6,e))?;
    let source_reader=reader.clone();
    let poll:InputPoll=Arc::new(move || {
        match source_reader.lock().map_err(|_|"输入锁不可用")?.poll()? {
            Input::Pending=>Ok(None),Input::Line(line)=>Ok(Some(line)),Input::End=>Err("标准输入已关闭".into()),
        }
    });
    let sink:EventSink=Arc::new(|raw|{
        let event:Value=serde_json::from_str(raw).map_err(|_|"运行事件格式无效")?;
        match event["type"].as_str() {
            Some("text")=>output(event["text"].as_str().unwrap_or("")),
            Some("approval")=>output(&format!("\n{}\n{}\n{}",event["summary"].as_str().unwrap_or("工具审批"),event["tool"],
                event["choices"].as_str().unwrap_or("[y 允许 / n 拒绝] > "))),
            Some("notice"|"error")=>output(&format!("\n{}\n",event["message"].as_str().unwrap_or("任务通知"))),
            Some("tool")=>output(&format!("\n工具 {}：{}\n",event["tool"].as_str().unwrap_or("未知"),if event["success"]==true{"成功"}else{"失败"})),
            _=>Ok(()),
        }
    });
    output("CodeGhost 交互会话。/help 查看命令，/exit 退出。\n> ").map_err(|e|(6,e))?;
    let mut noticed=false;
    loop {
        if guard.exit_requested.load(Ordering::Acquire) {return Ok(5);}
        if guard.cancelled.load(Ordering::Acquire)&&!noticed {
            reader.lock().map_err(|_|(6,"输入锁不可用".into()))?.clear_partial();
            output("\n任务已停止；再次 Ctrl+C 退出，或输入新任务继续。\n> ").map_err(|e|(6,e))?;noticed=true;
        }
        let line=match reader.lock().map_err(|_|(6,"输入锁不可用".into()))?.poll().map_err(|e|(6,e))? {
            Input::Pending=>{std::thread::sleep(Duration::from_millis(10));continue;},
            Input::End=>return Ok(0),Input::Line(line)=>line,
        };
        let line=line.trim();
        if line=="/exit" {return Ok(0);}
        if line.is_empty() {output("> ").map_err(|e|(6,e))?;continue;}
        guard.cancelled.store(false,Ordering::Release);noticed=false;
        let source=if line=="/help" {
            "(async()=>JSON.stringify({commands:await CodeGhostCore.nativeChatCommands()}))()".to_string()
        }else{
            let request=json!({"prompt":line,"workspace":root.to_string_lossy(),"allowWrite":allow,"outputFormat":"json"}).to_string();
            format!(r#"(async()=>{{
                const controller=new AbortController();const check=()=>{{if(__codeghostCancellationRequested())controller.abort(new DOMException('用户中断','AbortError'));}};
                check();const timer=setInterval(check,10);
                try{{return JSON.stringify(await CodeGhostCore.runNativeHeadless({request},{{sessionId:{session}??undefined,slashCommands:true,sanitizeProviderErrors:true,signal:controller.signal,
                    onEvent:event=>__codeghostEmitEvent(JSON.stringify(event)),
                    onApprovalRequest:request=>CodeGhostCore.terminalApproval(request,{{poll:__codeghostPollInput,signal:controller.signal,
                        prompt:(request,invalid)=>__codeghostEmitEvent(JSON.stringify(CodeGhostCore.terminalApprovalPrompt(request,invalid)))}})
                }}));}}finally{{clearInterval(timer);}}
            }})()"#,request=json!(request),session=json!(session))
        };
        let result=tauri::async_runtime::block_on(evaluate_interactive(&source,&data,Some(&root),allow,crate::command_sandbox::probe().available,
            guard.cancelled.clone(),Duration::from_secs(1800),Some(sink.clone()),poll.clone()));
        match result {
            Ok(value)=>{
                if let Some(id)=value["payload"]["session"]["id"].as_str(){session=Some(id.to_owned());}
                if let Some(commands)=value["commands"].as_array(){for command in commands {output(&format!("/{} — {}\n",command["name"].as_str().unwrap_or(""),command["description"].as_str().unwrap_or(""))).map_err(|e|(6,e))?;}}
                else if value["exitCode"]!=0 {output(&format!("\n{}\n",value["text"].as_str().unwrap_or("任务未完成"))).map_err(|e|(6,e))?;}
            },
            Err(_)=>{output(if guard.cancelled.load(Ordering::Acquire){"\n任务已中断。\n"}else{"\n交互运行失败，未确认任务完成。\n"}).map_err(|e|(6,e))?;},
        }
        if !guard.cancelled.load(Ordering::Acquire){output("\n> ").map_err(|e|(6,e))?;}
    }
}
