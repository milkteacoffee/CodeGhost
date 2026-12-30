//! 原生命令行的共享 JS 宿主；接入完成前由显式 feature 验证，不替换现有 CLI。
mod crypto;
#[cfg(test)]
#[path = "js_runtime/crypto_tests.rs"]
mod crypto_tests;
mod commands;
mod mcp;
mod credentials;
mod leases;
mod encoding;
mod http;
mod timers;
#[cfg(test)]
mod session_tests;
#[cfg(test)]
mod project_reliability_tests;
#[cfg(test)]
mod plan_safety_tests;
#[cfg(test)]
mod directory_cache_tests;
#[cfg(test)]
mod index_cache_tests;
#[cfg(test)]
mod git_cache_tests;
use crate::persistent_kv::PersistentKvStore;
use crate::workspace::WorkspaceState;
use rquickjs::{function::Async, AsyncContext, AsyncRuntime, Function, Promise};
use serde_json::{json, Value};
use std::{
    path::Path,
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};

struct ActiveOperation(Arc<AtomicUsize>);
// 工作线程也持有 Commands 的 Arc，不能依赖最后一个 Arc 的 Drop 来停止进程。
// 此守卫只属于运行 future，外部直接丢弃 future 时仍会发出停止请求。
struct RuntimeCommandGuard {
    commands: Arc<commands::Commands>,
    stopped: Arc<AtomicBool>,
}
impl Drop for RuntimeCommandGuard {
    fn drop(&mut self) {
        self.stopped.store(true, Ordering::Release);
        let _ = self.commands.stop();
    }
}
impl Drop for ActiveOperation {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::AcqRel);
    }
}

fn argument<'a>(args: &'a Value, key: &str) -> Result<&'a str, String> {
    args.get(key)
        .and_then(Value::as_str)
        .ok_or_else(|| format!("命令参数 {key} 必须是字符串"))
}

fn optional_text_argument(args: &Value, key: &str) -> Result<Option<String>, String> {
    match args.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(value)) if value.len()<=128 => Ok(Some(value.clone())),
        _ => Err(format!("{key}必须是有界字符串")),
    }
}

fn nullable<'a>(args: &'a Value, key: &str) -> Result<Option<&'a str>, String> {
    match args.get(key) {
        Some(Value::Null) => Ok(None),
        Some(Value::String(value)) => Ok(Some(value)),
        _ => Err(format!("命令参数 {key} 必须是字符串或 null")),
    }
}

fn is_isolation_discard(command: &str, raw: &str) -> bool {
    if command != "refactor_operation" || raw.len() > 16 * 1024 * 1024 { return false; }
    let Ok(args) = serde_json::from_str::<Value>(raw) else { return false; };
    args.get("request").is_some_and(|request| matches!(
        serde_json::from_value::<crate::refactor::RefactorRequest>(request.clone()),
        Ok(crate::refactor::RefactorRequest::FinishIsolation { commit: false, .. } | crate::refactor::RefactorRequest::RetainIsolation { .. } | crate::refactor::RefactorRequest::RollbackIsolationIntegration { .. })
    ))
}

#[cfg(test)]
#[path = "js_runtime/push_intent_tests.rs"]
mod push_intent_tests;

