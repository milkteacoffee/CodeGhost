//! 原生保存审批前的精确推送目标。凭据仅用一次，重启后失效，不提供通用Shell隔离。
use super::{readonly_git_command, resolve_repo, validate_git_commit_metadata};
use crate::{execution_mode::ExecutionMode, workspace::WorkspaceState, terminal::CommandResult};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{collections::HashMap, path::PathBuf, sync::{Mutex, atomic::{AtomicBool, Ordering}}, time::{Duration, Instant}};

const LIFETIME: Duration = Duration::from_secs(600);
#[derive(Default)]
pub(crate) struct Registry { entries: Mutex<HashMap<[u8;32], Intent>> }
struct Intent { snapshot: Snapshot, mode: Option<ExecutionMode>, deadline: Instant }
#[derive(PartialEq, Eq)]
struct Snapshot { root: PathBuf, repo: PathBuf, metadata: String, branch: String, commit: String, remote: String, reference: String, url: String }
#[derive(Serialize)]
#[serde(rename_all="camelCase")]
pub struct PreparedPush { ticket: String, repo_path: String, metadata_path: String, commit: String, remote: String, reference: String, remote_digest: String, destination: String }
#[derive(Serialize)]
#[serde(rename_all="camelCase")]
pub struct PushOutcome { pub not_started: bool, pub output: CommandResult }

pub fn guard_backend(store: &crate::persistent_kv::PersistentKvStore) -> Result<(),String> {
    if !matches!(crate::container_journal::configuration(store)?,crate::container_policy::ShellBackend::Local{}) {
        return Err("容器执行环境关闭网络，当前不支持此推送入口；请按任务授权选择执行环境".into());
    }
    if crate::container_journal::runs(store)?.iter().any(crate::container_journal::Run::pending) {
        return Err("仍有结果未知的容器，请先核对".into());
    }
    Ok(())
}

