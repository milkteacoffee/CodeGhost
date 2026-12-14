//! Shell 审批前固定命令和环境。仅保留摘要，不把命令正文和环境值写入日志。
use crate::{container_journal as journal, container_policy::ShellBackend, execution_mode::ExecutionMode,
    persistent_kv::PersistentKvStore, workspace::WorkspaceState, terminal::CommandResult};
use serde::{Deserialize, Serialize};
use std::{collections::{BTreeMap, HashMap}, path::PathBuf, sync::{Mutex, atomic::AtomicBool}, time::{Duration, Instant}};
use tauri::Manager;

#[path = "command_entry.rs"]
mod entry;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    pub cmd: String,
    pub args: Vec<String>,
    pub cwd: Option<String>,
    pub timeout_secs: Option<u64>,
    pub env: Option<HashMap<String, String>>,
    pub workspace_path: Option<String>,
    pub track_workspace_changes: Option<bool>,
    pub operation_id: Option<String>,
    pub execution_mode: Option<ExecutionMode>,
}

#[derive(Default)]
pub(crate) struct Registry(Mutex<HashMap<[u8;32], (Instant, Snapshot)>>);

#[derive(PartialEq)]
struct Snapshot {
    root: PathBuf,
    cwd: PathBuf,
    root_identity: same_file::Handle,
    access_root: PathBuf,
    access_identity: Option<same_file::Handle>,
    cwd_identity: Option<same_file::Handle>,
    entry: Option<entry::Script>,
    mode: Option<ExecutionMode>,
    backend: ShellBackend,
    sandboxed: bool,
    digest: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
enum BoundaryKind { AppContainer, Container, Unrestricted, Local }

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Boundary { kind: BoundaryKind, root: String, timeout_secs: u64 }

#[derive(Serialize)]
pub struct Prepared { ticket: String, environment: String, directory: String, boundary: Boundary }

#[derive(Serialize)]
#[serde(untagged)]
pub enum Outcome {
    Executed(CommandResult),
    Refused { not_started: bool, error: String },
}

fn snapshot(store: &PersistentKvStore, workspace: &WorkspaceState, sandbox: bool, req: &Request) -> Result<Snapshot, String> {
    if workspace.is_read_only() { return Err("只读任务禁止执行命令".into()); }
    if req.cmd.trim().is_empty() || req.args.len() > 4096 || req.env.as_ref().is_some_and(|env| env.len() > 256)
        || req.timeout_secs.is_some_and(|s| !(1..=600).contains(&s))
        || req.operation_id.as_deref().is_some_and(|id| !journal::valid_operation(id)) {
        return Err("命令参数或操作身份无效".into());
    }
    let path = req.workspace_path.as_deref();
    let root = workspace.root_for(path)?;
    let cwd = match &req.cwd { Some(value) => workspace.resolve_existing_for(path, value)?, None => root.clone() };
    if !cwd.is_dir() { return Err("命令工作目录必须是已存在的目录".into()); }
    let backend = journal::configuration(store)?;
    if matches!(backend, ShellBackend::Local {}) && journal::runs(store)?.iter().any(journal::Run::pending) {
        return Err("仍有结果未知的容器，请先在Shell设置核对".into());
    }
    if matches!(backend, ShellBackend::Local {}) && req.execution_mode.is_some()
        && workspace.commands_require_sandbox() && !sandbox {
        return Err("当前项目任务要求系统隔离，沙箱不可用，已拒绝执行".into());
    }
    let env = req.env.as_ref().map(|values| values.iter().collect::<BTreeMap<_,_>>());
    let bytes = serde_json::to_vec(&(&req.cmd, &req.args, &req.cwd, req.timeout_secs, env, &req.workspace_path,
        req.track_workspace_changes, &req.operation_id)).map_err(|_| "无法固定命令参数")?;
    let root_identity = same_file::Handle::from_path(&root).map_err(|_| "无法核对项目目录身份")?;
    let cwd_identity = (cwd != root).then(||same_file::Handle::from_path(&cwd)).transpose().map_err(|_| "无法核对命令工作目录身份")?;
    let container = matches!(backend, ShellBackend::Container { .. });
    let access_root = if container { root.clone() } else { workspace.access_root_for(&root) };
    let access_identity = (access_root != root).then(|| same_file::Handle::from_path(&access_root))
        .transpose().map_err(|_| "无法核对命令授权目录身份")?;
    let entry = entry::capture(&access_root, &cwd, req, container)?;
    Ok(Snapshot { root, cwd, root_identity, access_root, access_identity, cwd_identity, entry, mode: req.execution_mode, backend, sandboxed: sandbox && workspace.commands_require_sandbox(),
        digest: journal::digest(&bytes) })
}

pub fn prepare(store: &PersistentKvStore, workspace: &WorkspaceState, sandbox: bool, req: Request) -> Result<Prepared,String> {
    let ws = workspace.for_execution(req.execution_mode);
    let state = snapshot(store, &ws, sandbox, &req)?;
    let (mut environment, kind) = match &state.backend {
        ShellBackend::Local {} if state.sandboxed =>
            ("本机 · AppContainer · 禁止直接联网".to_owned(), BoundaryKind::AppContainer),
        ShellBackend::Local {} => ("本机 · 无沙箱隔离".to_owned(),
            if ws.commands_require_sandbox() { BoundaryKind::Local } else { BoundaryKind::Unrestricted }),
        ShellBackend::Container { engine, image, .. } =>
            (format!("{engine:?} · 无网络 · {image}"), BoundaryKind::Container),
    };
    let boundary = Boundary {
        kind,
        root: crate::process_command::command_working_directory(&state.access_root).to_string_lossy().into_owned(),
        timeout_secs: crate::terminal::command_timeout_secs(req.timeout_secs),
    };
    if let Some(script) = &state.entry {
        environment.push_str(&format!(" · 入口 SHA-256 {}", &script.digest[..12]));
    }
    let directory = crate::process_command::command_working_directory(&state.cwd).to_string_lossy().into_owned();
    let mut entries = workspace.command_intents.0.lock().map_err(|_|"命令准备状态不可用")?;
    entries.retain(|_, (deadline,_)| *deadline > Instant::now());
    if entries.len() >= 64 { return Err("待确认命令过多，请先完成或取消已有命令".into()); }
    let mut key = [0;32];
    getrandom::fill(&mut key).map_err(|_|"无法生成命令凭据")?;
    entries.insert(key, (Instant::now()+Duration::from_secs(600), state));
    Ok(Prepared { ticket: key.iter().map(|b|format!("{b:02x}")).collect(), environment, directory, boundary })
}

pub fn discard(workspace: &WorkspaceState, ticket: &str) -> Result<(),String> {
    workspace.command_intents.0.lock().map_err(|_|"命令准备状态不可用")?.remove(&crate::run_access::parse_key(ticket)?);
    Ok(())
}

fn take(store: &PersistentKvStore, workspace: &WorkspaceState, sandbox: bool, req: &Request, ticket: &str) -> Result<Snapshot,String> {
    let (deadline, state) = workspace.command_intents.0.lock().map_err(|_|"命令准备状态不可用")?
        .remove(&crate::run_access::parse_key(ticket)?).ok_or("命令凭据已使用、已取消或宿主已重启")?;
    if deadline <= Instant::now() { return Err("命令确认已过期".into()); }
    if state != snapshot(store, workspace, sandbox, req)? {
        return Err("命令、入口文件、目录、任务授权或执行环境已变化，请重新确认".into());
    }
    Ok(state)
}

pub fn execute(store: &PersistentKvStore, base: &WorkspaceState, resources: &crate::system_resources::ResourceState,
    sandbox: bool, req: Request, ticket: &str, cancelled: &AtomicBool) -> Result<Outcome,String> {
    let ws = base.for_execution(req.execution_mode);
    let state = match take(store, &ws, sandbox, &req, ticket) {
        Ok(state) => state,
        Err(error) => return Ok(Outcome::Refused { not_started: true, error: format!("已阻止启动命令：{error}") }),
    };
    let root = Some(state.root.to_str().ok_or("项目路径编码无效")?.to_owned());
    let cwd = Some(state.cwd.to_str().ok_or("工作路径编码无效")?.to_owned());
    let result = match &state.backend {
        ShellBackend::Container { .. } => crate::container_shell::run(store, &state.backend, &ws, req.cmd, req.args, cwd,
            req.timeout_secs, req.env, root, req.track_workspace_changes, cancelled, req.operation_id)
            .map_err(|error| format!("容器Shell拒绝执行：{error}"))?,
        ShellBackend::Local {} => crate::terminal::run_command(&ws, resources, req.cmd, req.args, cwd, req.timeout_secs,
            req.env, root, req.track_workspace_changes, cancelled, state.sandboxed)?,
    };
    Ok(Outcome::Executed(result))
}

#[tauri::command]
pub async fn prepare_command(app: tauri::AppHandle, request: Request) -> Result<Prepared,String> {
    tauri::async_runtime::spawn_blocking(move || {
        let store = PersistentKvStore::from_app_data(&app.path().app_local_data_dir().map_err(|_|"无法定位Shell控制数据")?)?;
        prepare(&store, &app.state::<WorkspaceState>(), app.state::<crate::command_sandbox::CommandSandboxState>().enabled(), request)
    }).await.map_err(|_|"命令准备线程异常")?
}

#[tauri::command]
pub fn discard_command(workspace: tauri::State<'_,WorkspaceState>, ticket: String) -> Result<(),String> {
    discard(&workspace, &ticket)
}

#[cfg(test)]
#[path = "command_intent_tests.rs"]
mod tests;