fn dispatch(store: &PersistentKvStore, workspace: Option<&WorkspaceState>, leases: &leases::Leases, allow_write: bool, credential: Option<&(String, String)>, resources: &crate::system_resources::ResourceState, command: &str, raw: &str) -> Result<Value, String> {
    if raw.len() > 16 * 1024 * 1024 {
        return Err("命令参数超过安全上限".into());
    }
    let mut args: Value = serde_json::from_str(raw).map_err(|_| "命令参数不是有效 JSON")?;
    if !args.is_object() {
        return Err("命令参数必须是对象".into());
    }
    crate::container_journal::guard_runtime_storage(command, &args)?;
    crate::external_usage_store::protects(command, &args)?;
    let resolve_key = |id: &str| credentials::resolve(id, credential.filter(|(provider, _)| provider == id).map(|(_, key)| key.as_str()));
    if command=="prepare_file_action" || command=="discard_file_action" || crate::file_intent::protected(command) {
        let ws=workspace.ok_or("未授权任务工作区")?;
        if command=="discard_file_action" {
            crate::file_intent::discard(ws,argument(&args,"ticket")?)?;
            return Ok(Value::Null);
        }
        if !allow_write{return Err("当前原生运行只读，未授权写入".into());}
        if command=="prepare_file_action" {
            return Ok(json!(crate::file_intent::issue(ws,argument(&args,"operation")?,&args["parameters"])?));
        }
        crate::file_intent::consume(ws,command,&args)?;
        args.as_object_mut().unwrap().remove("fileTicket");
    }
    if command == "begin_run_access" {
        let request: crate::run_access::RunAccessRequest = serde_json::from_value(args["request"].clone()).map_err(|_| "任务访问请求无效")?;
        if !allow_write && (!request.read_only || request.computer || request.access_scope != "project") { return Err("只读宿主不能签发写入或整机访问授权".into()); }
        crate::run_access::check_computer_preferences(store, &request)?;
        return Ok(json!(workspace.ok_or("未授权任务工作区")?.begin_run_access(&request)?));
    }
    if command == "authorize_session_project" {
        let id = argument(&args, "sessionId")?;
        let working = argument(&args, "workspacePath")?;
        let project = argument(&args, "projectRootPath")?;
        let workspace = workspace.ok_or("未授权任务工作区")?;
        workspace.root_for(Some(working))?;
        let raw = store.get("codeghost.sessions")?.ok_or("共享会话不存在")?;
        let saved: Value = serde_json::from_str(&raw).map_err(|_| "共享会话格式无效")?;
        let sessions = saved["work"].as_array().ok_or("共享会话列表无效")?;
        let matches: Vec<_> = sessions.iter().filter(|item| item["id"] == id).collect();
        if matches.len() != 1 || matches[0]["archivedAt"].as_str().is_some_and(|value| !value.is_empty())
            || !crate::history_catalog::same_project(matches[0], working)
            || !crate::history_catalog::same_project(matches[0], project) {
            return Err("本轮目录不属于已保存会话的项目，未扩大授权".into());
        }
        let canonical = workspace.authorize_root(project)?;
        return Ok(json!(canonical.to_string_lossy()));
    }
    if command == "revoke_run_access" {
        workspace.ok_or("未授权任务工作区")?.revoke_run_access(argument(&args, "grant")?)?;
        return Ok(Value::Null);
    }
    if command == "run_access_active" {
        return Ok(json!(workspace.ok_or("未授权执行宿主")?.run_access_active(argument(&args, "grant")?)));
    }
    let scoped = if let Some(mode) = args.get("executionMode").filter(|value| !value.is_null()) {
        let mode = serde_json::from_value(mode.clone()).map_err(|_| "执行授权格式无效")?;
        workspace.map(|workspace| workspace.for_execution(Some(mode)))
    } else { None };
    let workspace = scoped.as_ref().or(workspace);
    match command {
        "computer_capabilities" => Ok(json!(workspace.ok_or("未授权执行宿主")?.computer_inventory()?)),
        "computer_operation" => {
            if !allow_write { return Err("只读宿主不能操作电脑".into()); }
            let mode = serde_json::from_value(args["executionMode"].clone()).map_err(|_| "电脑访问授权无效")?;
            let request = serde_json::from_value(args["request"].clone()).map_err(|_| "电脑操作参数无效")?;
            Ok(json!(crate::computer::operate(workspace.ok_or("未授权执行宿主")?, Some(mode), request)?))
        }
        "discover_model_catalog" => {
            let provider = argument(&args, "providerId")?;
            // 显式刷新复用桌面目录校验；本地回环限制、鉴权及安全传输仍由统一入口执行。
            let headers = serde_json::from_value(args["headers"].clone()).map_err(|_| "模型目录请求头格式无效")?;
            Ok(json!(tauri::async_runtime::block_on(crate::workspace::discover_model_catalog(
                provider.into(), argument(&args, "apiKey")?.into(), Some(argument(&args, "baseUrl")?.into()),
                Some(headers), None,
            ))?))
        }
        "persist_tool_output" => Ok(json!(crate::tool_output::persist_in_app_data(store.app_data_root(), argument(&args,"id")?, argument(&args,"content")?)?)),
        "read_tool_output" => {
            let offset = match args.get("offset") {
                None | Some(Value::Null) => None,
                Some(value) => Some(value.as_u64().and_then(|v| usize::try_from(v).ok()).ok_or("offset 必须是非负整数")?),
            };
            Ok(json!(crate::tool_output::read_in_app_data(store.app_data_root(), argument(&args,"id")?, offset)?))
        }
        "command_exists" => Ok(json!(crate::shell_backend::command_exists_in(store, argument(&args,"cmd")?.into())?)),
        "workspace_code_version" => Ok(json!(crate::workspace_version::version_in_workspace(
            workspace.ok_or("未授权任务工作区，拒绝读取代码版本")?, argument(&args, "workspacePath")?,
        )?)),
        "detect_toolchains" => Ok(json!(crate::verification::detect_toolchains_inner(resources))),
        "discover_local_components" => Ok(json!(crate::local_components::discover_local_components_in_workspace(
            workspace, nullable(&args, "workspacePath")?.map(str::to_string))?)),
        "discover_project_checks" | "discover_project_check_report" => {
            let workspace = workspace.ok_or("未授权任务工作区，拒绝验证命令发现")?;
            let root = match args.get("workspacePath") {
                None | Some(Value::Null) => None,
                Some(Value::String(value)) => Some(value.clone()),
                _ => return Err("workspacePath 必须是字符串".into()),
            };
            let changed = match args.get("changedFiles") {
                None | Some(Value::Null) => None,
                Some(value) => Some(serde_json::from_value::<Vec<String>>(value.clone()).map_err(|_| "changedFiles 必须是字符串数组")?),
            };
            if command == "discover_project_check_report" {
                Ok(json!(crate::verification::discover_project_check_report_in_workspace(workspace, changed, root, resources)?))
            } else {
                Ok(json!(crate::verification::discover_project_checks_in_workspace(workspace, changed, root, resources)?))
            }
        }
        "read_project_conventions" => {
            let previous = serde_json::from_value(args.get_mut("previous").map(Value::take).unwrap_or_default())
                .map_err(|_| "项目规范索引版本参数无效")?;
            Ok(json!(crate::project_conventions::scan(
                workspace.ok_or("未授权任务工作区，拒绝规范访问")?,
                argument(&args, "workspacePath")?, previous,
            )?))
        }
        "read_project_instructions" | "read_scoped_project_instructions" => {
            let workspace = workspace.ok_or("未授权任务工作区，拒绝规则访问")?;
            let root = match args.get("workspacePath") {
                None | Some(Value::Null) => None,
                Some(Value::String(value)) => Some(value.clone()),
                _ => return Err("workspacePath 必须是字符串".into()),
            };
            if command == "read_project_instructions" {
                Ok(json!(crate::workspace::read_project_instructions_in_workspace(workspace, root)?))
            } else {
                Ok(json!(crate::workspace::read_scoped_project_instructions_in_workspace(workspace, argument(&args,"targetPath")?.into(), root)?))
            }
        }
        "list_project_skills" | "read_project_skill" | "read_skill_resource" => {
            let workspace = workspace.ok_or("未授权任务工作区，拒绝技能访问")?;
            let root = match args.get("workspacePath") {
                None | Some(Value::Null) => None,
                Some(Value::String(value)) => Some(value.clone()),
                _ => return Err("workspacePath 必须是字符串".into()),
            };
            match command {
                "list_project_skills" => Ok(json!(crate::workspace::list_project_skills_in_workspace(workspace, root)?)),
                "read_project_skill" => Ok(json!(crate::workspace::read_project_skill_in_workspace(workspace, argument(&args,"name")?.into(), root)?)),
                _ => Ok(json!(crate::workspace::read_skill_resource_in_workspace(workspace, argument(&args,"name")?.into(), argument(&args,"resource")?.into(), root)?)),
            }
        }
        "list_project_files" => {
            let workspace = workspace.ok_or("未授权任务工作区，拒绝项目清单")?;
            let root = workspace.root_for(Some(argument(&args, "workspacePath")?))?;
            let offset = args.get("offset").and_then(Value::as_u64).and_then(|value| usize::try_from(value).ok()).ok_or("offset必须是非负整数")?;
            let limit = args.get("limit").and_then(Value::as_u64).and_then(|value| usize::try_from(value).ok()).ok_or("limit必须是整数")?;
            let snapshot = match args.get("snapshot") { None | Some(Value::Null) => None, Some(Value::String(value)) => Some(value.as_str()), _ => return Err("snapshot必须是字符串".into()) };
            Ok(json!(crate::project_files::project_files(&root, offset, limit, snapshot)?))
        }
        "search_files" => {
            let workspace = workspace.ok_or("未授权任务工作区，拒绝文件搜索")?;
            let root = workspace.root_for(Some(argument(&args,"workspacePath")?))?;
            let limit = match args.get("maxResults") {
                None | Some(Value::Null) => 50,
                Some(value) => value.as_u64().and_then(|v| usize::try_from(v).ok()).ok_or("maxResults 必须是非负整数")?,
            };
            Ok(json!(crate::indexer::search_files(&root.to_string_lossy(), argument(&args,"query")?, limit)?))
        }
        "knowledge_operation" => {
            let workspace = workspace.ok_or("未授权任务工作区，拒绝知识访问")?;
            let request = serde_json::from_value::<crate::knowledge::Request>(args.get("request").cloned().ok_or("缺少知识请求")?)
                .map_err(|error| format!("无效知识请求：{error}"))?;
            crate::knowledge::execute(workspace, argument(&args, "workspacePath")?, request, false)
        }
        "get_mcp_headers" => Ok(json!(crate::secrets::get_mcp_headers(argument(&args, "serverId")?.into())?)),
        "get_task_changes" => {
            let workspace = workspace.ok_or("未授权任务工作区，拒绝比较改动")?;
            Ok(json!(crate::checkpoint::task_changes_at(workspace, argument(&args, "workspacePath")?,
                Some(argument(&args, "runId")?))?))
        }
        "read_file_page" => {
            let workspace = workspace.ok_or("未授权任务工作区，拒绝文件预览")?;
            let request = serde_json::from_value(args.get("request").cloned().ok_or("缺少分页参数")?)
                .map_err(|_| "分页参数无效")?;
            Ok(json!(crate::text_file_page::workspace_page(workspace, argument(&args, "workspacePath")?, argument(&args, "path")?, &request)?))
        }
        "read_task_file_page" => {
            let workspace = workspace.ok_or("未授权任务工作区，拒绝文件预览")?;
            Ok(json!(crate::checkpoint::page::page_at(workspace, argument(&args, "workspacePath")?, args.get("request").ok_or("缺少分页参数")?)?))
        }
        "get_mcp_oauth_credential" => Ok(json!(crate::secrets::get_mcp_oauth_credential(argument(&args, "serverId")?.into())?)),
        "set_mcp_oauth_credential" => {
            if !allow_write { return Err("当前原生运行只读，未授权更新 MCP OAuth 凭据".into()); }
            crate::secrets::set_mcp_oauth_credential(argument(&args, "serverId")?.into(), argument(&args, "credential")?.into())?;
            Ok(Value::Null)
        }
        "create_checkpoint" | "list_checkpoints" | "restore_checkpoint" | "drop_checkpoint" => {
            if command != "list_checkpoints" && !allow_write {
                return Err("当前原生运行只读，未授权修改检查点或恢复文件".into());
            }
            let workspace = workspace.ok_or("未授权任务工作区，拒绝检查点访问")?;
            let optional = |key: &str| -> Result<Option<&str>, String> {
                match args.get(key) {
                    None | Some(Value::Null) => Ok(None),
                    Some(Value::String(value)) => Ok(Some(value)),
                    _ => Err(format!("{key} 必须是字符串")),
                }
            };
            let paths = |key: &str| -> Result<Vec<String>, String> {
                let values = args.get(key).and_then(Value::as_array).ok_or_else(|| format!("{key} 必须是数组"))?;
                if values.len() > 200 { return Err("检查点文件数不能超过 200 个".into()); }
                values.iter().map(|value| value.as_str().map(str::to_owned).ok_or_else(|| format!("{key} 中的路径必须是字符串"))).collect()
            };
            let root = optional("workspacePath")?;
            match command {
                "list_checkpoints" => Ok(json!(crate::checkpoint::list_at(workspace, root)?)),
                "create_checkpoint" => Ok(json!(crate::checkpoint::create_at(workspace, root, argument(&args,"runId")?, optional("label")?.map(str::to_owned), paths("paths")?)?)),
                "restore_checkpoint" => {
                    let only = match args.get("only") { None | Some(Value::Null) => None, _ => Some(paths("only")?) };
                    Ok(json!(crate::checkpoint::restore_at(workspace, root, argument(&args,"runId")?, only)?))
                }
                _ => Ok(json!(crate::checkpoint::drop_at(workspace, root, argument(&args,"runId")?)?)),
            }
        }
        "capture_directory_snapshot" | "capture_task_snapshot" | "verify_task_snapshot" | "guarded_task_edit" =>
            crate::task_safety_bridge::dispatch(workspace, allow_write, command, args),
        "workspace_lock_acquire" => {
            let workspace = workspace.ok_or("未授权任务工作区")?;
            let read_only = args.get("readOnly").and_then(Value::as_bool).ok_or("readOnly 必须是布尔值")?;
            let parent = match args.get("parentLeaseId") {
                None | Some(Value::Null) => None,
                Some(Value::String(value)) => Some(value.as_str()),
                _ => return Err("parentLeaseId 必须是字符串".into()),
            };
            let session_key = optional_text_argument(&args, "sessionKey")?;
            Ok(json!(leases.acquire(workspace, argument(&args,"path")?, read_only, parent, session_key.as_deref())?))
        }
        "workspace_lock_release" => { leases.release(argument(&args,"leaseId")?)?; Ok(Value::Null) }
        "prepare_git_push" | "discard_git_push" => {
            let workspace=workspace.ok_or("未授权推送工作区")?;
            if command=="discard_git_push" {
                crate::git_tools::push_intent::discard(workspace,argument(&args,"ticket")?)?;
                return Ok(Value::Null);
            }
            if !allow_write {return Err("只读宿主禁止准备推送".into());}
            crate::git_tools::push_intent::guard_backend(store)?;
            let mode=args.get("executionMode").filter(|v|!v.is_null()).map(|v|serde_json::from_value(v.clone()).map_err(|_|"执行授权无效")).transpose()?;
            let root=args.get("workspacePath").filter(|v|!v.is_null()).map(|v|v.as_str().ok_or("工作区格式无效")).transpose()?;
            Ok(json!(crate::git_tools::push_intent::prepare(&workspace.for_execution(mode),mode,argument(&args,"repoPath")?,root)?))
        }
        "git_init" => {
            if !allow_write { return Err("当前原生运行只读，未授权创建 Git 仓库".into()); }
            let workspace = workspace.ok_or("未授权任务工作区，拒绝 Git 访问")?;
            let root = match args.get("workspacePath") {
                None | Some(Value::Null) => None,
                Some(Value::String(value)) => Some(value.clone()),
                _ => return Err("workspacePath 必须是字符串".into()),
            };
            Ok(json!(crate::git_tools::git_init_in_workspace(
                workspace, argument(&args, "repoPath")?.to_owned(), root,
            )))
        }
        "git_commit" => {
            if !allow_write { return Err("当前原生运行只读，未授权提交 Git 暂存区".into()); }
            let workspace = workspace.ok_or("未授权任务工作区，拒绝 Git 访问")?;
            let root = match args.get("workspacePath") {
                None | Some(Value::Null) => None,
                Some(Value::String(value)) => Some(value.clone()),
                _ => return Err("workspacePath 必须是字符串".into()),
            };
            Ok(json!(crate::git_tools::git_commit_in_workspace(
                workspace, argument(&args, "repoPath")?.to_owned(), argument(&args, "message")?.to_owned(), root,
            )))
        }
        "git_stage_file" => {
            if !allow_write { return Err("当前原生运行只读，未授权修改 Git 暂存区".into()); }
            let workspace = workspace.ok_or("未授权任务工作区，拒绝 Git 访问")?;
            let optional = |key: &str| -> Result<Option<String>, String> {
                match args.get(key) {
                    None | Some(Value::Null) => Ok(None),
                    Some(Value::String(value)) => Ok(Some(value.clone())),
                    _ => Err(format!("{key} 必须是字符串")),
                }
            };
            Ok(json!(crate::git_tools::git_stage_file_in_workspace(
                workspace,
                argument(&args, "repoPath")?.to_owned(),
                argument(&args, "filePath")?.to_owned(),
                optional("workspacePath")?,
            )))
        }
        "git_status" | "git_diff" | "git_list_files" | "git_list_branches" | "git_list_commits" => {
            let workspace = workspace.ok_or("未授权任务工作区，拒绝 Git 访问")?;
            let optional = |key: &str| -> Result<Option<String>, String> {
                match args.get(key) {
                    None | Some(Value::Null) => Ok(None),
                    Some(Value::String(value)) => Ok(Some(value.clone())),
                    _ => Err(format!("{key} 必须是字符串")),
                }
            };
            let repo = argument(&args, "repoPath")?.to_owned();
            let root = optional("workspacePath")?;
            match command {
                "git_status" => Ok(json!(crate::git_tools::git_status_in_workspace(workspace, repo, root))),
                "git_list_branches" => Ok(json!(crate::git_tools::git_list_branches_in_workspace(workspace, repo, root))),
                "git_diff" => {
                    let staged = match args.get("staged") {
                        None | Some(Value::Null) => false,
                        Some(Value::Bool(value)) => *value,
                        _ => return Err("staged 必须是布尔值".into()),
                    };
                    Ok(json!(crate::git_tools::git_diff_scoped(workspace, repo, optional("filePath")?, root, staged)))
                }
                _ => {
                    let limit = match args.get("limit") {
                        None | Some(Value::Null) => None,
                        Some(value) => Some(value.as_u64().and_then(|v| usize::try_from(v).ok()).ok_or("limit 必须是非负整数")?),
                    };
                    if command == "git_list_commits" {
                        Ok(json!(crate::git_tools::git_list_commits_in_workspace(workspace, repo, root, limit)))
                    } else {
                        Ok(json!(crate::git_tools::git_list_files_in_workspace(workspace, repo, root, limit)))
                    }
                }
            }
        }
        "get_runtime_environment" | "shell_runtime_environment" => crate::shell_backend::environment(store),
        "inspect_container_operation" => crate::container_shell::inspect_operation(store, workspace.ok_or("容器状态核对缺少任务工作区")?,
            argument(&args,"workspacePath")?, argument(&args,"operationId")?),
        "get_api_key" => {
            let id=argument(&args,"providerId")?;
            let key=resolve_key(id)?;
            Ok(json!(if args["modelOnly"]==true { crate::model_broker::reference(id,key) } else { key }))
        }
        "prepare_model_credential" => {
            let id=argument(&args,"providerId")?;
            Ok(json!(crate::model_broker::issue(store,id,argument(&args,"url")?,argument(&args,"method")?,args["body"].as_str().ok_or("模型正文无效")?,resolve_key(id)?)?))
        }
        "discard_model_credential" => {
            crate::model_broker::discard_model_credential(argument(&args,"ticket")?.to_owned());
            Ok(Value::Null)
        },
        "list_configured_providers" => {
            let ids = args.get("providerIds").and_then(Value::as_array).ok_or("providerIds 必须是数组")?;
            if ids.len() > 256 { return Err("供应商列表超过安全上限".into()); }
            let mut result = Vec::with_capacity(ids.len());
            for id in ids {
                let id = id.as_str().ok_or("供应商标识必须是字符串")?;
                result.push(json!({"id": id, "has_key": resolve_key(id)?.is_some()}));
            }
            Ok(json!(result))
        }
        "read_file" | "path_exists" | "list_dir" | "get_cwd" | "search_content" | "write_file" | "delete_file" | "remove_empty_dir" | "create_dir" | "replace_text" | "write_binary_file" => {
            if matches!(command, "write_file" | "delete_file" | "remove_empty_dir" | "create_dir" | "replace_text" | "write_binary_file") && !allow_write { return Err("当前原生运行只读，未授权写入".into()); }
            let workspace = workspace.ok_or("未授权任务工作区，拒绝文件访问")?;
            let root = match args.get("workspacePath") {
                None | Some(Value::Null) => None,
                Some(Value::String(value)) => Some(value.clone()),
                _ => return Err("workspacePath 必须是字符串".into()),
            };
            match command {
                "write_binary_file" => {
                    let create_only = match args.get("createOnly") {
                        None | Some(Value::Null) => None,
                        Some(Value::Bool(value)) => Some(*value),
                        _ => return Err("createOnly 必须是布尔值".into()),
                    };
                    Ok(json!(crate::fs_tools::write_binary_file_in_workspace(workspace, argument(&args,"path")?.into(), argument(&args,"contentBase64")?.into(), root, create_only)))
                }
                "create_dir" => Ok(json!(crate::fs_tools::create_dir_in_workspace(workspace, argument(&args,"path")?.into(), root))),
                "replace_text" => {
                    let all = match args.get("replaceAll") {
                        None | Some(Value::Null) => None,
                        Some(Value::Bool(value)) => Some(*value),
                        _ => return Err("replaceAll 必须是布尔值".into()),
                    };
                    let encoding=optional_text_argument(&args,"encoding")?;
                    let expected=optional_text_argument(&args,"expectedSha256")?;
                    Ok(json!(crate::fs_tools::replace_text_encoded_in_workspace(workspace, argument(&args,"path")?.into(), argument(&args,"oldText")?.into(), argument(&args,"newText")?.into(), all, root,encoding,expected)))
                }
                "write_file" => Ok(json!(crate::fs_tools::write_file_encoded_in_workspace(workspace, argument(&args,"path")?.into(), argument(&args,"content")?.into(), root,optional_text_argument(&args,"encoding")?,optional_text_argument(&args,"expectedSha256")?))),
                "delete_file" => Ok(json!(crate::fs_tools::delete_file_in_workspace(workspace, argument(&args,"path")?.into(), root))),
                "remove_empty_dir" => Ok(json!(crate::fs_tools::remove_empty_dir_in_workspace(workspace, argument(&args,"path")?.into(), root))),
                "search_content" => {
                    let path = match args.get("path") {
                        None | Some(Value::Null) => None,
                        Some(Value::String(value)) => Some(value.clone()),
                        _ => return Err("path 必须是字符串".into()),
                    };
                    let limit = match args.get("maxResults") {
                        None | Some(Value::Null) => None,
                        Some(value) => Some(value.as_u64().and_then(|v| usize::try_from(v).ok()).ok_or("maxResults 必须是非负整数")?),
                    };
                    Ok(json!(crate::fs_tools::search_content_in_workspace(workspace, argument(&args,"pattern")?.into(), path, limit, root)))
                }
                "read_file" => Ok(json!(crate::fs_tools::read_file_encoded_in_workspace(workspace, argument(&args,"path")?.into(), root,optional_text_argument(&args,"encoding")?))),
                "path_exists" => Ok(json!(crate::fs_tools::path_exists_in_workspace(workspace, argument(&args,"path")?.into(), root))),
                "list_dir" => Ok(json!(crate::fs_tools::list_dir_in_workspace(workspace, argument(&args,"path")?.into(), root))),
                _ => Ok(json!(crate::fs_tools::get_cwd_in_workspace(workspace, root))),
            }
        }
        "model_trace_policy" | "model_trace_status" | "append_model_trace" => crate::model_trace::dispatch(store.app_data_root(), command, &args),
        "persistent_kv_get" => Ok(json!(store.get(argument(&args, "key")?)?)),
        "persistent_kv_sync_snapshot" => {
            let known = serde_json::from_value(args["known"].clone()).map_err(|_| "共享同步修订格式无效")?;
            Ok(json!(store.sync_snapshot(&known)?))
        }
        "persistent_kv_history_view" => Ok(json!(store.history_view(argument(&args, "workspace")?, nullable(&args, "sessionId")?)?)),
        "persistent_kv_history_operation" => store.history_operation(argument(&args, "workspace")?, &args["request"]),
        "persistent_kv_set" => {
            store.set_with_receipt(argument(&args, "key")?, argument(&args, "value")?)
        }
        "history_request" => crate::history_commands::dispatch_agent(store.app_data_root(), argument(&args,"operation")?, &args["args"]),
        "persistent_kv_remove" => {
            store.remove(argument(&args, "key")?)?;
            Ok(Value::Null)
        }
        "persistent_kv_list" => Ok(json!(store.list()?)),
        "persistent_kv_migrate_secrets" => Ok(json!(store.migrate_secrets()?)),
        "persistent_kv_compare_exchange" => Ok(json!(store.compare_exchange(
            argument(&args, "key")?,
            nullable(&args, "expected")?,
            nullable(&args, "value")?
        )?)),
        "persistent_kv_compare_exchange_guarded" => {
            let guards: Vec<crate::persistent_kv::guarded::SnapshotGuard> = serde_json::from_value(args.get("guards").cloned().ok_or("缺少快照保护条件")?).map_err(|_| "存储快照保护条件无效")?;
            Ok(json!(store.compare_exchange_guarded(argument(&args, "key")?, nullable(&args, "expected")?, nullable(&args, "value")?, &guards)?))
        }
        _ => Err("原生运行时尚未接入该命令".into()),
    }
}

/// 宿主根目录必须来自应用配置；测试仅传入隔离临时目录。
pub async fn evaluate(source: &str, app_data: &Path) -> Result<Value, String> {
    evaluate_controlled(
        source,
        app_data,
        Arc::new(AtomicBool::new(false)),
        Duration::from_secs(1800),
    )
    .await
}

pub async fn evaluate_controlled(
    source: &str,
    app_data: &Path,
    cancelled: Arc<AtomicBool>,
    timeout: Duration,
) -> Result<Value, String> {
    evaluate_scoped(source, app_data, None, cancelled, timeout).await
}

/// 任务目录必须由调用方显式传入；无目录时不允许退回进程当前目录。
pub async fn evaluate_scoped(
    source: &str,
    app_data: &Path,
    workspace_root: Option<&Path>,
    cancelled: Arc<AtomicBool>,
    timeout: Duration,
) -> Result<Value, String> {
    evaluate_authorized(source, app_data, workspace_root, false, cancelled, timeout).await
}

/// 写权限仅由原生调用方提供；JS invoke 参数不能提升权限。
pub async fn evaluate_authorized(
    source: &str,
    app_data: &Path,
    workspace_root: Option<&Path>,
    allow_write: bool,
    cancelled: Arc<AtomicBool>,
    timeout: Duration,
) -> Result<Value, String> {
    evaluate_with_command_policy(source, app_data, workspace_root, allow_write,
        crate::command_sandbox::probe().available, cancelled, timeout).await
}

