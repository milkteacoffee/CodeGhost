use crate::js_runtime::{evaluate_interactive_with_references, EventSink, InputPoll};
use super::ide_protocol::{IdeControl, IdeRequest, IdeInspectionRequest, PROTOCOL_VERSION, read_frame, read_inspection_frame};
use serde_json::{Value, json};
use std::{io::{BufReader, Write}, sync::{Arc, Mutex, atomic::{AtomicBool, Ordering}, mpsc}, time::Duration};
#[path = "cli_ide_workspace.rs"]
mod workspace_actions;

const HELLO_TIMEOUT: Duration = Duration::from_secs(15);
const RUN_TIMEOUT: Duration = Duration::from_secs(super::ide_protocol::MAX_RUN_SECONDS);

fn emit(value: &Value) -> Result<(), String> {
    let mut output = std::io::stdout().lock();
    writeln!(output, "{value}").and_then(|_| output.flush()).map_err(|_| "IDE 输出通道已关闭".into())
}

pub fn run(args: &[String]) -> i32 {
    if args == ["info"] { return if emit(&info()).is_ok() { 0 } else { 6 }; }
    if let Err(error) = register_runtime() { eprintln!("CodeGhost 程序定位登记：{error}"); }
    if args == ["inspect"] { return inspect(); }
    if args == ["inspect-stdio"] { return inspect_stdio(); }
    if args != ["--stdio"] { eprintln!("用法：codeghost ide --stdio（由 IDEA 插件调用）"); return 2; }
    match execute() {
        Ok(code) => code,
        Err(message) => {
            let _ = emit(&json!({"type":"result","success":false,"exitCode":6,"text":message}));
            6
        }
    }
}

fn inspect() -> i32 {
    let result = read_inspection_frame(&mut BufReader::new(std::io::stdin())).map_err(|_| "IDE 查询消息无法读取".to_string())
        .and_then(|raw| raw.ok_or("IDE 查询消息缺失".into())).and_then(|raw| inspect_request(&raw, false));
    let (code, response) = inspection_response(result);
    if emit(&response).is_err() { return 6; }
    code
}

