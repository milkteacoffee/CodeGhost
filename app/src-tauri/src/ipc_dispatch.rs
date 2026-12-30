use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::{mpsc::{sync_channel, SyncSender}, Arc, Mutex, OnceLock};
use tauri::{ipc::{Invoke, InvokeBody}, Manager, Runtime};

type Job = Box<dyn FnOnce() + Send + 'static>;

struct WorkQueue { sender: SyncSender<Job> }

impl WorkQueue {
    fn new(name: &str, workers: usize, capacity: usize) -> Result<Self, String> {
        let (sender, receiver) = sync_channel::<Job>(capacity);
        let receiver = Arc::new(Mutex::new(receiver));
        for index in 0..workers {
            let receiver = receiver.clone();
            std::thread::Builder::new().name(format!("codeghost-{name}-{index}")).spawn(move || loop {
                let job = match receiver.lock() {
                    Ok(receiver) => receiver.recv(),
                    Err(_) => break,
                };
                match job {
                    Ok(job) => { let _ = catch_unwind(AssertUnwindSafe(job)); }
                    Err(_) => break,
                }
            }).map_err(|_| "无法启动原生后台操作线程".to_string())?;
        }
        Ok(Self { sender })
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Lane { Concurrent, Serial, Control }

fn lane(command: &str) -> Option<Lane> {
    match command {
        "logout_account" |
        "write_generated_video" |
        "create_checkpoint" |
        "restore_checkpoint" |
        "drop_checkpoint" |
        "write_file" |
        "write_binary_file" |
        "delete_file" | "remove_empty_dir" |
        "create_dir" |
        "replace_text" |
        "git_switch_branch" |
        "git_create_branch" |
        "git_delete_branch" |
        "git_accept_hunk" |
        "git_reject_hunk" |
        "git_create_worktree" |
        "git_remove_worktree" |
        "git_stage_file" |
        "git_discard_file" |
        "git_discard_unstaged_file" |
        "git_commit" |
        "git_push" |
        "execute_prepared_git_push" |
        "git_clone" |
        "git_pull" |
        "git_init" |
        "guarded_task_edit" |
        "set_api_key" |
        "delete_api_key" |
        "set_mcp_headers" |
        "delete_mcp_headers" |
        "set_mcp_oauth_credential" |
        "delete_mcp_oauth_credential" |
        "create_project_workspace" |
        "get_default_chat_workspace" |
        "set_workspace_root" |
        "begin_run_access" |
        "computer_capabilities" |
        "authorize_workspace" |
        "authorize_reference_workspace" |
        "revoke_reference_workspace" |
        "list_reference_workspaces" |
        "export_session_markdown" |
        "export_session_portable" |
        "export_mcp_audit" |
        "export_usage_report" |
        "persist_tool_output" |
        "export_support_diagnostics" |
        "start_process" |
        "prepare_file_action" |
        "discard_file_action" |
        "prepare_process_action" |
        "discard_process_action" |
        "process_write_stdin" |
        "resize_process" |
        "mcp_connect" |
        "mcp_call_tool" |
        "mcp_prepare_call" |
        "mcp_discard_call" |
        "mcp_read_resource" |
        "mcp_get_prompt" |
        "start_mcp_oauth_callback" => Some(Lane::Serial),
        "stop_process" |
        "finish_voice_input" |
        "revoke_run_access" |
        "run_access_active" |
        "abort_http_provider_fetch" |
        "mcp_disconnect" |
        "lsp_disconnect_all" => Some(Lane::Control),
        "open_external_https_url" |
        "open_local_preview_url" |
        "open_account_login" |
        "open_account_home" |
        "read_attachment" |
        "read_workspace_attachment" |
        "read_generated_video_preview" |
        "get_task_changes" |
        "read_file_page" |
        "read_task_file_page" |
        "list_checkpoints" |
        "capture_directory_snapshot" |
        "read_file" |
        "list_dir" |
        "path_exists" |
        "get_runtime_environment" |
        "command_exists" |
        "shell_backend_status" | "shell_runtime_environment" |
        "inspect_container_operation" |
        "lsp_runtime" |
        "get_cwd" |
        "git_status" |
        "prepare_git_push" | "discard_git_push" |
        "prepare_command" | "discard_command" |
        "git_list_commits" |
        "git_list_branches" |
        "git_diff_hunks" |
        "git_list_files" |
        "git_list_worktrees" |
        "git_diff" |
        "capture_task_snapshot" |
        "verify_task_snapshot" |
        "app_info" |
        "lsp_definition" |
        "lsp_references" |
        "lsp_diagnostics" |
        "mcp_list_tools" |
        "mcp_list_servers" |
        "mcp_list_resources" |
        "mcp_list_prompts" |
        "process_status" |
        "process_status_summaries" |
        "discard_model_credential" |
        "get_api_key" |
        "list_configured_providers" |
        "get_mcp_headers" |
        "get_mcp_oauth_credential" |
        "read_session_markdown" |
        "read_session_file" |
        "capture_tool_identity" |
        "read_tool_output" |
        "get_workspace_info" |
        "read_skill_resource" |
        "read_project_instructions" |
        "read_project_conventions" |
        "read_scoped_project_instructions" |
        "list_project_skills" |
        "read_project_skill" |
        "workspace_lock_acquire" |
        "workspace_lock_release" => Some(Lane::Concurrent),
        _ => None,
    }
}

fn queue(lane: Lane) -> Result<&'static WorkQueue, &'static str> {
    static CONCURRENT: OnceLock<Result<WorkQueue, String>> = OnceLock::new();
    static SERIAL: OnceLock<Result<WorkQueue, String>> = OnceLock::new();
    static CONTROL: OnceLock<Result<WorkQueue, String>> = OnceLock::new();
    let result = match lane {
        Lane::Concurrent => CONCURRENT.get_or_init(|| WorkQueue::new("read", 3, 32)),
        Lane::Serial => SERIAL.get_or_init(|| WorkQueue::new("write", 1, 16)),
        Lane::Control => CONTROL.get_or_init(|| WorkQueue::new("control", 1, 8)),
    };
    result.as_ref().map_err(|_| "NATIVE_WORKER_UNAVAILABLE: 原生后台线程不可用，请重启应用")
}

pub(crate) fn dispatch<RuntimeType: Runtime>(invoke: Invoke<RuntimeType>, handler: fn(Invoke<RuntimeType>) -> bool) -> bool {
    let Some(lane) = lane(invoke.message.command()) else { return handler(invoke); };
    let resolver = invoke.resolver.clone();
    let operation = match invoke.message.payload() {
        InvokeBody::Json(value) => value.get("__codeghostOperationId"),
        _ => None,
    };
    let ticket = if let Some(operation) = operation {
        let Some(id) = operation.as_str() else { resolver.reject("无效的原生操作取消标识"); return true; };
        let Some(state) = invoke.message.webview_ref().try_state::<crate::command_cancellation::CommandState>()
            else { resolver.reject("原生操作取消状态不可用"); return true; };
        match state.register(Some(id.to_string())) {
            Ok(ticket) => Some(ticket),
            Err(error) => { resolver.reject(error); return true; }
        }
    } else { None };
    let queue = match queue(lane) {
        Ok(queue) => queue,
        Err(error) => { resolver.reject(error); return true; }
    };
    let failure = resolver.clone();
    let job: Job = Box::new(move || {
        if ticket.as_ref().is_some_and(|ticket| ticket.cancelled.load(std::sync::atomic::Ordering::Acquire)) {
            failure.reject("Request cancelled: 排队原生操作未执行");
            return;
        }
        if crate::file_intent::protected(invoke.message.command()) {
            let InvokeBody::Json(args)=invoke.message.payload() else {failure.reject("文件操作需要结构化参数");return;};
            let Some(ws)=invoke.message.webview_ref().try_state::<crate::workspace::WorkspaceState>() else {
                failure.reject("缺少文件授权上下文");return;
            };
            if let Err(error)=crate::file_intent::consume(&ws,invoke.message.command(),args){
                failure.reject(error);return;
            }
        }
        if catch_unwind(AssertUnwindSafe(|| handler(invoke))).is_err() {
            failure.reject("NATIVE_OPERATION_FAILED: 原生操作异常，未自动重试，请检查执行记录");
        }
    });
    if queue.sender.try_send(job).is_err() {
        resolver.reject("NATIVE_QUEUE_BUSY: 原生操作队列已满，本次操作未执行，请稍后重试");
    }
    true
}

#[cfg(test)]
mod tests;