fn read(repo: &std::path::Path, args: &[&str]) -> Result<String,String> {
    super::run_scoped_git(repo,args).map_err(|_|"无法读取准确推送目标；请检查当前分支与上游配置".into())
}
fn valid_ref(value: &str) -> bool {
    value.starts_with("refs/heads/") && value.len()<=252 && !value.ends_with(['/', '.']) && !value.ends_with(".lock")
        && !value.contains("..") && !value.contains("//")
        && value[11..].bytes().all(|b|b.is_ascii_alphanumeric()||b"_.-/".contains(&b)) && value.len()>11
}
fn snapshot(workspace: &WorkspaceState, repo: &str, root: Option<&str>) -> Result<Snapshot,String> {
    if workspace.is_read_only() { return Err("只读任务禁止准备或执行推送".into()); }
    let repo=resolve_repo(workspace,repo,root)?;
    validate_git_commit_metadata(workspace,&repo,root)?;
    let branch=read(&repo,&["symbolic-ref","--quiet","HEAD"])?;
    let targets=read(&repo,&["for-each-ref","--format=%(upstream:remotename)%00%(upstream:remoteref)%00%(push:remotename)%00%(upstream)%00%(push)","--",&branch])?;
    let parts:Vec<_>=targets.split('\0').collect();
    if parts.len()!=5 || parts[0].is_empty() || parts[0]!=parts[2] || parts[3].is_empty() || parts[3]!=parts[4] || !valid_ref(parts[1])
        || parts[0].len()>128 || !parts[0].bytes().all(|b|b.is_ascii_alphanumeric()||b"._/-".contains(&b)) || parts[0].starts_with(['-','.']) {
        return Err("需要一致的单分支 upstream 与 push 目标；请先配置 Git 上游".into());
    }
    let commit=read(&repo,&["rev-parse","--verify","HEAD^{commit}"])?;
    if !matches!(commit.len(),40|64)||!commit.bytes().all(|b|b.is_ascii_hexdigit()) { return Err("提交身份无效".into()); }
    let url=read(&repo,&["remote","get-url","--push","--all","--",parts[0]])?;
    if url.is_empty() || url.len()>4096 || url.chars().any(|c| c.is_control()||c.is_whitespace()) {return Err("推送仅支持单个无内嵌凭据的远端".into());}
    let local = if url.starts_with("https://")||url.starts_with("ssh://") {
        let parsed=url::Url::parse(&url).map_err(|_|"远端地址无效")?;
        if parsed.host_str().is_none()||parsed.password().is_some()||parsed.query().is_some()||parsed.fragment().is_some()
            ||parsed.scheme()=="https"&&!parsed.username().is_empty() {return Err("远端不能包含密码、Token 或查询参数".into());}
        false
    } else if let Some((host,path))=url.split_once(':') {
        let host=host.strip_prefix("git@").unwrap_or(host);
        !(!std::path::Path::new(&url).is_absolute() && !host.is_empty() && !path.is_empty() && !host.starts_with('-')
            && host.bytes().all(|b|b.is_ascii_alphanumeric()||b".-".contains(&b)))
    } else {true};
    if local {
        let path=workspace.resolve_existing_for(root,&url)?;
        if !path.is_dir() {return Err("本地推送目标必须是授权范围内的仓库目录".into());}
    }
    // Explicit URLs still undergo Git rewrite rules. Unsupported rewrites cannot silently redirect a prepared push.
    let rewriting=readonly_git_command(&repo).args(["config","--name-only","--get-regexp",r"^url\..*\.(insteadof|pushinsteadof)$"]).output()
        .map_err(|_|"无法核对 Git 地址重写设置")?;
    if rewriting.status.code()!=Some(1) {return Err("推送目标存在地址重写或配置不可读；请使用可准确核对的远端".into());}
    Ok(Snapshot {root:workspace.root_for(root)?, metadata:read(&repo,&["rev-parse","--absolute-git-dir"])?,
        branch,commit,remote:parts[0].into(),reference:parts[1].into(),url,repo})
}
pub fn prepare(workspace: &WorkspaceState, mode: Option<ExecutionMode>, repo: &str, root: Option<&str>) -> Result<PreparedPush,String> {
    let snapshot=snapshot(workspace,repo,root)?;
    let mut entries=workspace.push_intents.entries.lock().map_err(|_|"推送准备状态不可用")?;
    entries.retain(|_,intent|intent.deadline>Instant::now());
    if entries.len()>=64 {return Err("待审批推送过多，请完成或取消已有推送".into());}
    let mut key=[0;32];getrandom::fill(&mut key).map_err(|_|"无法创建推送凭据")?;
    let prepared=PreparedPush {ticket:key.iter().map(|b|format!("{b:02x}")).collect(),repo_path:snapshot.repo.to_string_lossy().into(),
        metadata_path:snapshot.metadata.clone(),commit:snapshot.commit.clone(),remote:snapshot.remote.clone(),reference:snapshot.reference.clone(),
        remote_digest:format!("{:x}",Sha256::digest(snapshot.url.as_bytes())),destination:snapshot.url.clone()};
    entries.insert(key,Intent {snapshot,mode,deadline:Instant::now()+LIFETIME});
    Ok(prepared)
}
pub fn discard(workspace: &WorkspaceState, ticket: &str) -> Result<(),String> {
    workspace.push_intents.entries.lock().map_err(|_|"推送准备状态不可用")?.remove(&crate::run_access::parse_key(ticket)?);
    Ok(())
}
fn take(workspace: &WorkspaceState, mode: Option<ExecutionMode>, ticket: &str, root: Option<&str>) -> Result<Snapshot,String> {
    let intent=workspace.push_intents.entries.lock().map_err(|_|"推送准备状态不可用")?
        .remove(&crate::run_access::parse_key(ticket)?).ok_or("推送凭据已使用、取消或宿主已重启；请重新确认")?;
    if intent.deadline<=Instant::now()||intent.mode!=mode {return Err("推送凭据已过期或不属于本轮授权".into());}
    let current=snapshot(workspace,&intent.snapshot.repo.to_string_lossy(),root)?;
    if current!=intent.snapshot {return Err("提交、分支、仓库或远端已变化；请重新确认，未推送".into());}
    Ok(intent.snapshot)
}
pub(crate) fn not_started(error: String) -> PushOutcome {
    PushOutcome {not_started:true,output:CommandResult { success:false,cancelled:false,sandboxed:false,outcome_unknown:false,stdout:String::new(),
        stderr:error,exit_code:None,workspace_changes:None }}
}
pub fn execute(workspace: &WorkspaceState, resources: &crate::system_resources::ResourceState, mode: Option<ExecutionMode>,
    ticket: &str, root: Option<&str>, cancelled: &AtomicBool, sandboxed: bool) -> PushOutcome {
    let snapshot=match take(workspace,mode,ticket,root) {Ok(snapshot)=>snapshot,Err(error)=>return not_started(error)};
    if cancelled.load(Ordering::Acquire) {return not_started("推送已取消".into());}
    let before=crate::workspace_changes::WorkspaceSnapshot::capture_cancellable(&snapshot.root,cancelled);
    if cancelled.load(Ordering::Acquire) || workspace.root_for(root).is_err() {return not_started("推送已取消或本轮授权已撤销".into());}
    let mut command=readonly_git_command(&snapshot.repo);
    command.args(["-c","push.followTags=false","push","--porcelain","--recurse-submodules=no","--",
        &snapshot.url,&format!("{}:{}",snapshot.commit,snapshot.reference)])
        .env("GIT_TERMINAL_PROMPT","0").env("GCM_INTERACTIVE","Never")
        .env("GIT_SSH_COMMAND","ssh -oBatchMode=yes -oStrictHostKeyChecking=yes")
        .stdin(std::process::Stdio::null()).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::piped());
    let result=if sandboxed {
        crate::terminal::run_prepared_sandboxed_command(workspace,resources,&command,Duration::from_secs(120),
            crate::terminal::PreparedSandboxScope {workspace_path:root,write_root:&snapshot.root},cancelled)
    } else {crate::terminal::run_prepared_command(workspace,resources,command,Duration::from_secs(120),root,cancelled,(None,None))};
    let mut output=match result {
        Ok(mut output)=>{output.outcome_unknown=!output.success;output},
        Err(error)=>CommandResult {success:false,cancelled:false,sandboxed,outcome_unknown:true,stdout:String::new(),
            stderr:format!("推送执行回执不完整，请先只读核对远端；禁止重放。{}",crate::support::sanitize_support_text(&error)),exit_code:None,workspace_changes:None}
    };
    output.workspace_changes=Some(before.changes(&snapshot.root));
    PushOutcome {not_started:false,output}
}

