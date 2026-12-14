//! 每次原生运行独占命令注册表；执行仍复用桌面 terminal::run_command。
use crate::{command_cancellation::CommandState, system_resources::ResourceState, workspace::WorkspaceState};
use crate::command_intent;
use serde_json::{json, Value};
use std::{sync::{Mutex, atomic::{AtomicU64, Ordering}}};
#[path = "index_queries.rs"]
mod index_queries;

static NEXT_COMMAND: AtomicU64 = AtomicU64::new(1);

pub(super) struct Commands {
    state: CommandState,
    resources: ResourceState,
    refactors: crate::refactor::RefactorState,
    lsp: crate::lsp::LspState,
    index: crate::indexer::IndexState,
    stopped: Mutex<bool>,
    allow_write: bool,
    sandboxed: bool,
}

impl Commands {
    pub fn tool_identity(&self, workspace: Option<&WorkspaceState>, args: &Value) -> Result<Value, String> {
        if *self.stopped.lock().map_err(|_| "命令宿主状态不可用")? { return Err("运行已停止，拒绝缓存身份请求".into()); }
        let workspace = workspace.ok_or("未授权任务工作区，拒绝缓存身份请求")?;
        let request = serde_json::from_value(args.get("request").cloned().ok_or("缺少缓存身份请求")?)
            .map_err(|_| "缓存身份请求协议无效")?;
        Ok(serde_json::to_value(crate::tool_identity::capture(workspace, &self.index, request)?).map_err(|error| error.to_string())?)
    }
    pub fn new(allow_write: bool, sandboxed: bool) -> Self {
        Self { state: CommandState::default(), resources: ResourceState::new(), refactors: Default::default(), lsp: Default::default(), index: Default::default(), stopped: Mutex::new(false), allow_write, sandboxed }
    }

    pub(super) fn resources(&self) -> &ResourceState {
        &self.resources
    }

    pub fn stop(&self) -> Result<(), String> {
        self.lsp.cancel();
        let mut stopped = self.stopped.lock().map_err(|_| "命令宿主状态不可用")?;
        *stopped = true;
        let commands = self.state.cancel_all();
        let refactors = self.refactors.stop();
        commands.and(refactors)
    }

    pub fn cancel(&self, args: &Value) -> Result<Value, String> {
        let id = args.get("commandId").and_then(Value::as_str).ok_or("commandId 必须是字符串")?;
        self.state.cancel(id)?;
        Ok(Value::Null)
    }

    pub fn language(&self, workspace: Option<&WorkspaceState>, command: &str, args: &Value) -> Result<Value, String> {
        if command == "lsp_disconnect_all" {
            crate::lsp::disconnect_all(&self.lsp)?;
            return Ok(Value::Null);
        }
        if !self.allow_write { return Err("当前原生运行只读，未授权启动语言服务器".into()); }
        // 现有 LSP 启动器不实施命令沙箱，不能静默绕过宿主选择。
        if self.sandboxed { return Err("语言服务器尚未支持原生命令沙箱，拒绝无沙箱启动".into()); }
        if *self.stopped.lock().map_err(|_| "命令宿主状态不可用")? {
            return Err("运行已停止，拒绝语言服务器请求".into());
        }
        let workspace = workspace.ok_or("未授权任务工作区，拒绝语言服务器请求")?;
        let request = args.get("request").cloned().ok_or("缺少语言服务器请求")?;
        if command == "lsp_diagnostics" {
            let request = serde_json::from_value(request).map_err(|_| "语言服务器请求类型无效")?;
            return Ok(json!(crate::lsp::diagnostics_in_workspace(workspace, &self.lsp, &self.resources, request)?));
        }
        let kind = match command {
            "lsp_definition" => crate::lsp::QueryKind::Definition,
            "lsp_references" => crate::lsp::QueryKind::References,
            _ => return Err("未知语言服务器命令".into()),
        };
        let request = serde_json::from_value(request).map_err(|_| "语言服务器请求类型无效")?;
        Ok(json!(crate::lsp::execute_query(workspace, &self.lsp, &self.resources, request, kind)?))
    }