/// 通道只由 IDE 子进程拥有，EOF 即退出；每个请求重建受限 JS 上下文，避免跨请求模型配置缓存。
fn inspect_stdio() -> i32 {
    if emit(&json!({"type":"inspection-ready","protocolVersion":PROTOCOL_VERSION})).is_err() { return 6; }
    let mut reader = BufReader::new(std::io::stdin());
    let mut bound_workspace = None;
    loop {
        let raw = match read_inspection_frame(&mut reader) { Ok(Some(raw)) => raw, Ok(None) => return 0, Err(_) => return 6 };
        let Ok(frame) = serde_json::from_str::<Value>(&raw) else { return 6; };
        let Some(id) = frame.get("id").and_then(Value::as_str).filter(|id| !id.is_empty() && id.len() <= 80
            && id.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')) else { return 6; };
        let Some(request) = frame.get("request") else { return 6; };
        let started = std::time::Instant::now();
        let result = IdeInspectionRequest::parse(&request.to_string()).and_then(|parsed| {
            let root = std::fs::canonicalize(&parsed.workspace).map_err(|_| "IDE 工作区不可读")?;
            if bound_workspace.as_ref().is_some_and(|bound| bound != &root) { return Err("IDE 查询不可跨工作区".into()); }
            bound_workspace = Some(root);
            inspect_request(&request.to_string(), true)
        });
        let (_, mut response) = inspection_response(result);
        response["id"] = json!(id); response["elapsedMs"] = json!(started.elapsed().as_millis());
        if emit(&response).is_err() { return 6; }
    }
}

fn inspect_request(raw: &str, persistent: bool) -> Result<Value, String> {
        let mut request = IdeInspectionRequest::parse(&raw)?;
        // 凭据只在显式设置操作的原生边界保存，不扩大共享 JS 运行器的凭据写权限。
        let mut credential = None;
        if let Some(payload) = request.payload.as_mut().and_then(Value::as_object_mut) {
            payload.remove("localAuth");
            if let Some(key) = payload.remove("apiKey") {
                let key = key.as_str().filter(|key| !key.is_empty() && key.len() <= 8192).ok_or("密钥格式无效")?;
                let id = payload.get("providerId").and_then(Value::as_str).ok_or("供应商缺失")?.to_string();
                if payload.get("action").and_then(Value::as_str) != Some("saveProvider") { return Err("凭据操作无效".into()); }
                if crate::model_catalog_transport::is_local_catalog_provider(&id) { payload.insert("localAuth".into(), json!(true)); }
                credential = Some((id, key.to_string()));
            }
        }
        let workspace = super::resolve_workspace(&Some(request.workspace.clone()))?;
        request.workspace = workspace.to_string_lossy().into_owned();
        if request.operation == "workspace" {
            if !persistent && request.payload.as_ref().is_some_and(|payload| payload["action"] == "externalAgent"
                && matches!(payload["request"]["command"].as_str(), Some("start" | "probe" | "status" | "stop"))) {
                return Err("官方 CLI 需要持久查询通道，请更新并重新识别 CodeGhost 运行程序".into());
            }
            if let Some(result) = request.payload.as_ref().and_then(|payload| workspace_actions::execute(&workspace, payload)) { return result; }
        }
        let data = crate::workspace_lock::headless_app_data_dir()?;
        let action = request.payload.as_ref().and_then(|payload| payload.get("action")).and_then(Value::as_str).unwrap_or("");
        let mut credential_removed = false;
        if let Some((preflight, provider_id)) = provider_deletion_preflight(&request)? {
            let source = format!("(async()=>JSON.stringify(await CodeGhostCore.nativeIdeInspect({})))()", preflight);
            let prepared = tauri::async_runtime::block_on(crate::js_runtime::evaluate_scoped(&source, &data, Some(&workspace),
                Arc::new(AtomicBool::new(false)), inspection_timeout("configuration", "prepareDeleteProvider")))?;
            validate_provider_deletion(&prepared, &provider_id)?;
            crate::secrets::delete_api_key(provider_id)?;
            credential_removed = true;
        }
        let source = format!("(async()=>JSON.stringify(await CodeGhostCore.nativeIdeInspect({},{})))()", json!(request), credential_removed);
        let locks = data.join("workspace-locks");
        let lease = if request.operation == "workspace" && action.starts_with("session") && !matches!(action, "sessionList" | "sessionExport" | "sessionPreview") {
            Some(crate::workspace_lock::acquire_native(&locks, &workspace.to_string_lossy(), false, None)?)
        } else { None };
        let timeout = inspection_timeout(&request.operation,action);
        let evaluated = tauri::async_runtime::block_on(crate::js_runtime::evaluate_scoped(&source, &data, Some(&workspace),
            Arc::new(AtomicBool::new(false)), timeout));
        if let Some(lease) = lease { crate::workspace_lock::release_in(&locks, &lease)?; }
        let mut result = evaluated?;
        if let Some((id, key)) = credential {
            crate::secrets::set_api_key(id.clone(), key)?;
            if let Some(providers) = result.get_mut("providers").and_then(Value::as_array_mut) {
                for provider in providers { if provider["id"] == id { provider["hasKey"] = json!(true); } }
            }
        }
        Ok(result)
}

/// 删除先经过共享配置修订与密钥分组检查，凭据副作用仅由原生入口执行。
fn provider_deletion_preflight(request: &IdeInspectionRequest) -> Result<Option<(Value, String)>, String> {
    if request.operation != "configuration" || request.payload.as_ref().and_then(|payload| payload.get("action"))
        .and_then(Value::as_str) != Some("deleteProvider") { return Ok(None); }
    let provider_id = request.payload.as_ref().and_then(|payload| payload.get("providerId")).and_then(Value::as_str)
        .filter(|id| id.starts_with("oneapi-") && id.len() > "oneapi-".len() && id.len() <= 256)
        .ok_or("只能删除自定义供应商配置")?.to_string();
    let mut preflight = json!(request);
    preflight["payload"]["action"] = json!("prepareDeleteProvider");
    Ok(Some((preflight, provider_id)))
}

/// 无有效的目标与修订回执时不得进入原生凭据删除。
fn validate_provider_deletion(prepared: &Value, provider_id: &str) -> Result<(), String> {
    if prepared["providerDeletion"]["providerId"].as_str() != Some(provider_id)
        || prepared["providerDeletion"]["revision"].as_str().is_none_or(str::is_empty) {
        return Err("供应商删除检查未通过".into());
    }
    Ok(())
}

#[cfg(test)]
mod provider_deletion_tests {
    use super::*;

    #[test]
    fn deletion_requires_configuration_target_and_preflight_receipt() {
        let request = serde_json::from_value::<IdeInspectionRequest>(json!({"operation":"configuration","workspace":"D:/fixture","protocolVersion":1,
            "payload":{"action":"deleteProvider","providerId":"oneapi-fixture","revision":"current"}})).unwrap();
        let (prepared, id) = provider_deletion_preflight(&request).unwrap().unwrap();
        assert_eq!(prepared["payload"]["action"], "prepareDeleteProvider");
        assert_eq!(prepared["payload"]["revision"], "current");
        assert!(validate_provider_deletion(&json!({"providerDeletion":{"providerId":id,"revision":"current"}}), &id).is_ok());
        for receipt in [json!({}), json!({"providerDeletion":{"providerId":"other","revision":"current"}}),
            json!({"providerDeletion":{"providerId":id,"revision":""}})] {
            assert!(validate_provider_deletion(&receipt, &id).is_err());
        }
    }

    #[test]
    fn read_and_invalid_targets_never_request_credential_deletion() {
        for provider in ["openai", "oneapi-", ""] {
            let request = serde_json::from_value::<IdeInspectionRequest>(json!({"operation":"configuration","workspace":"D:/fixture","protocolVersion":1,
                "payload":{"action":"deleteProvider","providerId":provider}})).unwrap();
            assert!(provider_deletion_preflight(&request).is_err());
        }
        let request = serde_json::from_value::<IdeInspectionRequest>(json!({"operation":"configuration","workspace":"D:/fixture","protocolVersion":1})).unwrap();
        assert!(provider_deletion_preflight(&request).unwrap().is_none());
    }
}

fn inspection_response(result: Result<Value, String>) -> (i32, Value) {
    match result {
        Ok(data) => (0, json!({"success":true,"protocolVersion":PROTOCOL_VERSION,"data":data})),
        Err(message) => {
            let failure = super::ide_protocol::inspection_error(&message);
            (6, json!({"success":false,"protocolVersion":PROTOCOL_VERSION,
                "error":failure["message"],"failure":failure}))
        },
    }
}

/// 只读查询保持短时限；首次明确修改旧历史可完成有备份、原子提交的分页迁移。
fn inspection_timeout(operation:&str,action:&str)->Duration{
    const READ_SECONDS:u64=15;
    const CATALOG_SECONDS:u64=30;
    const SESSION_WRITE_SECONDS:u64=60;
    let seconds=match (operation,action){
        ("configuration","discoverLocalModels"|"refreshModels")=>CATALOG_SECONDS,
        ("workspace","voiceInput"|"enhancePrompt")=>150,
        ("workspace","sessionRename"|"sessionMove"|"sessionPin"|"sessionArchive"|"sessionDelete"|"sessionFork")=>SESSION_WRITE_SECONDS,
        _=>READ_SECONDS,
    };
    Duration::from_secs(seconds)
}

#[cfg(test)]
mod inspection_budget_tests{
    #[test]
    fn only_explicit_writes_and_model_queries_receive_bounded_budgets(){
        for (operation,action,seconds) in [("sessions","",15),("history","",15),("sync","",15),
            ("workspace","sessionList",15),("workspace","sessionInfo",15),("workspace","sessionExport",15),
            ("workspace","sessionUnknown",15),("workspace","sessionRename",60),("workspace","sessionFork",60),
            ("configuration","refreshModels",30),("workspace","voiceInput",150),("workspace","enhancePrompt",150)]{
            assert_eq!(super::inspection_timeout(operation,action).as_secs(),seconds);
        }
    }
}

fn info() -> Value {
    let mut data = super::ide_protocol::runtime_info(option_env!("CODEGHOST_PRODUCT_VERSION").unwrap_or("development"));
    data["executable"] = json!(std::env::current_exe().ok());
    data["launcher"] = json!(std::env::var("CODEGHOST_PORTABLE_LAUNCHER").ok());
    data
}

/// 桌面和CLI只登记公开程序位置，IDE不需要依赖运行中的PC或扫描模型配置。
pub fn register_runtime() -> Result<(), String> {
    let root = crate::workspace_lock::headless_app_data_dir()?.parent().ok_or("运行程序目录无效")?.join("CodeGhost");
    std::fs::create_dir_all(&root).map_err(|_| "无法登记运行程序位置")?;
    let mut data = info();
    data["path"] = json!(std::env::var_os("CODEGHOST_PORTABLE_LAUNCHER").map(std::path::PathBuf::from)
        .or_else(|| std::env::current_exe().ok()));
    let mut temporary = tempfile::NamedTempFile::new_in(&root).map_err(|_| "无法登记运行程序位置")?;
    temporary.write_all(data.to_string().as_bytes()).map_err(|_| "无法登记运行程序位置")?;
    temporary.as_file().sync_all().map_err(|_| "无法保存运行程序位置")?;
    // GUI与CLI可能同时登记，只替换完整记录，不先删除另一个进程刚写入的入口。
    let target = root.join("ide-runtime.json");
    temporary.persist(&target).map_err(|_| "无法更新运行程序位置")?;
    Ok(())
}

fn execute() -> Result<i32, String> {
    let (sender, receiver) = mpsc::sync_channel::<Result<String, String>>(8);
    let cancelled = Arc::new(AtomicBool::new(false));
    let input_cancelled = cancelled.clone();
    std::thread::Builder::new().name("codeghost-ide-input".into()).spawn(move || {
        let mut reader = BufReader::new(std::io::stdin());
        let mut expected_id = None;
        loop {
            match read_frame(&mut reader) {
                Ok(Some(line)) => {
                    let validated = match expected_id.as_deref() {
                        Some(id) => IdeControl::parse(&line, id).map(|control| matches!(control, IdeControl::Cancel { .. })),
                        None => IdeRequest::parse(&line).map(|request| {
                            expected_id = Some(request.request_id);
                            false
                        }),
                    };
                    let cancel_frame = match validated {
                        Ok(value) => value,
                        Err(error) => { let _ = sender.try_send(Err(error)); break; }
                    };
                    if sender.try_send(Ok(line)).is_err() { break; }
                    if cancel_frame { input_cancelled.store(true, Ordering::Release); }
                }
                Ok(None) => { break; }
                Err(error) => { let _ = sender.try_send(Err(error.to_string())); break; }
            }
        }
        input_cancelled.store(true, Ordering::Release);
    }).map_err(|_| "无法启动 IDE 输入线程")?;
    emit(&json!({"type":"hello","protocolVersion":PROTOCOL_VERSION,"engine":"CodeGhost",
        "capabilities":["stream","session","approval","cancel","scoped-approval","slash-commands","agent-profiles","reasoning-control","attachments","model-route","plan-review","steering","autonomous-execution","reference-roots","interaction-modes","run-access","computer-use"]}))?;
    let raw = receiver.recv_timeout(HELLO_TIMEOUT).map_err(|_| "IDE 握手超时或输入已关闭")??;
    let mut request = IdeRequest::parse(&raw)?;
    let workspace = super::resolve_workspace(&Some(request.workspace.clone()))?;
    request.workspace = workspace.to_string_lossy().into_owned();
    let request_id = request.request_id.clone();
    let receiver = Arc::new(Mutex::new(receiver));
    let control_cancelled = cancelled.clone();
    let poll: InputPoll = Arc::new(move || {
        let received = receiver.lock().map_err(|_| "IDE 输入状态锁不可用")?.try_recv();
        match received {
            Ok(Ok(line)) => match IdeControl::parse(&line, &request_id)? {
                IdeControl::Cancel { .. } => { control_cancelled.store(true, Ordering::Release); Ok(None) }
                IdeControl::Approval { approval_id, decision, .. } => Ok(Some(json!({
                    "type":"approval","approvalId":approval_id,"decision":decision }).to_string())),
                IdeControl::Steer { text, .. } => Ok(Some(json!({"type":"steer","text":text}).to_string())),
                IdeControl::Plan { plan_id, decision, note, .. } => Ok(Some(json!({"type":"plan","planId":plan_id,"decision":decision,"note":note}).to_string())),
            },
            Ok(Err(error)) => Err(error),
            Err(mpsc::TryRecvError::Empty) => Ok(None),
            Err(mpsc::TryRecvError::Disconnected) => { control_cancelled.store(true, Ordering::Release); Ok(None) }
        }
    });
    let sink: EventSink = Arc::new(|raw| emit(&serde_json::from_str(raw).map_err(|_| "IDE 运行事件无效")?));
    let source = source(&request)?;
    let data = crate::workspace_lock::headless_app_data_dir()?;
    let result = tauri::async_runtime::block_on(evaluate_interactive_with_references(&source, &data, Some(&workspace),
        request.allow_write, request.command_sandboxed(crate::command_sandbox::probe().available), cancelled.clone(), RUN_TIMEOUT, Some(sink), poll, &request.reference_roots));
    match result {
        Ok(result) => Ok(result["exitCode"].as_i64().filter(|code| (0..=6).contains(code)).unwrap_or(6) as i32),
        Err(message) => {
            let code = if cancelled.load(Ordering::Acquire) { 5 } else { 6 };
            emit(&json!({"type":"result","success":false,"exitCode":code,"text":message}))?;
            Ok(code)
        }
    }
}

fn source(request: &IdeRequest) -> Result<String, String> {
    let mut attachments = Vec::new();
    let mut total_bytes = 0usize;
    for path in &request.attachment_paths {
        let attachment = crate::attachments::read_attachment_content(path.clone())?;
        let mut value = serde_json::to_value(attachment).map_err(|_| "附件无法编码")?;
        if let Some(preview) = request.attachment_previews.get(path) { value["preview"] = json!(preview); }
        total_bytes += value["content"].as_str().map_or(0, str::len);
        if total_bytes > 54 * 1024 * 1024 { return Err("附件总大小超过限制".into()); }
        attachments.push(value);
    }
    let attachments = serde_json::to_string(&attachments).map_err(|_| "附件无法编码")?;
    let raw = json!({"prompt":request.prompt,"workspace":request.workspace,"allowWrite":request.allow_write,"outputFormat":"json",
        "model":request.model,"interactionMode":request.interaction_mode}).to_string();
    let encoded = serde_json::to_string(&raw).map_err(|_| "IDE 任务无法编码")?;
    let session = json!(request.session_id);
    let permission = json!(request.permission_mode);
    let access_scope = json!(request.access_scope);
    let computer_target = json!(request.computer_target);
    let grants = json!(request.session_allowed_tools);
    let agent_profile = json!(request.agent_profile_id);
    let reasoning = json!(request.reasoning);
    let provider = json!(request.provider_id);
    let route_revision = json!(request.route_revision);
    Ok(format!(r#"(async()=>{{
        const controller=new AbortController();
        const check=()=>{{if(__codeghostCancellationRequested())controller.abort(new DOMException('IDE 已停止任务','AbortError'));}};
        check();const timer=setInterval(check,20);
        const heartbeat=setInterval(()=>__codeghostEmitEvent(JSON.stringify({{type:'heartbeat'}})),5000);
        try{{return JSON.stringify(await CodeGhostCore.runNativeIde({encoded},{{sessionId:{session}??undefined,
            permissionMode:{permission}??undefined,sessionAllowedTools:{grants},agentProfileId:{agent_profile}??undefined,
            accessScope:{access_scope}??undefined,computerTarget:{computer_target}??undefined,
            reasoning:{reasoning}??undefined,providerId:{provider}??undefined,routeRevision:{route_revision}??undefined,attachments:{attachments},
            signal:controller.signal,poll:__codeghostPollInput,emit:event=>__codeghostEmitEvent(JSON.stringify(event))}}));}}
        finally{{clearInterval(timer);clearInterval(heartbeat);}}
    }})()"#))
}