#[tauri::command]
pub async fn prepare_git_push(app:tauri::AppHandle,workspace: tauri::State<'_,WorkspaceState>,repo_path:String,workspace_path:Option<String>,
    execution_mode:Option<ExecutionMode>) -> Result<PreparedPush,String> {
    let workspace=workspace.for_execution(execution_mode);
    tauri::async_runtime::spawn_blocking(move|| {
        use tauri::Manager;
        let store=crate::persistent_kv::PersistentKvStore::from_app_data(&app.path().app_local_data_dir().map_err(|_|"无法定位执行环境")?)?;
        guard_backend(&store)?;
        prepare(&workspace,execution_mode,&repo_path,workspace_path.as_deref())
    }).await.map_err(|_|"推送准备线程异常")?
}
#[tauri::command]
pub fn discard_git_push(workspace:tauri::State<'_,WorkspaceState>,ticket:String)->Result<(),String>{discard(&workspace,&ticket)}
#[tauri::command]
pub async fn execute_prepared_git_push(app:tauri::AppHandle,workspace:tauri::State<'_,WorkspaceState>,ticket:String,workspace_path:Option<String>,
    execution_mode:Option<ExecutionMode>,command_id:Option<String>)->Result<PushOutcome,String>{
    use tauri::Manager;
    let cancellation=app.state::<crate::command_cancellation::CommandState>().register(command_id)?;
    let workspace=workspace.for_execution(execution_mode);
    let sandboxed=app.state::<crate::command_sandbox::CommandSandboxState>().enabled()&&workspace.commands_require_sandbox();
    tauri::async_runtime::spawn_blocking(move|| {
        let store=crate::persistent_kv::PersistentKvStore::from_app_data(&app.path().app_local_data_dir().map_err(|_|"无法定位执行环境".to_owned())?)?;
        if let Err(error)=guard_backend(&store) {let _=discard(&workspace,&ticket);return Ok(not_started(error));}
        Ok(execute(&workspace,&app.state::<crate::system_resources::ResourceState>(),
            execution_mode,&ticket,workspace_path.as_deref(),&cancellation.cancelled,sandboxed))
    }).await.map_err(|_|"推送执行线程异常".to_owned())?
}
#[cfg(test)]
#[path="git_push_intent_tests.rs"]
mod tests;