    pub fn web_fetch(&self, args: &Value) -> Result<Value, String> {
        let url = args.get("url").and_then(Value::as_str).ok_or("url 必须是字符串")?;
        let id = args.get("requestId").and_then(Value::as_str).ok_or("requestId 必须是字符串")?;
        let ticket = {
            let stopped = self.stopped.lock().map_err(|_| "命令宿主状态不可用")?;
            if *stopped { return Err("运行已停止，拒绝网页请求".into()); }
            self.state.register(Some(id.to_string()))?
        };
        // 与桌面共用公开地址、DNS、重定向、体积限制；注册后可整体或单请求取消。
        let response = tauri::async_runtime::block_on(ticket.run(crate::web_fetch::fetch(url)))??;
        Ok(json!(response))
    }

    pub fn refactor(&self, workspace: Option<&WorkspaceState>, command: &str, args: &Value) -> Result<Value, String> {
        let workspace = workspace.ok_or("未授权任务工作区，拒绝重构")?;
        let root = super::argument(args, "workspacePath")?;
        let id = super::argument(args, "operationId")?;
        if command == "cancel_refactor" {
            return Ok(json!(crate::refactor::cancel_authorized(workspace, &self.refactors, root, id.into())?));
        }
        // 预览也会保存恢复元数据，因此整个重构入口要求宿主写授权。
        if !self.allow_write { return Err("当前原生运行只读，未授权重构".into()); }
        let request = serde_json::from_value::<crate::refactor::RefactorRequest>(args.get("request").cloned().ok_or("缺少重构请求")?)
            .map_err(|_| "重构请求类型无效")?;
        tauri::async_runtime::block_on(crate::refactor::execute_authorized(workspace,
            crate::indexer::IndexState::default(), &self.refactors, crate::refactor::AuthorizedOperation {
                workspace_path: root.into(), operation_id: id.into(), request,
                on_progress: Box::new(|_| Ok(())),
            }))
    }

    pub fn shell(&self, store: &crate::persistent_kv::PersistentKvStore, workspace: Option<&WorkspaceState>, command: &str, args: &Value) -> Result<Value, String> {
        if !self.allow_write { return Err("当前原生运行只读，未授权执行命令".into()); }
        let workspace = workspace.ok_or("未授权任务工作区，拒绝执行命令")?;
        if command == "discard_command" {
            command_intent::discard(workspace, super::argument(args, "ticket")?)?;
            return Ok(Value::Null);
        }
        if command == "prepare_command" {
            if *self.stopped.lock().map_err(|_| "命令宿主状态不可用")? { return Err("运行已停止，拒绝准备命令".into()); }
            let request = serde_json::from_value(args.get("request").cloned().ok_or("缺少命令请求")?).map_err(|_| "命令参数类型无效")?;
            return Ok(json!(command_intent::prepare(store, workspace, self.sandboxed, request)?));
        }
        let request = serde_json::from_value(args.clone()).map_err(|_| "命令参数类型无效")?;
        let prepared = super::argument(args, "commandTicket")?;
        let ticket = {
            let stopped = self.stopped.lock().map_err(|_| "命令宿主状态不可用")?;
            if *stopped { return Err("运行已停止，拒绝启动命令".into()); }
            let id = args.get("commandId").and_then(Value::as_str).map(str::to_owned);
            self.state.register(Some(id.unwrap_or_else(|| format!("native-{}", NEXT_COMMAND.fetch_add(1, Ordering::Relaxed)))))?
        };
        Ok(json!(command_intent::execute(store, workspace, &self.resources, self.sandboxed, request, prepared, &ticket.cancelled)?))
    }