/// 沙箱策略来自原生宿主，不能由 JS 的命令参数关闭。
pub async fn evaluate_with_command_policy(
    source: &str,
    app_data: &Path,
    workspace_root: Option<&Path>,
    allow_write: bool,
    sandboxed: bool,
    cancelled: Arc<AtomicBool>,
    timeout: Duration,
) -> Result<Value, String> {
    evaluate_with_events(source, app_data, workspace_root, allow_write, sandboxed, cancelled, timeout, None).await
}

pub type EventSink = Arc<dyn Fn(&str) -> Result<(), String> + Send + Sync>;
/// 非阻塞输入探测：None 表示尚无输入；返回内容不能包含凭据。
pub type InputPoll = Arc<dyn Fn() -> Result<Option<String>, String> + Send + Sync>;

pub async fn evaluate_with_events(
    source: &str,
    app_data: &Path,
    workspace_root: Option<&Path>,
    allow_write: bool,
    sandboxed: bool,
    cancelled: Arc<AtomicBool>,
    timeout: Duration,
    event_sink: Option<EventSink>,
) -> Result<Value, String> {
    evaluate_with_cli_key(source, app_data, workspace_root, allow_write, sandboxed, cancelled, timeout, event_sink, None).await
}

// 参数凭据仅保留在本次宿主内存中，绑定启动时的供应商；不序列化进 JS 源码或任务。
pub async fn evaluate_with_cli_key(
    source: &str, app_data: &Path, workspace_root: Option<&Path>, allow_write: bool,
    sandboxed: bool, cancelled: Arc<AtomicBool>, timeout: Duration,
    event_sink: Option<EventSink>, api_key: Option<String>,
) -> Result<Value, String> {
    evaluate_cli_runtime(source, app_data, workspace_root, allow_write, sandboxed, cancelled, timeout, event_sink, api_key, false, None, &[]).await
}

/// run 的协作取消允许 TS 收尾保存；普通脚本仍保持立即硬取消。
pub async fn evaluate_with_graceful_cli_key(
    source: &str, app_data: &Path, workspace_root: Option<&Path>, allow_write: bool,
    sandboxed: bool, cancelled: Arc<AtomicBool>, timeout: Duration,
    event_sink: Option<EventSink>, api_key: Option<String>,
) -> Result<Value, String> {
    evaluate_cli_runtime(source, app_data, workspace_root, allow_write, sandboxed, cancelled, timeout, event_sink, api_key, true, None, &[]).await
}

/// 交互宿主输入由独立非阻塞通道提供，不在 QuickJS 线程上等待 stdin。
pub async fn evaluate_interactive(
    source: &str, app_data: &Path, workspace_root: Option<&Path>, allow_write: bool,
    sandboxed: bool, cancelled: Arc<AtomicBool>, timeout: Duration,
    event_sink: Option<EventSink>, input: InputPoll,
) -> Result<Value, String> {
    evaluate_interactive_with_references(source, app_data, workspace_root, allow_write, sandboxed,
        cancelled, timeout, event_sink, input, &[]).await
}

/// 参考授权仅在宿主创建运行时传入，JS dispatch 不提供授权命令。
pub async fn evaluate_interactive_with_references(
    source: &str, app_data: &Path, workspace_root: Option<&Path>, allow_write: bool,
    sandboxed: bool, cancelled: Arc<AtomicBool>, timeout: Duration,
    event_sink: Option<EventSink>, input: InputPoll, reference_roots: &[String],
) -> Result<Value, String> {
    evaluate_cli_runtime(source, app_data, workspace_root, allow_write, sandboxed, cancelled, timeout,
        event_sink, None, true, Some(input), reference_roots).await
}

async fn evaluate_cli_runtime(
    source: &str, app_data: &Path, workspace_root: Option<&Path>, allow_write: bool,
    sandboxed: bool, cancelled: Arc<AtomicBool>, timeout: Duration,
    event_sink: Option<EventSink>, api_key: Option<String>, graceful: bool, input: Option<InputPoll>,
    reference_roots: &[String],
) -> Result<Value, String> {
    if cancelled.load(Ordering::Acquire) {
        return Err("用户中断 JS 运行".into());
    }
    let deadline = Instant::now().checked_add(timeout).ok_or("运行期限无效")?;
    let workspace = match workspace_root {
        Some(root) => {
            if !root.is_absolute() { return Err("任务工作区必须是绝对路径".into()); }
            let root = root.canonicalize().map_err(|_| "任务工作区不存在或无法访问")?;
            if !root.is_dir() { return Err("任务工作区必须是目录".into()); }
            if reference_roots.len() > 16 { return Err("只读参考目录最多支持16个".into()); }
            let state = WorkspaceState::new(root);
            for reference in reference_roots { state.authorize_reference_root(reference)?; }
            Some(state)
        }
        None if !reference_roots.is_empty() => return Err("参考目录不能替代任务工作区".into()),
        None => None,
    };
    let store = Arc::new(PersistentKvStore::from_app_data(app_data)?);
    let credential = if let Some(key) = api_key {
        let prefs: Value = serde_json::from_str(&store.get("codeghost.prefs.v1")?.unwrap_or_else(|| "{}".into()))
            .map_err(|_| "模型偏好格式无效")?;
        prefs.get("providerId").and_then(Value::as_str).map(str::trim)
            .filter(|id| !id.is_empty()).map(|id| Arc::new((id.to_owned(), key)))
    } else { None };
    let leases = Arc::new(leases::Leases::new(app_data));
    let runtime_leases = leases.clone();
    let commands = Arc::new(commands::Commands::new(allow_write, sandboxed));
    let runtime_commands = commands.clone();
    let runtime = AsyncRuntime::new().map_err(|e| e.to_string())?;
    runtime.set_memory_limit(64 * 1024 * 1024).await;
    let interrupt = cancelled.clone();
    let cancel_started = Arc::new(std::sync::Mutex::new(None::<Instant>));
    let interrupt_started = cancel_started.clone();
    runtime
        .set_interrupt_handler(Some(Box::new(move || {
            if Instant::now() >= deadline { return true; }
            if !interrupt.load(Ordering::Acquire) { return false; }
            if !graceful { return true; }
            match interrupt_started.lock() {
                Ok(mut started) => started.get_or_insert_with(Instant::now).elapsed() >= Duration::from_secs(2),
                Err(_) => true,
            }
        })))
        .await;
    let context = AsyncContext::full(&runtime)
        .await
        .map_err(|e| e.to_string())?;
    let active = Arc::new(AtomicUsize::new(0));
    let stopped = Arc::new(AtomicBool::new(false));
    let runtime_mcp = Arc::new(mcp::Mcp::new(allow_write, stopped.clone()));
    let _command_guard = RuntimeCommandGuard { commands: commands.clone(), stopped: stopped.clone() };
    let operation_count = active.clone();
    let stop_operations = stopped.clone();
    let operation_cancelled = cancelled.clone();
    let timer_error = Arc::new(std::sync::Mutex::new(None::<String>));
    let timer_failed = Arc::new(tokio::sync::Notify::new());
    let reported_error = timer_error.clone();
    let reported_signal = timer_failed.clone();
    let http_lifetime = Arc::new(http::Lifetime::default());
    let runtime_http = http_lifetime.clone();
    let result = {
        let js_cancelled = cancelled.clone();
        let work = rquickjs::async_with!(context => |ctx| {
        ctx.globals().set("__codeghostCancellationRequested", Function::new(ctx.clone(), move || js_cancelled.load(Ordering::Acquire))?)?;
        if let Some(input) = input {
            ctx.globals().set("__codeghostPollInput", Function::new(ctx.clone(), move |ctx: rquickjs::Ctx<'_>| {
                let line = input().map_err(|_| rquickjs::Exception::throw_message(&ctx, "终端输入不可用"))?;
                if line.as_ref().is_some_and(|line| line.len() > 64 * 1024) {
                    return Err(rquickjs::Exception::throw_message(&ctx, "终端输入超过大小上限"));
                }
                Ok(line)
            })?)?;
        }
        crypto::install(&ctx)?;
        encoding::install(&ctx)?;
        http::install(&ctx, runtime_http)?;
        let emit = Function::new(ctx.clone(), move |ctx: rquickjs::Ctx<'_>, raw: String| {
            if raw.len() > 4 * 1024 * 1024 {
                return Err(rquickjs::Exception::throw_message(&ctx, "运行事件超过大小上限"));
            }
            let value: Value = serde_json::from_str(&raw).map_err(|_| rquickjs::Exception::throw_message(&ctx, "运行事件不是有效 JSON"))?;
            if !value.is_object() || !value.get("type").is_some_and(Value::is_string) {
                return Err(rquickjs::Exception::throw_message(&ctx, "运行事件格式无效"));
            }
            let sink = event_sink.as_ref().ok_or_else(|| rquickjs::Exception::throw_message(&ctx, "未配置运行事件输出"))?;
            sink(&raw).map_err(|_| rquickjs::Exception::throw_message(&ctx, "运行事件输出失败"))
        })?;
        ctx.globals().set("__codeghostEmitEvent", emit)?;
        let report = Function::new(ctx.clone(), move |error: String| {
            if let Ok(mut slot) = reported_error.lock() {
                if slot.is_none() { *slot = Some(error); }
            }
            reported_signal.notify_one();
        })?;
        timers::install(&ctx, report)?;
        ctx.eval::<(), _>(include_str!(concat!(env!("OUT_DIR"), "/native-host.js")))?;
            let native = Function::new(ctx.clone(), Async(move |command: String, args: String| {
                let store = store.clone();
                let workspace = workspace.clone();
                let leases = runtime_leases.clone();
                let commands = runtime_commands.clone();
                let mcp = runtime_mcp.clone();
                let active = operation_count.clone();
                let stopped = stop_operations.clone();
                let cancelled = operation_cancelled.clone();
                let credential = credential.clone();
                async move {
                    // Cancellation may revoke the current grant, never issue a new one.
                    let cleanup = graceful && (matches!(command.as_str(),
                        "persistent_kv_get" | "persistent_kv_set" | "persistent_kv_compare_exchange" |
                        "persistent_kv_compare_exchange_guarded" | "persistent_kv_list" |
                        "workspace_lock_release" | "revoke_run_access" | "cancel_command" |
                        "cancel_refactor" | "discard_command" | "discard_git_push")
                        || is_isolation_discard(&command, &args));
                    if stopped.load(Ordering::Acquire) || (cancelled.load(Ordering::Acquire) && !cleanup) || Instant::now() >= deadline {
                        return json!({"error": "运行已停止，拒绝新命令"}).to_string();
                    }
                    active.fetch_add(1, Ordering::AcqRel);
                    let operation = ActiveOperation(active);
                    let result = tauri::async_runtime::spawn_blocking(move || {
                        let _operation = operation;
                        if stopped.load(Ordering::Acquire) || (cancelled.load(Ordering::Acquire) && !cleanup) || Instant::now() >= deadline { return Err("运行已停止，拒绝新命令".into()); }
                        if matches!(command.as_str(), "exec_command" | "prepare_command" | "discard_command" | "execute_prepared_git_push" | "git_clone" | "git_pull" | "cancel_command" | "web_fetch" | "refactor_operation" | "cancel_refactor" | "code_intelligence" | "capture_tool_identity") {
                            if args.len() > 16 * 1024 * 1024 { return Err("命令参数超过安全上限".into()); }
                            let args: Value = serde_json::from_str(&args).map_err(|_| "命令参数不是有效 JSON")?;
                            if matches!(command.as_str(), "exec_command" | "prepare_command" | "discard_command") { commands.shell(&store, workspace.as_ref(), &command, &args) }
                            else if command == "execute_prepared_git_push" { commands.prepared_push(&store, workspace.as_ref(), &args) }
                            else if matches!(command.as_str(), "git_clone" | "git_pull") { commands.git_remote(workspace.as_ref(), &command, &args) }
                            else if command == "code_intelligence" { commands.code_intelligence(workspace.as_ref(), &args) }
                            else if command == "capture_tool_identity" { commands.tool_identity(workspace.as_ref(), &args) }
                            else if command == "web_fetch" { commands.web_fetch(&args) }
                            else if command == "refactor_operation" || command == "cancel_refactor" { commands.refactor(workspace.as_ref(), &command, &args) }
                            else { commands.cancel(&args) }
                        } else if command.starts_with("lsp_") {
                            if args.len() > 16 * 1024 * 1024 { return Err("命令参数超过安全上限".into()); }
                            let args: Value = serde_json::from_str(&args).map_err(|_| "命令参数不是有效 JSON")?;
                            commands.language(workspace.as_ref(), &command, &args)
                        } else if command.starts_with("mcp_") {
                            mcp.dispatch(workspace.as_ref(), &command, &args)
                        } else {
                            dispatch(&store, workspace.as_ref(), &leases, allow_write, credential.as_deref(), commands.resources(), &command, &args)
                        }
                    }).await;
                    match result {
                        Ok(Ok(value)) => json!({"value": value}).to_string(),
                        Ok(Err(error)) => json!({"error": error}).to_string(),
                        Err(_) => json!({"error": "原生命令工作线程异常"}).to_string(),
                    }
                }
            }))?;
            let factory: Function = ctx.eval(r#"(native => async (command, args = {}) => {
            const result = JSON.parse(await native(command, JSON.stringify(args)));
            if ('error' in result) throw new Error(result.error);
            return result.value;
        })"#)?;
            let invoke: Function = factory.call((native,))?;
        ctx.globals().set("invoke", invoke)?;
        ctx.eval::<(), _>(include_str!(concat!(env!("OUT_DIR"), "/native-core.js")))?;
            let promise: Promise = ctx.eval(source)?;
            promise.into_future::<String>().await
        });
        tokio::pin!(work);
        tokio::select! {
            result = &mut work => Some(result),
            _ = timer_failed.notified() => None,
            _ = tokio::time::sleep_until(tokio::time::Instant::from_std(deadline)) => None,
            _ = async { while !cancelled.load(Ordering::Acquire) { tokio::time::sleep(Duration::from_millis(10)).await; } } => {
                if graceful {
                    if let Ok(mut started) = cancel_started.lock() { started.get_or_insert_with(Instant::now); }
                    let _ = commands.stop();
                    tokio::select! {
                        result = &mut work => Some(result),
                        _ = tokio::time::sleep(Duration::from_secs(2)) => None,
                        _ = timer_failed.notified() => None,
                    }
                } else { None }
            },
        }
    };
    stopped.store(true, Ordering::Release);
    http_lifetime.stop();
    // 顶层 Promise 完成不等于 fetch future 已释放。继续驱动取消分支直到底层响应被 drop。
    let http_cleanup = tokio::time::timeout(Duration::from_secs(2), async {
        while http_lifetime.active() {
            let _ = runtime.execute_pending_job().await;
            tokio::task::yield_now().await;
        }
    }).await;
    let command_cleanup = commands.stop();
    // 已进入文件事务的工作不能强行中止；等它结束后才返回，避免返回后仍有后台写入。
    while active.load(Ordering::Acquire) != 0 {
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    leases.cleanup()?;
    command_cleanup?;
    http_cleanup.map_err(|_| "HTTP 请求清理超过时间限制")?;
    if cancelled.load(Ordering::Acquire) && !(graceful && matches!(&result, Some(Ok(_)))) {
        return Err("用户中断 JS 运行".into());
    }
    if let Some(error) = timer_error.lock().ok().and_then(|mut slot| slot.take()) {
        return Err(format!("JS 定时器回调失败：{error}"));
    }
    if Instant::now() >= deadline || result.is_none() {
        return Err("JS 运行超过时间限制".into());
    }
    let result = result.unwrap();
    let result = match result {
        Ok(value) => value,
        Err(error) => {
            return Err(context
                .with(|ctx| {
                    let thrown = ctx.catch();
                    match thrown.as_object() {
                        Some(object) => {
                            let message = object
                                .get::<_, String>("message")
                                .unwrap_or_else(|_| error.to_string());
                            let stack = object.get::<_, String>("stack").unwrap_or_default();
                            format!("{message}\n{stack}")
                        }
                        None => error.to_string(),
                    }
                })
                .await)
        }
    };
    serde_json::from_str(&result).map_err(|_| "JS 运行结果不是有效 JSON".into())
}