    pub fn prepared_push(&self, store: &crate::persistent_kv::PersistentKvStore, workspace: Option<&WorkspaceState>, args: &Value) -> Result<Value,String> {
        if !self.allow_write {return Err("只读宿主禁止推送".into());}
        let workspace=workspace.ok_or("未授权推送工作区")?;
        let mode=args.get("executionMode").filter(|v|!v.is_null()).map(|v|serde_json::from_value(v.clone()).map_err(|_|"执行授权无效")).transpose()?;
        let root=args.get("workspacePath").filter(|v|!v.is_null()).map(|v|v.as_str().ok_or("工作区格式无效")).transpose()?;
        let prepared=args.get("ticket").and_then(Value::as_str).ok_or("缺少推送凭据")?;
        let ticket={
            let stopped=self.stopped.lock().map_err(|_|"命令宿主状态不可用")?;
            if *stopped {return Err("运行已停止，拒绝推送".into());}
            let id=args.get("commandId").and_then(Value::as_str).map(str::to_owned);
            self.state.register(id)?
        };
        let workspace=workspace.for_execution(mode);
        if let Err(error)=crate::git_tools::push_intent::guard_backend(store) {
            let _=crate::git_tools::push_intent::discard(&workspace,prepared);
            return Ok(json!(crate::git_tools::push_intent::not_started(error)));
        }
        Ok(json!(crate::git_tools::push_intent::execute(&workspace,&self.resources,mode,prepared,root,&ticket.cancelled,
            self.sandboxed&&workspace.commands_require_sandbox())))
    }

    /// 原生 Agent 的 Git 网络操作共用同一取消注册表与宿主写权限。
    pub fn git_remote(&self, workspace: Option<&WorkspaceState>, command: &str, args: &Value) -> Result<Value, String> {
        if !self.allow_write { return Err("当前原生运行只读，未授权下载代码".into()); }
        let workspace = workspace.ok_or("未授权任务工作区")?;
        let mode = args.get("executionMode").filter(|value| !value.is_null()).map(|value|
            serde_json::from_value(value.clone()).map_err(|_| "执行授权格式无效")).transpose()?;
        let workspace = workspace.for_execution(mode);
        let request = serde_json::from_value(args.get("request").cloned().ok_or("缺少 Git 请求")?)
            .map_err(|_| "Git 请求参数类型无效")?;
        let id = match args.get("commandId") {
            None | Some(Value::Null) => format!("git-{}", NEXT_COMMAND.fetch_add(1, Ordering::Relaxed)),
            Some(Value::String(value)) => value.clone(), _ => return Err("commandId 必须是字符串".into()),
        };
        let ticket = {
            let stopped = self.stopped.lock().map_err(|_| "命令宿主状态不可用")?;
            if *stopped { return Err("运行已停止，拒绝 Git 请求".into()); }
            self.state.register(Some(id))?
        };
        Ok(json!(crate::git_tools::remote::execute_with_sandbox(&workspace, &self.resources, request,
            command == "git_clone", &ticket.cancelled, self.sandboxed && workspace.commands_require_sandbox())))
    }
}

impl Drop for Commands {
    fn drop(&mut self) { let _ = self.stop(); }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn remote_git_obeys_host_scope_sandbox_and_stop_before_start() {
        let directory = tempfile::tempdir().unwrap();
        let workspace = WorkspaceState::new(directory.path().into());
        let input = json!({"request":{"repoPath":"new","url":"https://fixture.invalid/repo"},"commandId":"remote-fixture"});
        assert!(Commands::new(false, false).git_remote(Some(&workspace), "git_clone", &input).is_err());
        let sandbox = Commands::new(true, true);
        sandbox.cancel(&json!({"commandId":"remote-fixture"})).unwrap();
        let result = sandbox.git_remote(Some(&workspace), "git_clone", &input).unwrap();
        assert_eq!(result["success"], false); assert!(result["error"].as_str().unwrap().contains("取消"));
        let commands = Commands::new(true, false);
        assert!(commands.git_remote(None, "git_clone", &input).is_err());
        assert!(commands.git_remote(Some(&workspace), "git_clone", &json!({"request":{"repoPath":42}})).is_err());
        let mut readonly = input.clone(); readonly["executionMode"] = json!("plan");
        assert_eq!(commands.git_remote(Some(&workspace), "git_clone", &readonly).unwrap()["success"], false);
        commands.cancel(&json!({"commandId":"remote-fixture"})).unwrap();
        let response = commands.git_remote(Some(&workspace), "git_clone", &input).unwrap();
        assert_eq!(response["success"], false); assert!(response["error"].as_str().unwrap().contains("取消"));
        commands.stop().unwrap();
        assert!(commands.git_remote(Some(&workspace), "git_clone", &input).is_err());
        assert!(!directory.path().join("new").exists());
    }