#[cfg(test)]
#[path = "js_runtime_budget_tests.rs"]
mod budget_tests;

#[cfg(test)]
#[path = "js_runtime_catalog_tests.rs"]
mod catalog_tests;

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn native_usage_reads_persisted_ledger_without_network_and_rejects_corruption() {
        let fixture = tempfile::tempdir().unwrap();
        let seed = r#"(async()=>{
          const date=new Date(), pad=n=>String(n).padStart(2,'0');
          const day=`${date.getFullYear()}-${pad(date.getMonth()+1)}-${pad(date.getDate())}`;
          const value=JSON.stringify({expiredRequests:3,omittedRequests:2,entries:[{
            day,purpose:'development',providerId:'private-provider',model:'private-model',
            sessionIds:['private-session'],requests:4,failures:1,cancelledRequests:1,
            inputTokens:30,outputTokens:20,cost:0.25,unpricedRequests:1,estimatedRequests:1
          }]});
          await invoke('persistent_kv_set',{key:'codeghost.usage-ledger.v1',value});
          return JSON.stringify({saved:true});
        })()"#;
        tauri::async_runtime::block_on(evaluate(seed, fixture.path())).unwrap();
        // Fresh QuickJS context must hydrate the real native temporary KV, not a JS fixture cache.
        let source = r#"(async()=>{
          globalThis.fetch=async()=>{throw Error('用量读取禁止网络');};
          const reports=[];
          for(const by of ['purpose','model','session']) for(const format of ['table','json','csv']) {
            reports.push({by,format,...await CodeGhostCore.nativeUsage(7,by,format)});
          }
          return JSON.stringify(reports);
        })()"#;
        let reports = tauri::async_runtime::block_on(evaluate(source, fixture.path())).unwrap();
        assert_eq!(reports.as_array().unwrap().len(), 9);
        for report in reports.as_array().unwrap() {
            assert_eq!(report["exitCode"], 0);
            let output = report["output"].as_str().unwrap();
            assert!(!output.contains("private-"));
            if report["format"] == "json" {
                let data: Value = serde_json::from_str(output).unwrap();
                assert_eq!(data["total"]["requests"], 4);
                assert_eq!(data["total"]["cost"], 0.25);
                assert_eq!(data["expiredRequests"], 3);
                assert_eq!(data["omittedRequests"], 2);
            }
        }
        let corrupt = r#"(async()=>{await invoke('persistent_kv_set',{key:'codeghost.usage-ledger.v1',value:'broken-ledger'});return JSON.stringify(true)})()"#;
        tauri::async_runtime::block_on(evaluate(corrupt, fixture.path())).unwrap();
        assert!(tauri::async_runtime::block_on(evaluate(source, fixture.path())).is_err());
        let read = r#"(async()=>JSON.stringify(await invoke('persistent_kv_get',{key:'codeghost.usage-ledger.v1'})))()"#;
        assert_eq!(tauri::async_runtime::block_on(evaluate(read, fixture.path())).unwrap(), "broken-ledger");
    }
    #[test]
    fn native_provider_list_projects_configuration_without_network_or_secrets() {
        let fixture=tempfile::tempdir().unwrap();
        let source=r#"(async()=>{
          await CodeGhostCore.initializeNativeCore();
          globalThis.fetch=async()=>{throw Error('列表禁止网络');};
          const real=globalThis.invoke;
          globalThis.invoke=(command,args)=>command==='list_configured_providers'
            ?Promise.resolve(args.providerIds.map(id=>({id,has_key:id==='qwen'}))):real(command,args);
          const list=await CodeGhostCore.nativeProvider('list');
          const missing=await CodeGhostCore.nativeProvider('test','openai');
          const invalid=await CodeGhostCore.nativeProvider('test','unknown-fixture');
          return JSON.stringify({list,missing,invalid});
        })()"#;
        let report=tauri::async_runtime::block_on(evaluate(source,fixture.path())).unwrap();
        assert_eq!(report["list"]["exitCode"],0);
        assert_eq!(report["list"]["providers"].as_array().unwrap().len(),1);
        assert_eq!(report["list"]["providers"][0]["id"],"qwen");
        assert_eq!(report["missing"]["exitCode"],3);
        assert_eq!(report["invalid"]["exitCode"],2);
    }
    #[test]
    fn native_config_validates_and_preserves_unrelated_values() {
        let fixture=tempfile::tempdir().unwrap();
        let source=r#"(async()=>{
          const run=CodeGhostCore.cliPreference;
          const absent=await run('get','power');
          await invoke('persistent_kv_set',{key:'codeghost.prefs.v1',value:JSON.stringify({themeMode:'light',future:{keep:true}})});
          const changed=await run('set','power','极限');
          const read=await run('get','power');
          const invalid=await run('set','thinking','yes');
          const secret=await run('set','apiKey','fixture-secret');
          const invalidPath=await run('set','defaultWorkspacePath','relative');
          const model=await run('set','model','qwen-plus');
          const stored=JSON.parse(await invoke('persistent_kv_get',{key:'codeghost.prefs.v1'}));
          return JSON.stringify({absent,changed,read,invalid,secret,invalidPath,model,stored});
        })()"#;
        let report=tauri::async_runtime::block_on(evaluate(source,fixture.path())).unwrap();
        assert_eq!(report["absent"]["exitCode"],3);
        assert_eq!(report["changed"]["exitCode"],0);
        assert_eq!(report["read"]["value"],"极限");
        for key in ["invalid","secret","invalidPath"] {assert_eq!(report[key]["exitCode"],2);}
        assert_eq!(report["stored"]["themeMode"],"light");
        assert_eq!(report["stored"]["future"]["keep"],true);
        assert_eq!(report["stored"]["modelSelectionExplicit"],true);
        assert!(report["stored"].get("apiKey").is_none());
    }
    #[test]
    fn native_toolchain_probe_is_available_without_workspace_or_write_access() {
        let fixture=tempfile::tempdir().unwrap();
        let source=r#"(async()=>JSON.stringify(await invoke('detect_toolchains',{})))()"#;
        let value=tauri::async_runtime::block_on(evaluate_scoped(
            source,
            fixture.path(),
            None,
            Arc::new(AtomicBool::new(false)),
            Duration::from_secs(15),
        )).unwrap();
        let toolchains=value.as_array().expect("工具链探测应返回数组");
        assert_eq!(toolchains.len(),20);
        assert!(toolchains.iter().all(|item| item["name"].as_str().is_some()));
        assert!(toolchains.iter().all(|item| item["available"].is_boolean()));
        assert!(toolchains.iter().all(|item| item["version"].is_string() || item["version"].is_null()));
    }

    #[test]
    fn native_local_component_probe_is_available_without_workspace_or_write_access() {
        let fixture = tempfile::tempdir().unwrap();
        let source = r#"(async()=>JSON.stringify(await invoke('discover_local_components',{workspacePath:null})))()"#;
        let report = tauri::async_runtime::block_on(evaluate_scoped(source, fixture.path(), None,
            Arc::new(AtomicBool::new(false)), Duration::from_secs(10))).unwrap();
        assert_eq!(report["components"].as_array().unwrap().len(), 29);
        assert_eq!(report["workspacePath"], "");
        assert!(report["components"].as_array().unwrap().iter().all(|item| item["id"].is_string()));
    }

    #[test]
    fn native_doctor_reuses_readiness_without_model_requests() {
        let fixture=tempfile::tempdir().unwrap();
        let source=r#"(async()=>{
            globalThis.fetch=async()=>{throw Error('自检禁止网络');};
            const missing=await CodeGhostCore.nativeDoctor('fixture-workspace',false);
            await invoke('persistent_kv_set',{key:'codeghost.prefs.v1',value:JSON.stringify({providerId:'qwen',model:'qwen-plus'})});
            const nativeInvoke=globalThis.invoke;
            globalThis.invoke=(command,args)=>command==='list_configured_providers'
                ?Promise.resolve([{id:'qwen',has_key:true}]):nativeInvoke(command,args);
            const configured=await CodeGhostCore.nativeDoctor('fixture-workspace',true);
            return JSON.stringify({missing,configured});
        })()"#;
        let report=tauri::async_runtime::block_on(evaluate(source,fixture.path())).unwrap();
        assert_eq!(report["missing"]["exitCode"],3);
        assert_eq!(report["missing"]["readiness"]["tools"]["writeTools"],0);
        assert_eq!(report["configured"]["exitCode"],0);
        assert!(report["configured"]["readiness"]["tools"]["writeTools"].as_u64().unwrap()>0);
        assert_eq!(report["configured"]["readiness"]["provider"]["toolCallSupport"],"unknown");
        assert_eq!(report["configured"]["networkRequests"],0);
        assert_eq!(report["configured"]["environment"]["os"],std::env::consts::OS);
    }

    #[test]
    fn cli_argument_credential_is_scoped_to_selected_provider_and_not_saved() {
        let directory=tempfile::tempdir().unwrap();
        let mut random=[0u8;16];getrandom::fill(&mut random).unwrap();
        let suffix=random.iter().map(|byte|format!("{byte:02x}")).collect::<String>();
        let provider=format!("fixture-{suffix}");
        let other=format!("fixture-other-{suffix}");
        let store=PersistentKvStore::from_app_data(directory.path()).unwrap();
        store.set("codeghost.prefs.v1",&json!({"providerId":provider}).to_string()).unwrap();
        let source=format!(r#"(async()=>{{
            const provider={provider}, other={other};
            const first=await invoke('get_api_key',{{providerId:provider}});
            const unbound=await invoke('get_api_key',{{providerId:other}});
            const configured=await invoke('list_configured_providers',{{providerIds:[provider,other]}});
            await invoke('persistent_kv_set',{{key:'codeghost.prefs.v1',value:JSON.stringify({{providerId:other}})}});
            const changed=await invoke('get_api_key',{{providerId:other}});
            return JSON.stringify({{first,unbound,configured,changed}});
        }})()"#,provider=json!(provider),other=json!(other));
        let value=tauri::async_runtime::block_on(evaluate_with_cli_key(&source,directory.path(),None,false,false,
            Arc::new(AtomicBool::new(false)),Duration::from_secs(10),None,Some("fixture-argument-only".into()))).unwrap();
        assert_eq!(value["first"],"fixture-argument-only");
        assert!(value["unbound"].is_null());
        assert!(value["changed"].is_null());
        assert_eq!(value["configured"][0]["has_key"],true);
        assert_eq!(value["configured"][1]["has_key"],false);
        for entry in store.list().unwrap() { assert!(!entry.value.contains("fixture-argument-only")); }
    }

    #[test]
    fn native_events_arrive_before_completion_and_output_errors_reject() {
        let directory=tempfile::tempdir().unwrap();
        let received=Arc::new(AtomicBool::new(false));
        let signal=received.clone();
        let sink: EventSink=Arc::new(move |raw| {
            let event:Value=serde_json::from_str(raw).unwrap();
            assert_eq!(event["type"],"text");
            signal.store(true,Ordering::Release);
            Ok(())
        });
        let source=r#"(async()=>{__codeghostEmitEvent(JSON.stringify({type:'text',text:'实时事件'}));await new Promise(resolve=>setTimeout(resolve,1000));return JSON.stringify({done:true});})()"#;
        tauri::async_runtime::block_on(async {
            let mut execution=Box::pin(evaluate_with_events(source,directory.path(),None,false,false,Arc::new(AtomicBool::new(false)),Duration::from_secs(5),Some(sink)));
            tokio::select! {
                result=&mut execution=>panic!("事件不应延迟至运行结束：{result:?}"),
                _=async {while !received.load(Ordering::Acquire) {tokio::time::sleep(Duration::from_millis(5)).await;}}=>{},
            }
            assert_eq!(execution.await.unwrap()["done"],true);
        });
        let failed:EventSink=Arc::new(|_|Err("模拟管道关闭，包含不应回显的内部信息".into()));
        let error=tauri::async_runtime::block_on(evaluate_with_events(source,directory.path(),None,false,false,Arc::new(AtomicBool::new(false)),Duration::from_secs(5),Some(failed))).unwrap_err();
        assert!(error.contains("运行事件输出失败"));
        assert!(!error.contains("内部信息"));
    }
    #[test]
    fn native_entry_reports_usage_and_missing_configuration_without_network() {
        let directory=tempfile::tempdir().unwrap();
        let source=r#"(async()=>{
            globalThis.fetch=()=>{throw Error('不应发出网络请求');};
            const events=[];
            const options={onEvent:event=>events.push(event)};
            const invalid=await CodeGhostCore.runNativeHeadless('invalid',options);
            const missing=await CodeGhostCore.runNativeHeadless(JSON.stringify({prompt:'测试',workspace:'D:/fixture'}),options);
            return JSON.stringify({invalid,missing,events});
        })()"#;
        let value=tauri::async_runtime::block_on(evaluate(source,directory.path())).unwrap();
        assert_eq!(value["invalid"]["exitCode"],2);
        assert_eq!(value["missing"]["exitCode"],3);
        assert_eq!(value["events"].as_array().unwrap().len(),2);
        assert_eq!(value["events"][1]["exitCode"],3);
        assert!(PersistentKvStore::from_app_data(directory.path()).unwrap().get("codeghost.sessions").unwrap().is_none());
    }
    #[test]
    fn native_session_save_preserves_desktop_records_and_rejects_invalid_shape() {
        let directory=tempfile::tempdir().unwrap();
        let store=PersistentKvStore::from_app_data(directory.path()).unwrap();
        let original=json!({"work":[{"id":"desktop-existing","title":"保留"}],"code":[{"id":"legacy"}],"extra":{"keep":true}});
        store.set("codeghost.sessions",&original.to_string()).unwrap();
        let source=r#"(async()=>{
            await CodeGhostCore.initializeNativeCore();
            const session={id:'native-new',title:'新会话',messages:[],files:[],chips:[],status:'done'};
            await CodeGhostCore.persistNativeSession(session);
            const first=JSON.parse(await invoke('persistent_kv_get',{key:'codeghost.sessions'}));
            await CodeGhostCore.persistNativeSession({...session,title:'更新'});
            const second=JSON.parse(await invoke('persistent_kv_get',{key:'codeghost.sessions'}));
            if(first.work[1].createdAt!==second.work[1].createdAt)throw Error('创建时间变化');
            return JSON.stringify(second);
        })()"#;
        let value=tauri::async_runtime::block_on(evaluate(source,directory.path())).unwrap();
        assert_eq!(value["work"][0],original["work"][0]);
        assert_eq!(value["work"].as_array().unwrap().len(),2);
        assert_eq!(value["work"][1]["title"],"更新");
        assert_eq!(value["code"],original["code"]);
        assert_eq!(value["extra"],original["extra"]);
        store.set("codeghost.sessions","[]").unwrap();
        assert!(tauri::async_runtime::block_on(evaluate(source,directory.path())).unwrap_err().contains("拒绝覆盖"));
        assert_eq!(store.get("codeghost.sessions").unwrap().as_deref(),Some("[]"));
    }
    #[cfg(windows)]
    #[test]
    fn dropping_native_runtime_stops_already_started_process() {
        use windows_sys::Win32::{Foundation::{CloseHandle, WAIT_OBJECT_0}, System::Threading::{OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE}};
        let directory=tempfile::tempdir().unwrap();
        let data=directory.path().join("data");
        let marker=directory.path().join("started.pid");
        let source=r#"(async()=>JSON.stringify(await (async request => invoke('exec_command', {...request, commandTicket:(await invoke('prepare_command',{request})).ticket}))({
            cmd:'powershell',args:['-NoProfile','-NonInteractive','-Command',
                '[System.IO.File]::WriteAllText((Join-Path (Get-Location) "started.pid"), [string]$PID); Start-Sleep -Seconds 20']
        })))()"#;
        tauri::async_runtime::block_on(async {
            let mut execution=Box::pin(evaluate_with_command_policy(source,&data,Some(directory.path()),true,false,Arc::new(AtomicBool::new(false)),Duration::from_secs(30)));
            let pid=tokio::select! {
                result=&mut execution=>panic!("命令应持续运行：{result:?}"),
                pid=async {
                    let deadline=Instant::now()+Duration::from_secs(8);
                    loop {
                        if let Ok(text)=std::fs::read_to_string(&marker) {
                            if let Ok(pid)=text.parse::<u32>() { break pid; }
                        }
                        assert!(Instant::now()<deadline,"进程未写入启动证据");
                        tokio::time::sleep(Duration::from_millis(10)).await;
                    }
                }=>pid,
            };
            let handle=unsafe { OpenProcess(PROCESS_SYNCHRONIZE,0,pid) };
            assert!(!handle.is_null(),"必须确认真实子进程已启动");
            drop(execution);
            let status=unsafe { WaitForSingleObject(handle,3000) };
            unsafe { CloseHandle(handle); }
            assert_eq!(status,WAIT_OBJECT_0,"丢弃运行后子进程仍未退出");
        });
    }
    #[cfg(windows)]
    #[test]
    fn native_commands_enforce_permission_and_return_real_exit_status() {
        let directory=tempfile::tempdir().unwrap();
        let data=directory.path().join("data");
        let source=r#"(async()=>JSON.stringify(await (async request => invoke('exec_command', {...request, commandTicket:(await invoke('prepare_command',{request})).ticket}))({cmd:'cmd',args:['/D','/C','echo native-command & exit /b 7'],allowWrite:true,sandboxed:false})))()"#;
        let run=|allowed|tauri::async_runtime::block_on(evaluate_with_command_policy(source,&data,Some(directory.path()),allowed,false,Arc::new(AtomicBool::new(false)),Duration::from_secs(5)));
        assert!(run(false).unwrap_err().contains("未授权执行命令"));
        let value=run(true).unwrap();
        assert_eq!(value["success"],false);
        assert_eq!(value["exit_code"],7);
        assert!(value["stdout"].as_str().unwrap().contains("native-command"));
    }

    #[cfg(windows)]
    #[test]
    fn native_command_cancellation_and_runtime_deadline_wait_for_cleanup() {
        let directory=tempfile::tempdir().unwrap();
        let data=directory.path().join("data");
        let source=r#"(async()=>{
            const request={cmd:'ping',args:['-n','20','127.0.0.1'],commandId:'cancel-fixture'};
            const pending=invoke('exec_command',{...request,commandTicket:(await invoke('prepare_command',{request})).ticket});
            await new Promise(resolve=>setTimeout(resolve,300));
            await invoke('cancel_command',{commandId:'cancel-fixture'});
            return JSON.stringify(await pending);
        })()"#;
        let started=Instant::now();
        let value=tauri::async_runtime::block_on(evaluate_with_command_policy(source,&data,Some(directory.path()),true,false,Arc::new(AtomicBool::new(false)),Duration::from_secs(5))).unwrap();
        assert_eq!(value["cancelled"],true);
        assert!(started.elapsed()<Duration::from_secs(3));
        let deadline_source=r#"(async()=>JSON.stringify(await (async request => invoke('exec_command', {...request, commandTicket:(await invoke('prepare_command',{request})).ticket}))({cmd:'ping',args:['-n','20','127.0.0.1']})))()"#;
        let started=Instant::now();
        let error=tauri::async_runtime::block_on(evaluate_with_command_policy(deadline_source,&data,Some(directory.path()),true,false,Arc::new(AtomicBool::new(false)),Duration::from_millis(300))).unwrap_err();
        assert!(error.contains("时间限制"),"{error}");
        assert!(started.elapsed()<Duration::from_secs(3));
    }
    #[test]
    fn native_checkpoints_share_storage_and_require_write_authority() {
        let directory = tempfile::tempdir().unwrap();
        let workspace = directory.path().join("workspace");
        std::fs::create_dir(&workspace).unwrap();
        std::fs::write(workspace.join("sample.txt"), "原始内容").unwrap();
        let data = directory.path().join("data");
        let run = |source: &str, allow_write: bool| {
            tauri::async_runtime::block_on(evaluate_authorized(source, &data, Some(&workspace), allow_write, Arc::new(AtomicBool::new(false)), Duration::from_secs(5)))
        };
        let create = r#"(async()=>JSON.stringify(await invoke('create_checkpoint',{runId:'native-checkpoint',paths:['sample.txt'],label:'原生检查点'})))()"#;
        assert!(run(create, false).unwrap_err().contains("只读"));
        assert_eq!(run(create, true).unwrap()["fileCount"], 1);
        let shared = WorkspaceState::new(workspace.clone());
        assert_eq!(crate::checkpoint::list_at(&shared, None).unwrap().len(), 1);
        std::fs::write(workspace.join("sample.txt"), "修改内容").unwrap();
        let changes = format!(r#"(async()=>JSON.stringify(await invoke('get_task_changes',{{workspacePath:{},runId:'native-checkpoint'}})))()"#,
            serde_json::to_string(&workspace.to_string_lossy()).unwrap());
        let change_report = run(&changes, false).unwrap();
        assert_eq!(change_report["baselineStatus"], "available");
        assert_eq!((change_report["additions"].as_u64(), change_report["deletions"].as_u64()), (Some(1), Some(1)));
        let escape_changes = format!(r#"(async()=>JSON.stringify(await invoke('get_task_changes',{{workspacePath:{},runId:'native-checkpoint'}})))()"#,
            serde_json::to_string(&directory.path().to_string_lossy()).unwrap());
        assert!(run(&escape_changes, false).is_err());
        let restore = r#"(async()=>JSON.stringify(await invoke('restore_checkpoint',{runId:'native-checkpoint'})))()"#;
        assert!(run(restore, false).unwrap_err().contains("只读"));
        assert_eq!(std::fs::read_to_string(workspace.join("sample.txt")).unwrap(), "修改内容");
        assert_eq!(run(restore, true).unwrap()["restored"][0], "sample.txt");
        assert_eq!(std::fs::read_to_string(workspace.join("sample.txt")).unwrap(), "原始内容");
        assert_eq!(run(r#"(async()=>JSON.stringify(await invoke('list_checkpoints',{})))()"#, false).unwrap().as_array().unwrap().len(), 1);
        let drop = r#"(async()=>JSON.stringify(await invoke('drop_checkpoint',{runId:'native-checkpoint'})))()"#;
        assert!(run(drop, false).unwrap_err().contains("只读"));
        assert_eq!(run(drop, true).unwrap(), true);
        assert!(crate::checkpoint::list_at(&shared, None).unwrap().is_empty());
        let escape = r#"(async()=>JSON.stringify(await invoke('create_checkpoint',{runId:'escape',paths:['../outside.txt']})))()"#;
        assert!(run(escape, true).is_err());
        let invalid = r#"(async()=>JSON.stringify(await invoke('create_checkpoint',{runId:'invalid',paths:[7]})))()"#;
        assert!(run(invalid, true).unwrap_err().contains("字符串"));
    }
    #[test]
    fn native_writes_require_host_authority_and_preserve_workspace_boundary() {
        let directory=tempfile::tempdir().unwrap();
        let workspace=directory.path().join("workspace");std::fs::create_dir(&workspace).unwrap();
        let data=directory.path().join("data");
        let source=r#"(async()=>{return JSON.stringify(await invoke('write_file',{path:'nested/file.txt',content:'鹈鹕写入',allowWrite:true}));})()"#;
        let denied=tauri::async_runtime::block_on(evaluate_scoped(source,&data,Some(&workspace),Arc::new(AtomicBool::new(false)),Duration::from_secs(5))).unwrap_err();
        assert!(denied.contains("未授权写入"));assert!(!workspace.join("nested").exists());
        let result=tauri::async_runtime::block_on(evaluate_authorized(source,&data,Some(&workspace),true,Arc::new(AtomicBool::new(false)),Duration::from_secs(5))).unwrap();
        assert_eq!(result["success"],true);
        assert_eq!(std::fs::read_to_string(workspace.join("nested/file.txt")).unwrap(),"鹈鹕写入");
        let escape=r#"(async()=>{return JSON.stringify(await invoke('write_file',{path:'../outside.txt',content:'越界'}));})()"#;
        let result=tauri::async_runtime::block_on(evaluate_authorized(escape,&data,Some(&workspace),true,Arc::new(AtomicBool::new(false)),Duration::from_secs(5))).unwrap();
        assert_eq!(result["success"],false);assert!(!directory.path().join("outside.txt").exists());
    }
    #[test]
    fn real_agent_uses_native_http_and_preserves_401() {
        native_agent_http_fixture(false, false, false, false);
    }
    #[test]
    fn real_agent_uses_native_http_sse_success() {
        native_agent_http_fixture(true, false, false, false);
    }
    #[test]
    fn real_agent_roundtrips_native_file_tool_over_http() {
        native_agent_http_fixture(true, true, false, false);
    }
    #[test]
    fn real_agent_checkpoints_and_writes_native_file_over_http() {
        native_agent_http_fixture(true, true, true, false);
    }
    #[cfg(windows)]
    #[test]
    fn real_agent_writes_and_runs_verification_over_native_http() {
        native_agent_http_fixture(true, true, true, true);
    }
    fn native_agent_http_fixture(success: bool, tool_round: bool, write_round: bool, verify_round: bool) {
        use std::{io::{Read,Write}, net::TcpListener};
        let directory=tempfile::tempdir().unwrap();
        let workspace=directory.path().join("workspace");std::fs::create_dir(&workspace).unwrap();
        std::fs::write(workspace.join("sample.txt"),"仅存在于真实文件中的鹈鹕内容").unwrap();
        std::fs::write(workspace.join("STYLEGUIDE.md"),"日志调用统一使用项目工具类。").unwrap();
        std::fs::create_dir(workspace.join("utils")).unwrap();
        std::fs::write(workspace.join("utils/sample.ts"),"export function readSample() { return 'fixture-implementation'; }").unwrap();
        if verify_round {
            std::fs::write(workspace.join("package.json"), json!({
                "name": "codeghost-verification-fixture",
                "private": true,
                "scripts": { "test": "powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File verify.ps1" }
            }).to_string()).unwrap();
            use base64::Engine;
            let expected=base64::engine::general_purpose::STANDARD.encode("真实 Agent 原生写入");
            std::fs::write(workspace.join("verify.ps1"),format!("$expected = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('{expected}')); if ([IO.File]::ReadAllText((Join-Path $PSScriptRoot 'sample.txt')) -cne $expected) {{ throw 'Content verification failed' }}; Write-Output 'FILE_ASSERTION_PASSED'")).unwrap();
        }
        let data=directory.path().join("data");
        let listener=TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let base=format!("http://{}/v1",listener.local_addr().unwrap());
        PersistentKvStore::from_app_data(&data).unwrap().set("codeghost.provider-config.v1",
            &json!({"providers":{"qwen":{"baseUrl":base,"protocol":"openai"}}}).to_string()).unwrap();
        let server=std::thread::spawn(move || {
            for round in 0..if write_round {3} else if tool_round {2} else {1} {
            let deadline=Instant::now()+Duration::from_secs(5);
            let mut socket=loop {
                match listener.accept() {
                    Ok((socket,_))=>break socket,
                    Err(error) if error.kind()==std::io::ErrorKind::WouldBlock && Instant::now()<deadline=>std::thread::sleep(Duration::from_millis(5)),
                    Err(error)=>panic!("Agent 未连接本地 HTTP：{error}"),
                }
            };
            socket.set_nonblocking(false).unwrap();
            socket.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
            socket.set_write_timeout(Some(Duration::from_secs(2))).unwrap();
            let mut header=Vec::new();
            while !header.ends_with(b"\r\n\r\n") {
                assert!(header.len()<32768);let mut byte=[0];socket.read_exact(&mut byte).unwrap();header.push(byte[0]);
            }
            let header=String::from_utf8(header).unwrap();
            assert!(header.starts_with("POST /v1/chat/completions HTTP/1.1"));
            let length=header.lines().find_map(|line|line.to_ascii_lowercase().strip_prefix("content-length:").and_then(|v|v.trim().parse::<usize>().ok())).unwrap();
            assert!(length<1024*1024);let mut body=vec![0;length];socket.read_exact(&mut body).unwrap();
            let body:Value=serde_json::from_slice(&body).unwrap();assert_eq!(body["model"],"qwen-plus");assert_eq!(body["stream"],true);
            if round == 0 {
                let prompt = body["messages"][0]["content"].as_str().unwrap();
                assert!(prompt.contains("日志调用统一使用项目工具类。"));
                assert!(prompt.contains("utils/sample.ts → readSample"));
                assert!(!prompt.contains("fixture-implementation"));
                assert!(!prompt.contains("无项目规范时，参考阿里编码规范"));
            }
            if tool_round && round == 1 {
                let messages=body["messages"].as_array().unwrap();
                let result=messages.iter().find(|message|message["role"]=="tool" && message["tool_call_id"]=="read-fixture").expect("第二轮必须携带工具结果");
                let content=result["content"].as_str().unwrap();
                if write_round { assert!(!content.contains("\"success\":false"),"{result}"); }
                else { assert!(content.contains("仅存在于真实文件中的鹈鹕内容"),"{result}"); }
            }
            if write_round && !verify_round && round == 2 {
                let messages=body["messages"].as_array().unwrap();
                assert!(messages.iter().any(|message|message["role"]=="user" && message["content"].as_str().is_some_and(|content|content.contains("<verification_required>"))),"{body}");
                assert_eq!(messages.iter().filter(|message|message["role"]=="tool" && message["tool_call_id"]=="read-fixture").count(),1,"{body}");
            }
            if verify_round && round == 2 {
                let result=body["messages"].as_array().unwrap().iter().find(|message|message["role"]=="tool" && message["tool_call_id"]=="verify-fixture").expect("第三轮必须携带真实验证结果");
                assert!(result["content"].as_str().unwrap().contains("FILE_ASSERTION_PASSED"),"{result}");
            }
            let (status,kind,response)=if success {
                ("200 OK","text/event-stream","data: {\"choices\":[{\"delta\":{\"content\":\"原生链路回复\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n")
            } else { ("401 Unauthorized","application/json",r#"{"error":{"message":"native fixture rejected"}}"#) };
            let tool_name=if write_round { "write_file" } else { "read_file" };
            let tool_args=if write_round { json!({"path":"sample.txt","content":"真实 Agent 原生写入"}) } else { json!({"path":"sample.txt"}) };
            let tool_response=format!("data: {}\n\ndata: [DONE]\n\n",json!({"choices":[{"delta":{"tool_calls":[{"index":0,"id":"read-fixture","type":"function","function":{"name":tool_name,"arguments":tool_args.to_string()}}]},"finish_reason":"tool_calls"}]}));
            let verify_args=json!({"cmd":"npm","args":["run","test"],"verification":true});
            let verify_response=format!("data: {}\n\ndata: [DONE]\n\n",json!({"choices":[{"delta":{"tool_calls":[{"index":0,"id":"verify-fixture","type":"function","function":{"name":"exec_command","arguments":verify_args.to_string()}}]},"finish_reason":"tool_calls"}]}));
            let response=if tool_round && round==0 { tool_response.as_str() } else if verify_round && round==1 { verify_response.as_str() } else { response };
            write!(socket,"HTTP/1.1 {status}\r\nContent-Type: {kind}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",response.len(),response).unwrap();
            }
        });
        let path=serde_json::to_string(&workspace.to_string_lossy()).unwrap();
        let source=format!(r#"(async()=>{{await CodeGhostCore.initializeNativeCore();
            return JSON.stringify(await CodeGhostCore.executeHeadless({{prompt:'处理 sample.txt 后回答一句话',workspace:{path},allowWrite:{write_round},outputFormat:'json',maxRounds:3}},
                {{resolveModel:()=>({{providerId:'qwen',model:'qwen-plus',apiKey:'fixture-key'}})}}));}})()"#);
        // 此夹具验证普通原生命令路径；沙箱路径另行验收，不能借此声称已验证。
        let value=tauri::async_runtime::block_on(evaluate_with_command_policy(&source,&data,Some(&workspace),write_round,false,Arc::new(AtomicBool::new(false)),Duration::from_secs(8)));
        server.join().unwrap();
        let value=value.unwrap();
        if write_round {
            assert_eq!(std::fs::read_to_string(workspace.join("sample.txt")).unwrap(), "真实 Agent 原生写入", "{value}");
            let shared=WorkspaceState::new(workspace.clone());
            let checkpoints=crate::checkpoint::list_at(&shared,None).unwrap();
            assert!(!checkpoints.is_empty(),"必须在真实 Agent 写入前记录检查点");
            crate::checkpoint::restore_at(&shared,None,&checkpoints[0].run_id,None).unwrap();
            assert_eq!(std::fs::read_to_string(workspace.join("sample.txt")).unwrap(), "仅存在于真实文件中的鹈鹕内容");
        }
        if success {
            assert_eq!(value["exitCode"],if write_round && !verify_round { 1 } else { 0 },"{value}");
            if verify_round {
                assert_eq!(value["payload"]["session"]["lastVerification"]["status"],"passed","{value}");
            }
            if write_round && !verify_round {
                assert_eq!(value["success"],false);
                assert_eq!(value["payload"]["completion"]["reason"],"改动尚未验证");
            }
            let expected_text = if write_round && !verify_round {
                "当前任务仍有未完成证据，尚不能标记完成。\n\n改动尚未通过必需验证，已保留为未验证，不作为已完成交付。\n\n原生链路回复"
            } else { "原生链路回复" };
            assert_eq!(value["text"], expected_text, "{value}");
        } else {
            assert_eq!(value["exitCode"],4,"{value}");
            assert!(value["text"].as_str().unwrap().starts_with("API_401"),"{value}");
        }
    }
    #[test]
    fn real_agent_in_quickjs_preserves_provider_failure() {
        let directory=tempfile::tempdir().unwrap();
        let workspace=directory.path().join("workspace");std::fs::create_dir(&workspace).unwrap();
        let path=serde_json::to_string(&workspace.to_string_lossy()).unwrap();
        let source=format!(r#"(async()=>{{
            await CodeGhostCore.initializeNativeCore();
            let requests=0;globalThis.fetch=async()=>{{requests++;return new Response('{{"error":{{"message":"fixture rejected"}}}}',{{status:401}});}};
            const result=await CodeGhostCore.executeHeadless({{prompt:'只回答一句话',workspace:{path},allowWrite:false,outputFormat:'json',maxRounds:1}},
                {{resolveModel:()=>({{providerId:'qwen',model:'qwen-plus',apiKey:'fixture-key'}})}});
            return JSON.stringify({{result,requests}});
        }})()"#);
        let value=tauri::async_runtime::block_on(evaluate_scoped(&source,&directory.path().join("data"),Some(&workspace),Arc::new(AtomicBool::new(false)),Duration::from_secs(10))).unwrap();
        assert_eq!(value["result"]["exitCode"],4,"{value}");
        assert_eq!(value["requests"],1,"{value}");
    }
    #[test]
    fn real_agent_in_quickjs_reports_missing_credentials_without_network() {
        let directory=tempfile::tempdir().unwrap();
        let workspace=directory.path().join("workspace");std::fs::create_dir(&workspace).unwrap();
        let path=serde_json::to_string(&workspace.to_string_lossy()).unwrap();
        let source=format!(r#"(async()=>{{
            await CodeGhostCore.initializeNativeCore();
            const commands=[];const nativeInvoke=globalThis.invoke;globalThis.invoke=(command,args)=>{{commands.push(command);return nativeInvoke(command,args);}};
            let requests=0; globalThis.fetch=async()=>{{requests++;throw Error('不允许外发请求');}};
            const result=await CodeGhostCore.executeHeadless({{prompt:'只回答一句话',workspace:{path},allowWrite:false,outputFormat:'json',maxRounds:1}},
                {{resolveModel:()=>({{providerId:'qwen',model:'qwen-plus',apiKey:''}})}});
            return JSON.stringify({{result,requests,commands}});
        }})()"#);
        let value=tauri::async_runtime::block_on(evaluate_scoped(&source,&directory.path().join("data"),Some(&workspace),Arc::new(AtomicBool::new(false)),Duration::from_secs(10))).unwrap();
        assert_eq!(value["result"]["exitCode"],3,"{value}");
        assert_eq!(value["requests"],0);
    }
    #[test]
    fn native_git_bridge_reads_real_repository_without_authorizing_mutations() {
        let directory = tempfile::tempdir().unwrap();
        let workspace = directory.path().join("repo");
        std::fs::create_dir(&workspace).unwrap();
        let output = crate::process_command::background_command("git").args(["init", "--quiet"]).current_dir(&workspace).output().unwrap();
        assert!(output.status.success());
        std::fs::write(workspace.join("sample.txt"), "native git fixture\n").unwrap();
        let source = r#"(async()=>{
            const status=await invoke('git_status',{repoPath:'.'});
            const files=await invoke('git_list_files',{repoPath:'.',limit:1});
            const diff=await invoke('git_diff',{repoPath:'.',filePath:'sample.txt'});
            const escape=await invoke('git_status',{repoPath:'..'});
            let denied=false; try { await invoke('git_commit',{repoPath:'.',message:'不得提交'}); } catch { denied=true; }
            return JSON.stringify({status,files,diff,escape,denied});
        })()"#;
        let result=tauri::async_runtime::block_on(evaluate_scoped(source,&directory.path().join("data"),Some(&workspace),Arc::new(AtomicBool::new(false)),Duration::from_secs(10))).unwrap();
        assert_eq!(result["status"]["success"],true,"{result}");
        assert_eq!(result["status"]["data"]["is_clean"],false);
        assert_eq!(result["files"]["data"],json!(["sample.txt"]));
        assert_eq!(result["diff"]["success"],true,"{result}");
        assert!(result["diff"]["data"].as_str().unwrap().contains("+native git fixture"));
        assert_eq!(result["escape"]["success"],false);
        assert_eq!(result["denied"],true);
        assert!(!workspace.join(".git/index").exists());
    }
    #[test]
    fn native_git_staged_diff_excludes_worktree_and_keeps_index() {
        let directory=tempfile::tempdir().unwrap();
        let repo=directory.path().join("repo");std::fs::create_dir(&repo).unwrap();
        for args in [vec!["init","--quiet"],vec!["config","user.email","fixture@codeghost.local"],vec!["config","user.name","Fixture"]] {
            assert!(crate::process_command::background_command("git").args(args).current_dir(&repo).status().unwrap().success());
        }
        std::fs::write(repo.join("sample.txt"),"staged-only\n").unwrap();
        assert!(crate::process_command::background_command("git").args(["add","sample.txt"]).current_dir(&repo).status().unwrap().success());
        std::fs::write(repo.join("sample.txt"),"unstaged-only\n").unwrap();
        std::fs::write(repo.join("new.txt"),"untracked-only\n").unwrap();
        let index=std::fs::read(repo.join(".git/index")).unwrap();
        let source=r#"(async()=>{
          const all=await invoke('git_diff',{repoPath:'.',staged:true});
          const file=await invoke('git_diff',{repoPath:'.',filePath:'sample.txt',staged:true});
          let invalid=false;try{await invoke('git_diff',{repoPath:'.',staged:'true'});}catch{invalid=true;}
          return JSON.stringify({all,file,invalid});
        })()"#;
        let result=tauri::async_runtime::block_on(evaluate_scoped(source,&directory.path().join("data"),Some(&repo),Arc::new(AtomicBool::new(false)),Duration::from_secs(10))).unwrap();
        for key in ["all","file"] {
            assert_eq!(result[key]["success"],true);
            let patch=result[key]["data"].as_str().unwrap();
            assert!(patch.contains("+staged-only"));
            assert!(!patch.contains("unstaged-only") && !patch.contains("untracked-only"));
        }
        assert_eq!(result["invalid"],true);
        assert_eq!(index,std::fs::read(repo.join(".git/index")).unwrap());
        assert_eq!(std::fs::read_to_string(repo.join("sample.txt")).unwrap(),"unstaged-only\n");
    }
    #[test]
    fn native_git_stage_file_requires_write_authority_and_preserves_boundary() {
        let directory = tempfile::tempdir().unwrap();
        let repo = directory.path().join("repo");
        std::fs::create_dir(&repo).unwrap();
        let outside = directory.path().join("outside.txt");
        for args in [vec!["init", "--quiet"]] {
            assert!(crate::process_command::background_command("git").args(args).current_dir(&repo).status().unwrap().success());
        }
        std::fs::write(repo.join("sample.txt"), "stage me\n").unwrap();
        std::fs::write(&outside, "outside\n").unwrap();
        let denied_source = r#"(async()=>{
            let denied=false;
            try { await invoke('git_stage_file',{repoPath:'.',filePath:'sample.txt'}); } catch { denied=true; }
            return JSON.stringify({denied});
        })()"#;
        let denied = tauri::async_runtime::block_on(evaluate_with_command_policy(
            denied_source,
            &directory.path().join("data"),
            Some(&repo),
            false,
            false,
            Arc::new(AtomicBool::new(false)),
            Duration::from_secs(5),
        )).unwrap();
        assert_eq!(denied["denied"], true);
        assert!(!repo.join(".git/index").exists());

        let allowed_source = r#"(async()=>{
            const staged=await invoke('git_stage_file',{repoPath:'.',filePath:'sample.txt'});
            const escape=await invoke('git_stage_file',{repoPath:'.',filePath:'../outside.txt'});
            let invalid=false;
            try { await invoke('git_stage_file',{repoPath:'.',filePath:42}); } catch { invalid=true; }
            return JSON.stringify({staged,escape,invalid});
        })()"#;
        let allowed = tauri::async_runtime::block_on(evaluate_with_command_policy(
            allowed_source,
            &directory.path().join("data"),
            Some(&repo),
            true,
            false,
            Arc::new(AtomicBool::new(false)),
            Duration::from_secs(5),
        )).unwrap();
        assert_eq!(allowed["staged"]["success"], true, "{allowed}");
        assert!(allowed["staged"]["data"].as_str().unwrap().contains("sample.txt"));
        assert_eq!(allowed["escape"]["success"], false, "{allowed}");
        assert_eq!(allowed["invalid"], true);
        assert!(repo.join(".git/index").exists());
        let cached = crate::process_command::background_command("git")
            .args(["diff", "--cached", "--name-only"])
            .current_dir(&repo)
            .output()
            .unwrap();
        assert!(cached.status.success());
        assert_eq!(String::from_utf8_lossy(&cached.stdout).trim(), "sample.txt");
        assert_eq!(std::fs::read_to_string(repo.join("sample.txt")).unwrap(), "stage me\n");
    }

    #[test]
    fn native_search_reuses_gui_filters_limits_and_workspace_boundary() {
        let directory = tempfile::tempdir().unwrap();
        let workspace = directory.path().join("workspace");
        std::fs::create_dir(&workspace).unwrap();
        std::fs::write(workspace.join("sample.txt"), "鹈鹕一\n鹈鹕二\n").unwrap();
        std::fs::write(workspace.join(".gitignore"), "hidden.txt\n").unwrap();
        std::fs::write(workspace.join("hidden.txt"), "鹈鹕隐藏\n").unwrap();
        std::fs::write(directory.path().join("outside.txt"), "鹈鹕越界\n").unwrap();
        let source = r#"(async()=>{
            const all=await invoke('search_content',{pattern:'鹈鹕'});
            const limited=await invoke('search_content',{pattern:'鹈鹕',maxResults:1});
            const invalid=await invoke('search_content',{pattern:'['});
            const escape=await invoke('search_content',{pattern:'鹈鹕',path:'../outside.txt'});
            const environment=await invoke('get_runtime_environment');
            const rejected=[];
            for(const args of [{pattern:'a',maxResults:-1},{pattern:'a',maxResults:1.5},{pattern:'a',path:42}]) {
                try { await invoke('search_content',args); rejected.push(false); } catch { rejected.push(true); }
            }
            return JSON.stringify({all,limited,invalid,escape,environment,rejected});
        })()"#;
        let result=tauri::async_runtime::block_on(evaluate_scoped(source,&directory.path().join("data"),Some(&workspace),Arc::new(AtomicBool::new(false)),Duration::from_secs(5))).unwrap();
        assert_eq!(result["all"]["data"].as_array().unwrap().len(),2);
        assert_eq!(result["limited"]["data"].as_array().unwrap().len(),1);
        assert_eq!(result["all"]["data"][0]["path"],"sample.txt");
        assert_eq!(result["invalid"]["success"],false);
        assert_eq!(result["escape"]["success"],false);
        assert_eq!(result["rejected"],json!([true,true,true]));
        assert_eq!(result["environment"]["os"],std::env::consts::OS);
        assert_eq!(result["environment"].as_object().unwrap().len(),5);
    }
    #[test]
    fn native_file_bridge_reuses_workspace_boundary_and_bounded_reads() {
        let directory=tempfile::tempdir().unwrap();
        let workspace=directory.path().join("workspace");std::fs::create_dir(&workspace).unwrap();
        std::fs::write(workspace.join("sample.txt"),"鹈鹕源码\n").unwrap();
        std::fs::write(directory.path().join("outside.txt"),"不可读取").unwrap();
        std::fs::File::create(workspace.join("large.txt")).unwrap().set_len(2*1024*1024+1).unwrap();
        let outside=serde_json::to_string(&directory.path().to_string_lossy()).unwrap();
        let source=format!(r#"(async()=>{{
            const cwd=await invoke('get_cwd');
            const file=await invoke('read_file',{{path:'sample.txt'}});
            const exists=await invoke('path_exists',{{path:'sample.txt'}});
            const missing=await invoke('path_exists',{{path:'missing.txt'}});
            const existsEscape=await invoke('path_exists',{{path:'../outside.txt'}});
            const existsOverride=await invoke('path_exists',{{path:'outside.txt',workspacePath:{outside}}});
            const list=await invoke('list_dir',{{path:'.'}});
            const escape=await invoke('read_file',{{path:'../outside.txt'}});
            const override=await invoke('read_file',{{path:'outside.txt',workspacePath:{outside}}});
            const large=await invoke('read_file',{{path:'large.txt'}});
            let writeDenied=false;try{{await invoke('write_file',{{path:'new.txt',content:'不应写入'}});}}catch{{writeDenied=true;}}
            return JSON.stringify({{cwd,file,list,escape,override,large,writeDenied,exists,missing,existsEscape,existsOverride}});
        }})()"#);
        let result=tauri::async_runtime::block_on(evaluate_scoped(&source,&directory.path().join("app-data"),Some(&workspace),Arc::new(AtomicBool::new(false)),Duration::from_secs(5))).unwrap();
        assert_eq!(result["file"]["data"],"鹈鹕源码\n");
        assert_eq!(result["exists"]["success"],true);
        assert_eq!(result["exists"]["data"],true);
        assert_eq!(result["missing"]["success"],true);
        assert_eq!(result["missing"]["data"],false);
        for key in ["existsEscape","existsOverride"] { assert_eq!(result[key]["success"],false,"{key}: {result}"); }
        assert_eq!(result["cwd"]["data"],workspace.canonicalize().unwrap().to_string_lossy().as_ref());
        assert!(result["list"]["data"].as_array().unwrap().iter().any(|entry|entry["name"]=="sample.txt"));
        for key in ["escape","override","large"] { assert_eq!(result[key]["success"],false,"{key}: {result}"); }
        assert_eq!(result["writeDenied"],true);
        assert!(!workspace.join("new.txt").exists());
    }

    #[test]
    fn native_project_manifest_pages_and_reads_all_fixture_sources() {
        let directory = tempfile::tempdir().unwrap();
        let workspace = directory.path().join("workspace");
        std::fs::create_dir(&workspace).unwrap();
        for index in 0..17 {
            let filename = format!("source-{index:02}.ts");
            std::fs::write(workspace.join(filename), format!("fixture source {index}")).unwrap();
        }
        std::fs::write(workspace.join(".env"), "synthetic secret").unwrap();
        let outside = json!(directory.path().to_string_lossy());
        let source = format!(r#"(async()=>{{
            const root=(await invoke('get_cwd')).data;
            let offset=0;let snapshot;const files=[];let pages=0;
            do{{
                const page=await invoke('list_project_files',{{workspacePath:root,offset,limit:4,snapshot}});
                if(!page.scan_complete||page.total!==17)throw Error('清单未完成');
                snapshot=page.snapshot;offset=page.next_offset;pages++;
                for(const file of page.files){{
                    const read=await invoke('read_file',{{path:file.path,workspacePath:root}});
                    if(!read.success||!read.data.startsWith('fixture source '))throw Error('正文未读');
                    files.push(file.path);
                }}
            }}while(offset!==null);
            let denied=0;
            for(const args of [{{workspacePath:{outside},offset:0,limit:4}},{{workspacePath:root,offset:-1,limit:4}},{{workspacePath:root,offset:4,limit:4}}]){{
                try{{await invoke('list_project_files',args);}}catch{{denied++;}}
            }}
            return JSON.stringify({{pages,files,denied}});
        }})()"#);
        let result = tauri::async_runtime::block_on(evaluate_scoped(
            &source, &directory.path().join("app-data"), Some(&workspace),
            Arc::new(AtomicBool::new(false)), Duration::from_secs(8),
        )).unwrap();
        assert_eq!(result["pages"], 5);
        assert_eq!(result["denied"], 3);
        let files = result["files"].as_array().unwrap();
        assert_eq!(files.len(), 17);
        assert_eq!(files.first().unwrap(), "source-00.ts");
        assert_eq!(files.last().unwrap(), "source-16.ts");
    }

    #[test]
    fn native_file_bridge_rejects_absent_or_invalid_workspace() {
        let directory=tempfile::tempdir().unwrap();
        let source="(async()=>{return JSON.stringify(await invoke('get_cwd'));})()";
        let error=tauri::async_runtime::block_on(evaluate(source,directory.path())).unwrap_err();
        assert!(error.contains("未授权任务工作区"),"{error}");
        for root in [Path::new("relative"),directory.path().join("missing").as_path()] {
            assert!(tauri::async_runtime::block_on(evaluate_scoped(source,directory.path(),Some(root),Arc::new(AtomicBool::new(false)),Duration::from_secs(5))).is_err());
        }
    }
    #[test]
    fn shared_headless_executor_prepares_and_persists_session_in_native_runtime() {
        let directory = tempfile::tempdir().unwrap();
        let source = r#"(async()=>{
            await CodeGhostCore.initializeNativeCore(); const events=[]; const snapshots=[];
            const request=CodeGhostCore.parseHeadlessRequest(JSON.stringify({prompt:'只读夹具任务',workspace:'D:/fixture'}));
            const result=await CodeGhostCore.executeHeadless(request,{
                checkpoint:false,
                resolveModel:()=>({providerId:'fixture',model:'fixture'}),
                onEvent:event=>events.push(event.type),
                persistSession:async session=>{
                    snapshots.push(session);
                    await CodeGhostCore.persistNativeSession(session);
                },
                run:async(prompt,options)=>{
                    if(options.allowedTools.includes('write_file')||!options.allowedTools.includes('read_file'))throw Error('只读工具策略丢失');
                    options.onStream('夹具输出');
                    return {text:'夹具完成',providerId:'fixture',model:'fixture',usage:{inputTokens:0,outputTokens:0}};
                },
            });
            if(!result.success)throw Error(result.text);
            if(snapshots[0]===snapshots.at(-1)||snapshots[0].messages.some(m=>m.text==='夹具完成'))throw Error('早期会话快照被后续结果污染');
            await CodeGhostCore.flushNativeCore();
            return JSON.stringify({success:result.success,events,snapshots:snapshots.length});
        })()"#;
        let result=tauri::async_runtime::block_on(evaluate(source,directory.path())).unwrap();
        assert_eq!(result["success"],true);
        assert!(result["events"].as_array().unwrap().iter().any(|v|v=="text"));
        assert!(result["snapshots"].as_u64().unwrap()>=2);
        let store=PersistentKvStore::from_app_data(directory.path()).unwrap();
        let sessions: Value=serde_json::from_str(&store.get("codeghost.sessions").unwrap().unwrap()).unwrap();
        assert_eq!(sessions["work"][0]["workspacePath"],"D:/fixture");
        assert!(sessions["work"][0]["messages"].as_array().unwrap().iter().any(|m|m["text"]=="夹具完成"));
    }
    #[test]
    fn clone_preserves_cycles_types_and_rejects_lossy_shortcuts() {
        let directory = tempfile::tempdir().unwrap();
        let source = r#"(async()=>{
            const assert=(v,m)=>{if(!v)throw Error(m);};
            const value={text:'鹈鹕',data:new Uint8Array([0,255,128]),date:new Date(123),big:123n,map:new Map(),set:new Set(),missing:undefined};
            value.self=value;value.map.set(value,value.data);value.set.add(value);
            const clone=structuredClone(value);value.data[0]=9;
            assert(clone!==value&&clone.self===clone,'循环引用');
            assert(clone.data[0]===0&&clone.data[1]===255,'字节快照');
            assert(clone.map.get(clone)===clone.data&&clone.set.has(clone),'集合引用');
            assert(clone.date.getTime()===123&&clone.big===123n&&'missing' in clone,'非 JSON 类型');
            const proto=structuredClone(JSON.parse('{"__proto__":{"polluted":true}}'));
            assert(Object.hasOwn(proto,'__proto__')&&!({}).polluted,'原型污染');
            let denied=false;try{structuredClone({fn:()=>{}},{lossy:true});}catch(error){denied=error.name==='DataCloneError';}
            assert(denied,'不能静默丢弃函数');
            let transfer=false;try{structuredClone(value.data.buffer,{transfer:[value.data.buffer]});}catch(error){transfer=error.name==='NotSupportedError';}
            assert(transfer&&value.data.byteLength===3,'不能假装转移缓冲区');
            return JSON.stringify({passed:true});
        })()"#;
        let result=tauri::async_runtime::block_on(evaluate(source,directory.path())).unwrap();
        assert_eq!(result["passed"],true);
    }
    #[test]
    fn shared_core_hydrates_flushes_and_restarts_against_native_store() {
        let directory = tempfile::tempdir().unwrap();
        let store = PersistentKvStore::from_app_data(directory.path()).unwrap();
        store.set("codeghost.native-fixture", "桌面保存").unwrap();
        let source = r#"(async()=>{
            await CodeGhostCore.initializeNativeCore();
            const before=localStorage.getItem('codeghost.native-fixture');
            localStorage.setItem('codeghost.native-fixture','命令行保存');
            let denied=false;try{localStorage.setItem('codeghost.key.fixture','不应保存');}catch{denied=true;}
            await CodeGhostCore.flushNativeCore();
            localStorage.clear();
            const afterClear=localStorage.getItem('codeghost.native-fixture');
            return JSON.stringify({before,denied,afterClear});
        })()"#;
        let result = tauri::async_runtime::block_on(evaluate(source, directory.path())).unwrap();
        assert_eq!(result,json!({"before":"桌面保存","denied":true,"afterClear":"命令行保存"}));
        assert_eq!(store.get("codeghost.native-fixture").unwrap().as_deref(),Some("命令行保存"));
        assert!(!directory.path().join("persistent-kv/codeghost__key__fixture.json").exists());
        let source = r#"(async()=>{await CodeGhostCore.initializeNativeCore();return JSON.stringify({value:localStorage.getItem('codeghost.native-fixture')});})()"#;
        let result = tauri::async_runtime::block_on(evaluate(source,directory.path())).unwrap();
        assert_eq!(result["value"],"命令行保存");
    }

    #[test]
    fn failed_native_hydration_blocks_core_initialization() {
        let directory = tempfile::tempdir().unwrap();
        let store = PersistentKvStore::from_app_data(directory.path()).unwrap();
        store.set("codeghost.native-fixture", "保留原数据").unwrap();
        std::fs::create_dir(directory.path().join("persistent-kv/codeghost__unreadable.json")).unwrap();
        let source = r#"(async()=>{await CodeGhostCore.initializeNativeCore();return 'null';})()"#;
        let error = tauri::async_runtime::block_on(evaluate(source,directory.path())).unwrap_err();
        assert!(error.contains("原生存储初始化未完成"),"{error}");
        assert_eq!(store.get("codeghost.native-fixture").unwrap().as_deref(),Some("保留原数据"));
    }
    #[test]
    fn response_headers_and_consumption_follow_stream_state() {
        let directory = tempfile::tempdir().unwrap();
        let result = tauri::async_runtime::block_on(evaluate(r#"(async()=>{
            const assert=(v,m)=>{if(!v)throw Error(m);};
            const headers=new Headers([['X-Test',' one '],['x-test','two'],['Set-Cookie','a=1'],['Set-Cookie','b=2']]);
            assert(headers.get('X-TEST')==='one, two','重复头');
            assert(headers.getSetCookie().length===2,'cookie 头');
            let invalid=false;try{headers.set('x','a\r\nb');}catch{invalid=true;}assert(invalid,'拒绝注入');
            const response=new Response('{"text":"鹈鹕🚲"}',{status:429,headers});
            assert(!response.ok&&!response.bodyUsed,'状态'); const clone=response.clone();
            assert((await clone.json()).text==='鹈鹕🚲','克隆内容');
            assert(!response.bodyUsed,'克隆不消费原体');
            const reader=response.body.getReader();assert(!response.bodyUsed,'锁定不是消费');
            let locked=false;try{response.clone();}catch{locked=true;}assert(locked,'锁定不能克隆');
            await reader.read();reader.releaseLock();assert(response.bodyUsed,'直接 reader 消费');
            let consumed=false;try{await response.text();}catch{consumed=true;}assert(consumed,'不可二次读取');
            const piped=new Response('pipe');await piped.body.pipeTo(new WritableStream({write(){}}));assert(piped.bodyUsed,'pipe 消费');
            const cancelled=new Response('cancel');await cancelled.body.cancel();assert(cancelled.bodyUsed,'cancel 消费');
            const empty=new Response(null,{status:204});assert(await empty.text()===''&&!empty.bodyUsed,'空体');
            let aborted=false;const reason={stop:true};try{await fetch('https://example.invalid',{signal:AbortSignal.abort(reason)});}catch(error){aborted=error===reason;}assert(aborted,'预取消原因');
            return JSON.stringify({passed:true});
        })()"#, directory.path())).unwrap();
        assert_eq!(result["passed"], true);
    }
    #[test]
    fn abort_signals_preserve_reason_events_and_composition() {
        let directory = tempfile::tempdir().unwrap();
        let result = tauri::async_runtime::block_on(evaluate(r#"(async()=>{
            const assert=(value,message)=>{if(!value)throw Error(message);};
            const first=new AbortController(), second=new AbortController();
            const combined=AbortSignal.any([first.signal,second.signal,first.signal]);
            const child=AbortSignal.any([combined]); const reason={why:'取消请求'};
            let once=0,removed=0,attribute=0; const remove=()=>removed++;
            combined.addEventListener('abort',()=>once++,{once:true});
            combined.addEventListener('abort',remove); combined.removeEventListener('abort',remove);
            combined.onabort=()=>attribute++;
            first.signal.dispatchEvent(new Event('abort'));
            assert(!combined.aborted,'合成事件不能改变取消状态');
            second.signal.addEventListener('abort',()=>assert(child.aborted,'先设置依赖信号的状态'));
            second.abort(reason); second.abort('不能覆盖');
            assert(combined.reason===reason&&child.reason===reason,'原因必须保持引用');
            let thrown;try{child.throwIfAborted();}catch(error){thrown=error;}
            assert(thrown===reason,'throwIfAborted 保留原因');
            combined.dispatchEvent(new Event('abort'));
            assert(once===1&&removed===0&&attribute===2,'事件监听器语义错误');
            assert(AbortSignal.any([second.signal,first.signal]).reason===reason,'预先取消');
            assert(!AbortSignal.any([]).aborted,'空组合');
            let invalid=false;try{AbortSignal.any([second.signal,{}]);}catch(error){invalid=error instanceof TypeError;}
            assert(invalid,'预取消也必须检查全部输入');
            const defaultReason=AbortSignal.abort().reason;
            assert(defaultReason.name==='AbortError'&&defaultReason.code===20,'默认取消异常');
            const timeout=AbortSignal.timeout(2);
            await new Promise(resolve=>timeout.addEventListener('abort',resolve,{once:true}));
            assert(timeout.reason.name==='TimeoutError'&&timeout.reason.code===23,'超时原因');
            return JSON.stringify({passed:true});
        })()"#, directory.path())).unwrap();
        assert_eq!(result["passed"], true);
    }
    #[test]
    fn native_timers_deliver_arguments_cancel_and_release_waits() {
        let directory = tempfile::tempdir().unwrap();
        let result = tauri::async_runtime::block_on(evaluate(r#"(async()=>{
            const events=[];
            const cancelled=setTimeout(()=>events.push('错误'),0); clearInterval(cancelled);
            for(let i=0;i<5000;i++){const id=setTimeout(()=>{},100000);clearTimeout(id);}
            let rejected=false;try{setTimeout('unsafe()',0);}catch(error){rejected=error instanceof TypeError;}
            await new Promise(resolve=>{
                let count=0; const interval=setInterval((arg)=>{
                    events.push(arg); if(++count===2){clearTimeout(interval);resolve();}
                },2,'周期');
            });
            await new Promise(resolve=>setTimeout((a,b)=>{events.push(a+b);resolve();},3,'鹈鹕','🚲'));
            return JSON.stringify({events,rejected});
        })()"#, directory.path())).unwrap();
        assert_eq!(result, json!({"events":["周期","周期","鹈鹕🚲"],"rejected":true}));
    }

    #[test]
    fn timer_callback_errors_stop_waiting_runtime_with_stack() {
        let directory = tempfile::tempdir().unwrap();
        for callback in ["()=>{throw new Error('定时器夹具错误');}", "async()=>{throw new Error('定时器夹具错误');}"] {
            let source = format!("(async()=>{{\nsetTimeout({callback},1);\nawait new Promise(()=>{{}});return 'null';}})()");
            let error = tauri::async_runtime::block_on(evaluate(&source,directory.path())).unwrap_err();
            assert!(error.contains("定时器回调失败"),"{error}");
            assert!(error.contains("定时器夹具错误"),"{error}");
            assert!(error.contains(":2"),"{error}");
        }
    }
    #[test]
    fn embedded_core_and_streams_execute_without_external_modules() {
        let directory = tempfile::tempdir().unwrap();
        let result = tauri::async_runtime::block_on(evaluate(r#"(async()=>{
            const request = CodeGhostCore.parseHeadlessRequest(JSON.stringify({prompt:'读取项目',workspace:'fixture'}));
            if (CodeGhostCore.toolsForHeadless(request).includes('write_file')) throw Error('默认只读策略失效');
            let cancelled = false;
            const stream = new ReadableStream({start(controller){controller.enqueue(new TextEncoder().encode('鹈鹕'));},cancel(){cancelled=true;}});
            const reader = stream.getReader();
            let locked=false; try{stream.getReader();}catch{locked=true;}
            const first = await reader.read();
            const text = new TextDecoder().decode(first.value);
            await reader.cancel(); reader.releaseLock();
            return JSON.stringify({text,locked,cancelled,core:typeof CodeGhostCore.executeHeadless});
        })()"#, directory.path())).unwrap();
        assert_eq!(result, json!({"text":"鹈鹕","locked":true,"cancelled":true,"core":"function"}));
    }
    #[test]
    fn utf8_codec_preserves_chinese_emoji_streaming_and_error_policy() {
        let directory = tempfile::tempdir().unwrap();
        let value = tauri::async_runtime::block_on(evaluate(r#"(async () => {
            const assert = (value, message) => {if (!value) throw Error(message);};
            const encoder = new TextEncoder();
            const text = 'data: 鹈鹕🚲\n\n';
            const bytes = encoder.encode(text);
            assert(JSON.stringify([...encoder.encode('\u0000AZ\u007f')]) === '[0,65,90,127]', 'ASCII 编码字节错误');
            const mutable = encoder.encode('ab'); mutable[0] = 99;
            assert(encoder.encode('ab')[0] === 97, '编码结果共享缓冲区');
            const offsetBytes = Uint8Array.of(65,195,169,66);
            assert(new TextDecoder().decode(offsetBytes.subarray(1,3)) === 'é', '子数组偏移错误');
            const largeAscii = 'x'.repeat(1048576), largeBytes = encoder.encode(largeAscii);
            assert(largeBytes.length === largeAscii.length && new TextDecoder().decode(largeBytes) === largeAscii, '大文本编码往返错误');
            assert(encoder.encode().length === 0 && new TextDecoder().decode() === '', '空缓冲区处理错误');
            for (let cut = 0; cut <= bytes.length; cut++) {
                const decoder = new TextDecoder();
                const result = decoder.decode(bytes.subarray(0,cut), {stream:true}) + decoder.decode(bytes.subarray(cut), {stream:true}) + decoder.decode();
                assert(result === text, '分片截断字符：'+cut);
            }
            let result = '', decoder = new TextDecoder();
            for (const byte of bytes) result += decoder.decode(Uint8Array.of(byte), {stream:true});
            assert(result + decoder.decode() === text, '逐字节解码失败');
            assert(new TextDecoder().decode(encoder.encode('\ud800x\udc00')) === '\ufffdx\ufffd', '孤立代理项未替换');
            const backing = new Uint8Array(8).fill(173), destination = backing.subarray(1,5);
            const filled = encoder.encodeInto('🚲a', destination);
            assert(filled.read === 2 && filled.written === 4 && backing[0] === 173 && backing[5] === 173, 'encodeInto 边界失效');
            assert(encoder.encodeInto('🚲', new Uint8Array(3)).written === 0, 'encodeInto 截断码点');
            const bom = Uint8Array.of(239,187,191,97);
            assert(new TextDecoder().decode(bom) === 'a', 'BOM 默认处理错误');
            assert(new TextDecoder('utf-8',{ignoreBOM:true}).decode(bom) === '\ufeffa', 'ignoreBOM 错误');
            const strict = new TextDecoder('utf8',{fatal:true});
            assert(strict.decode(Uint8Array.of(240,159),{stream:true}) === '', '不完整输入应暂存');
            let rejected = false;
            try { strict.decode(); } catch(e) { rejected = e instanceof TypeError; }
            assert(rejected && strict.decode(Uint8Array.of(97)) === 'a', '严格解码失败或复位失败');
            assert(new TextDecoder().decode(Uint8Array.of(255,97)) === '\ufffda', '宽容解码错误');
            assert(new TextDecoder().decode(new DataView(Uint8Array.of(0,97,0).buffer,1,1)) === 'a', 'BufferSource 偏移错误');
            return JSON.stringify({cuts:bytes.length+1,roundTrip:true});
        })()"#, directory.path())).unwrap();
        assert_eq!(value["roundTrip"], true);
        assert!(value["cuts"].as_u64().unwrap() > 10);
    }
    #[test]
    fn deadline_interrupts_busy_loop_and_unsettled_promise() {
        let directory = tempfile::tempdir().unwrap();
        for source in ["(async()=>{while(true) {}})()", "new Promise(()=>{})"] {
            let started = Instant::now();
            let error = tauri::async_runtime::block_on(evaluate_controlled(
                source,
                directory.path(),
                Arc::new(AtomicBool::new(false)),
                Duration::from_millis(40),
            ))
            .unwrap_err();
            assert!(error.contains("时间限制"), "{error}");
            assert!(started.elapsed() < Duration::from_secs(2));
        }
    }

    #[test]
    fn cancellation_interrupts_js_and_prevents_starting_cancelled_run() {
        let directory = tempfile::tempdir().unwrap();
        for source in ["(async()=>{while(true) {}})()", "new Promise(()=>{})"] {
            let cancelled = Arc::new(AtomicBool::new(false));
            let signal = cancelled.clone();
            let worker = std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(40));
                signal.store(true, Ordering::Release);
            });
            let error = tauri::async_runtime::block_on(evaluate_controlled(
                source,
                directory.path(),
                cancelled,
                Duration::from_secs(2),
            ))
            .unwrap_err();
            worker.join().unwrap();
            assert!(error.contains("用户中断"), "{error}");
        }
        let untouched = directory.path().join("not-created");
        let error = tauri::async_runtime::block_on(evaluate_controlled(
            "(async()=>JSON.stringify(true))()",
            &untouched,
            Arc::new(AtomicBool::new(true)),
            Duration::from_secs(1),
        ))
        .unwrap_err();
        assert!(error.contains("用户中断"));
        assert!(!untouched.exists());
    }
    #[test]
    fn graceful_cancellation_saves_state_but_refuses_new_workspace_writes() {
        let directory = tempfile::tempdir().unwrap();
        let cancelled = Arc::new(AtomicBool::new(false));
        let signal = cancelled.clone();
        let sink: EventSink = Arc::new(move |_| { signal.store(true, Ordering::Release); Ok(()) });
        let source = r#"(async()=>{
            __codeghostEmitEvent(JSON.stringify({type:'fixture-ready'}));
            while(!__codeghostCancellationRequested())await new Promise(r=>setTimeout(r,5));
            let denied=false;try{await invoke('write_file',{path:'forbidden.txt',content:'must-not-write'});}catch{denied=true;}
            await invoke('persistent_kv_set',{key:'codeghost.fixture-cancel',value:JSON.stringify({denied})});
            return JSON.stringify({exitCode:5,denied});
        })()"#;
        let result=tauri::async_runtime::block_on(evaluate_with_graceful_cli_key(source,directory.path(),Some(directory.path()),true,false,cancelled,Duration::from_secs(5),Some(sink),None)).unwrap();
        assert_eq!(result["exitCode"],5);
        assert_eq!(result["denied"],true);
        assert!(!directory.path().join("forbidden.txt").exists());
        let store=PersistentKvStore::from_app_data(directory.path()).unwrap();
        assert_eq!(store.get("codeghost.fixture-cancel").unwrap().as_deref(),Some("{\"denied\":true}"));
    }

    #[test]
    fn graceful_cancellation_still_interrupts_uncooperative_javascript() {
        let directory=tempfile::tempdir().unwrap();
        for source in ["(async()=>{__codeghostEmitEvent('{\"type\":\"ready\"}');while(true){}})()", "(async()=>{__codeghostEmitEvent('{\"type\":\"ready\"}');await new Promise(()=>{});})()"] {
            let cancelled=Arc::new(AtomicBool::new(false));
            let signal=cancelled.clone();
            let sink:EventSink=Arc::new(move |_|{signal.store(true,Ordering::Release);Ok(())});
            let start=Instant::now();
            let error=tauri::async_runtime::block_on(evaluate_with_graceful_cli_key(source,directory.path(),None,false,false,cancelled,Duration::from_secs(10),Some(sink),None)).unwrap_err();
            assert!(error.contains("用户中断"));
            assert!(start.elapsed()<Duration::from_secs(4));
        }
    }
    #[test]
    fn graceful_headless_abort_preserves_session_and_emits_one_result() {
        let directory=tempfile::tempdir().unwrap();
        let workspace=directory.path().join("workspace");std::fs::create_dir(&workspace).unwrap();
        let data=directory.path().join("data");
        let store=PersistentKvStore::from_app_data(&data).unwrap();
        store.set("codeghost.prefs.v1",r#"{"providerId":"qwen","model":"qwen-plus"}"#).unwrap();
        let cancelled=Arc::new(AtomicBool::new(false));
        let signal=cancelled.clone();
        let events=Arc::new(std::sync::Mutex::new(Vec::<Value>::new()));
        let received=events.clone();
        let sink:EventSink=Arc::new(move |raw|{
            let event:Value=serde_json::from_str(raw).unwrap();
            if event["type"]=="fixture-request" { signal.store(true,Ordering::Release); }
            received.lock().unwrap().push(event);Ok(())
        });
        let request=json!({"prompt":"中断保存测试","workspace":workspace.to_string_lossy(),"allowWrite":false,"outputFormat":"json"}).to_string();
        let source=format!(r#"(async()=>{{
            const original=globalThis.invoke;
            globalThis.invoke=(command,args)=>command==='get_api_key'?Promise.resolve('fixture-only'):original(command,args);
            globalThis.fetch=async(url,init)=>{{
                __codeghostEmitEvent(JSON.stringify({{type:'fixture-request'}}));
                return new Promise((resolve,reject)=>{{init.signal.addEventListener('abort',()=>reject(init.signal.reason),{{once:true}});if(init.signal.aborted)reject(init.signal.reason);}});
            }};
            const controller=new AbortController();
            const timer=setInterval(()=>{{if(__codeghostCancellationRequested())controller.abort(new DOMException('用户中断任务','AbortError'));}},10);
            try{{return JSON.stringify(await CodeGhostCore.runNativeHeadless({request},{{signal:controller.signal,onEvent:event=>__codeghostEmitEvent(JSON.stringify(event))}}));}}
            finally{{clearInterval(timer);}}
        }})()"#,request=json!(request));
        let result=tauri::async_runtime::block_on(evaluate_with_graceful_cli_key(&source,&data,Some(&workspace),false,false,cancelled,Duration::from_secs(8),Some(sink),None)).unwrap();
        assert_eq!(result["exitCode"],5,"{result}");
        let sessions:Value=serde_json::from_str(&store.get("codeghost.sessions").unwrap().unwrap()).unwrap();
        let messages=sessions["work"][0]["messages"].as_array().unwrap();
        assert!(messages.iter().any(|m|m["text"]=="中断保存测试"));
        assert!(messages.iter().any(|m|m["text"].as_str().is_some_and(|t|t.contains("用户中断"))));
        let events=events.lock().unwrap();
        assert_eq!(events.iter().filter(|e|e["type"]=="result").count(),1);
        assert_eq!(events.iter().filter(|e|e["type"]=="fixture-request").count(),1);
    }
    #[test]
    fn rejected_promise_preserves_javascript_line_number() {
        let directory = tempfile::tempdir().unwrap();
        let error = tauri::async_runtime::block_on(evaluate(
            "(async()=>{\nthrow new Error('runtime-line-probe');\n})()",
            directory.path(),
        ))
        .unwrap_err();
        assert!(error.contains("runtime-line-probe"), "{error}");
        assert!(error.contains(":2:"), "{error}");
    }
    #[test]
    fn js_invoke_persists_to_gui_store_and_survives_runtime_restart() {
        let directory = tempfile::tempdir().unwrap();
        let first = tauri::async_runtime::block_on(evaluate(r#"(async () => {
            const pending = invoke('persistent_kv_set', {key:'codeghost.sessions',value:'[]'});
            if (!(pending instanceof Promise)) throw Error('不是 Promise');
            await pending;
            const changed = await invoke('persistent_kv_compare_exchange', {key:'codeghost.sessions',expected:'[]',value:'[{"id":"cli-fixture"}]'});
            let rejected = 0;
            for (const [command,args] of [['unknown',{}], ['persistent_kv_set',{key:'codeghost.key.test',value:'forbidden'}], ['persistent_kv_compare_exchange',{key:'codeghost.sessions',value:null}]]) {
                try { await invoke(command,args); } catch { rejected++; }
            }
            return JSON.stringify({changed:changed.swapped,rejected});
        })()"#, directory.path())).unwrap();
        assert_eq!(first, json!({"changed":true,"rejected":3}));
        let gui = PersistentKvStore::from_app_data(directory.path()).unwrap();
        assert_eq!(
            gui.get("codeghost.sessions").unwrap().as_deref(),
            Some("[{\"id\":\"cli-fixture\"}]")
        );
        let restarted = tauri::async_runtime::block_on(evaluate("(async()=>JSON.stringify(await invoke('persistent_kv_get',{key:'codeghost.sessions'})))()", directory.path())).unwrap();
        assert_eq!(restarted, json!("[{\"id\":\"cli-fixture\"}]"));
    }
}