    #[test]
    #[ignore = "真实 rust-analyzer 集成验收，需本机安装后显式运行"]
    fn quickjs_language_bridge_queries_real_server_and_rejects_escape() {
        let fixture = tempfile::tempdir().unwrap();
        let data = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        std::fs::create_dir(fixture.path().join("src")).unwrap();
        std::fs::write(fixture.path().join("Cargo.toml"),
            "[package]\nname=\"native-lsp-test\"\nversion=\"0.1.0\"\nedition=\"2021\"\n").unwrap();
        let source = "mod helper;\npub fn use_it() -> u32 { helper::target() }\n";
        std::fs::write(fixture.path().join("src/lib.rs"), source).unwrap();
        std::fs::write(fixture.path().join("src/helper.rs"), "pub fn target() -> u32 { 1 }\n").unwrap();
        let escaped = outside.path().join("outside.rs");
        std::fs::write(&escaped, "pub fn private() {}\n").unwrap();
        let request = json!({"server_id":"native-real-rust", "name":"Rust Analyzer",
            "command":"rust-analyzer", "args":[], "path":"src/lib.rs", "line":2,
            "column":source.lines().nth(1).unwrap().find("target").unwrap()+2,
            "workspace_path":fixture.path(), "include_declaration":true, "max_results":10});
        let script = format!(r#"(async()=>{{
            const request={request};
            let escapeDenied=false;
            try {{ await invoke('lsp_definition',{{request:{{...request,path:{escaped},command:'must-not-start'}}}}); }}
            catch(e) {{ escapeDenied=String(e).includes('工作区'); }}
            const locations=await invoke('lsp_definition',{{request}});
            await invoke('lsp_disconnect_all',{{}});
            return JSON.stringify({{escapeDenied,locations}});
        }})()"#, escaped=json!(escaped));
        // 此专项显式选择无沙箱策略；不伪装为沙箱可用性验证。
        let result = tauri::async_runtime::block_on(crate::js_runtime::evaluate_with_command_policy(
            &script, data.path(), Some(fixture.path()), true, false,
            std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false)),
            std::time::Duration::from_secs(80))).unwrap();
        assert_eq!(result["escapeDenied"], true);
        assert!(result["locations"].as_array().unwrap().iter().any(|item|
            item["relative_path"] == "src/helper.rs" && item["line"] == 1 && item["semantic"] == true));
    }

    #[test]
    fn language_bridge_preserves_host_authority_and_stop() {
        let args = json!({"request": {"command": "must-not-run"}});
        assert!(Commands::new(false, false).language(None, "lsp_definition", &args)
            .unwrap_err().contains("只读"));
        assert!(Commands::new(true, true).language(None, "lsp_definition", &args)
            .unwrap_err().contains("沙箱"));
        let host = Commands::new(true, false);
        assert!(host.language(None, "lsp_definition", &args).unwrap_err().contains("工作区"));
        host.stop().unwrap();
        assert!(host.language(None, "lsp_definition", &args).unwrap_err().contains("停止"));
        assert_eq!(host.language(None, "lsp_disconnect_all", &json!({})).unwrap(), Value::Null);
    }
}
