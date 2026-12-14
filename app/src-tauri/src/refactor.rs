use crate::{batch_transaction::{self, BatchPlan, BatchProgress}, indexer::IndexState,
    refactor_fs::{self, RefactorResult}, refactor_preview::{self, RenameRequest, Replacement},
    refactor_store, subagent_worktree, workspace::WorkspaceState};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{collections::HashMap, io::{BufRead, Read, Write}, path::{Path, PathBuf}, time::Instant,
    sync::{Arc, Mutex, atomic::{AtomicBool, Ordering}}};
use tauri::{Emitter, State};

#[derive(Default)]
pub struct RefactorState {
    active: ActiveRefactors,
    pending: Mutex<HashMap<String, (String, Instant)>>,
    stopped: AtomicBool,
}

type ActiveRefactors = Arc<Mutex<HashMap<String, (String, Arc<AtomicBool>)>>>;
const CANCELLATION_LIFETIME_SECONDS: u64 = 120;
const MAX_PENDING_CANCELLATIONS: usize = 1024;

struct ActiveRefactor {
    active: ActiveRefactors,
    operation_id: String,
    cancelled: Arc<AtomicBool>,
}

impl ActiveRefactor {
    fn check_cancelled(&self) -> RefactorResult<()> {
        if self.cancelled.load(Ordering::SeqCst) { return Err("父任务已取消".into()); }
        Ok(())
    }

    fn observe(&self, progress: &BatchProgress) -> RefactorResult<()> {
        if progress.phase == "applying" { self.check_cancelled()?; }
        Ok(())
    }
}

impl Drop for ActiveRefactor {
    fn drop(&mut self) {
        let mut active = self.active.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        if active.get(&self.operation_id).is_some_and(|(_, token)| Arc::ptr_eq(token, &self.cancelled)) {
            active.remove(&self.operation_id);
        }
    }
}

impl RefactorState {
    pub(crate) fn stop(&self) -> RefactorResult<()> {
        let active = self.active.lock().map_err(|_| "重构操作状态不可用")?;
        self.stopped.store(true, Ordering::SeqCst);
        for (_, cancelled) in active.values() { cancelled.store(true, Ordering::SeqCst); }
        Ok(())
    }

    fn begin(&self, operation_id: String, identity: String) -> RefactorResult<ActiveRefactor> {
        self.begin_with_cleanup(operation_id, identity, false)
    }

    fn begin_with_cleanup(&self, operation_id: String, identity: String, discard_only: bool) -> RefactorResult<ActiveRefactor> {
        refactor_store::validate_id(&operation_id)?;
        let cancelled = Arc::new(AtomicBool::new(false));
        self.register_with_cleanup(&operation_id, identity, cancelled.clone(), discard_only)?;
        Ok(ActiveRefactor { active: self.active.clone(), operation_id, cancelled })
    }

    fn register(&self, operation_id: &str, identity: String, cancelled: Arc<AtomicBool>) -> RefactorResult<()> {
        self.register_with_cleanup(operation_id, identity, cancelled, false)
    }

    fn register_with_cleanup(&self, operation_id: &str, identity: String, cancelled: Arc<AtomicBool>, discard_only: bool) -> RefactorResult<()> {
        let mut active = self.active.lock().map_err(|_| "重构操作状态不可用")?;
        if self.stopped.load(Ordering::SeqCst) && !discard_only { return Err("运行已停止，拒绝重构操作".into()); }
        let mut pending = self.pending.lock().map_err(|_| "重构取消状态不可用")?;
        pending.retain(|_, (_, time)| time.elapsed().as_secs() < CANCELLATION_LIFETIME_SECONDS);
        if let Some((expected, _)) = pending.get(operation_id) {
            return Err(if *expected == identity { "操作启动前已取消" } else { "取消工作区身份不匹配" }.into());
        }
        if active.contains_key(operation_id) { return Err("重构操作标识已在运行".into()); }
        active.insert(operation_id.into(), (identity, cancelled));
        Ok(())
    }

    fn request_cancel(&self, operation_id: String, identity: String) -> RefactorResult<bool> {
        refactor_store::validate_id(&operation_id)?;
        let active = self.active.lock().map_err(|_| "重构操作状态不可用")?;
        if let Some((expected, cancelled)) = active.get(&operation_id) {
            if identity != *expected { return Err("取消操作不属于当前工作区".into()); }
            cancelled.store(true, Ordering::SeqCst);
            return Ok(true);
        }
        let mut pending = self.pending.lock().map_err(|_| "重构取消状态不可用")?;
        pending.retain(|_, (_, time)| time.elapsed().as_secs() < CANCELLATION_LIFETIME_SECONDS);
        if let Some((expected, _)) = pending.get(&operation_id) {
            if *expected != identity { return Err("取消操作不属于当前工作区".into()); }
        } else if pending.len() >= MAX_PENDING_CANCELLATIONS { return Err("待取消操作超过上限".into()); }
        pending.insert(operation_id, (identity, Instant::now()));
        Ok(true)
    }
}

#[derive(Deserialize)]
#[serde(tag = "operation", rename_all = "snake_case", deny_unknown_fields)]
pub enum RefactorRequest {
    BeginIsolation { task_id: String, paths: Vec<String>, #[serde(default)] branch_mode: bool },
    FinishIsolation { id: String, commit: bool },
    InspectIsolation { id: String },
    RetainIsolation { id: String },
    FinishIsolatedCandidate { id: String, expected_patch_digest: String, #[serde(default)] maximum_commits: Option<usize> },
    ReviewIsolatedCandidate { id: String },
    CompleteIsolationIntegration { id: String },
    CleanupVerifiedIntegration { id: String },
    RollbackIsolationIntegration { id: String },
    CleanupIsolation { id: String, expected_identity: String, confirmed: bool },
    BatchReplace { edits: Vec<Replacement>, label: String },
    ExecuteBatch { plan: BatchPlan },
    RenamePreview { request: RenameRequest },
    RenameTargets { preview_id: String },
    ApplyRename { preview_id: String, request: RenameRequest, #[serde(default)] allow_syntactic: bool, #[serde(default)] allow_textual: bool },
    RollbackBatch { id: String, confirmed: bool },
    ListRecoveries {},
    ReadIsolationPatch { id: String },
    AcquireLease { read_only: bool, parent_lease_id: Option<String>, owner_pid: u32, session_key: Option<String> },
    ReleaseLease { lease_id: String, owner_pid: u32 },
    RunCommand { cmd: String, #[serde(default)] args: Vec<String>, cwd: Option<String>, timeout_secs: Option<u64>,
        env: Option<HashMap<String, String>>, track_workspace_changes: Option<bool> },
}

const COMPLETED_ERROR: &str = "CODEGHOST_REFACTOR_ENDED: ";
fn receipt_critical(request: &RefactorRequest) -> bool {
    matches!(request, RefactorRequest::FinishIsolatedCandidate { .. } | RefactorRequest::CompleteIsolationIntegration { .. }
        | RefactorRequest::CleanupVerifiedIntegration { .. } | RefactorRequest::RollbackIsolationIntegration { .. })
}
fn completed_error(critical: bool, error: String) -> String {
    if critical { format!("{COMPLETED_ERROR}{error}") } else { error }
}

pub fn execute(root: &Path, index: &IndexState, request: RefactorRequest,
    observer: &mut dyn FnMut(&BatchProgress) -> RefactorResult<()>) -> RefactorResult<Value> {
    refactor_fs::workspace_identity(root)?;
    let result = match request {
        RefactorRequest::BeginIsolation { task_id, paths, branch_mode } => serde_json::to_value(if branch_mode {
            subagent_worktree::begin_branched(root, &task_id, paths)?
        } else { subagent_worktree::begin(root, &task_id, paths)? }),
        RefactorRequest::FinishIsolation { id, commit } => serde_json::to_value(subagent_worktree::finish_observed(root, &id, commit, observer)?),
        RefactorRequest::InspectIsolation { id } => serde_json::to_value(subagent_worktree::inspect(root, &id)?),
        RefactorRequest::RetainIsolation { id } => serde_json::to_value(subagent_worktree::retain(root, &id)?),
        RefactorRequest::FinishIsolatedCandidate { id, expected_patch_digest, maximum_commits } => {
            let maximum = maximum_commits.unwrap_or(5);
            if !(1..=20).contains(&maximum) { return Err("子任务提交预算无效".into()); }
            let observed = subagent_worktree::inspect(root, &id)?;
            let count = observed["commits"].as_u64().ok_or("缺少提交观察")?;
            if count >= maximum as u64 { return Err("SUBAGENT_BUDGET_EXCEEDED: 没有剩余提交预算保存最终候选".into()); }
            serde_json::to_value(subagent_worktree::finish_reviewed_observed(root, &id, &expected_patch_digest, observer)?)
        },
        RefactorRequest::ReviewIsolatedCandidate { id } => serde_json::to_value(subagent_worktree::review_material(root, &id)?),
        RefactorRequest::CompleteIsolationIntegration { id } => serde_json::to_value(subagent_worktree::complete_integration(root, &id)?),
        RefactorRequest::CleanupVerifiedIntegration { id } => serde_json::to_value(subagent_worktree::cleanup_integration(root, &id)?),
        RefactorRequest::RollbackIsolationIntegration { id } => serde_json::to_value(subagent_worktree::rollback_integration(root, &id)?),
        RefactorRequest::ReadIsolationPatch { id } => serde_json::to_value(subagent_worktree::read_retained_patch(root, &id)?),
        RefactorRequest::CleanupIsolation { id, expected_identity, confirmed } => {
            if !confirmed { return Err("遗留隔离工作区必须经用户确认后清理".into()); }
            subagent_worktree::cleanup_confirmed(root, &id, &expected_identity)?;
            Ok(json!({ "id": id, "status": "cleaned" }))
        }
        RefactorRequest::BatchReplace { edits, label } => {
            let plan = refactor_preview::replacements(root, label, edits)?;
            serde_json::to_value(batch_transaction::execute(root, plan, observer)?)
        }
        RefactorRequest::ExecuteBatch { plan } => serde_json::to_value(batch_transaction::execute(root, plan, observer)?),
        RefactorRequest::RenamePreview { request } => serde_json::to_value(refactor_preview::preview(root, index, request)?),
        RefactorRequest::RenameTargets { preview_id } => serde_json::to_value(refactor_preview::targets(root, &preview_id)?),
        RefactorRequest::ApplyRename { preview_id, request, allow_syntactic, allow_textual } => {
            serde_json::to_value(refactor_preview::apply(root, &preview_id, &request, allow_syntactic, allow_textual, observer)?)
        }
        RefactorRequest::RollbackBatch { id, confirmed } => {
            if !confirmed { return Err("历史批次回退必须由用户确认".into()); }
            serde_json::to_value(batch_transaction::rollback(root, &id, observer)?)
        }
        RefactorRequest::ListRecoveries {} => Ok(json!({ "isolations": subagent_worktree::list(root)?, "batches": batch_transaction::list(root)? })),
        RefactorRequest::RunCommand { .. } | RefactorRequest::AcquireLease { .. } | RefactorRequest::ReleaseLease { .. } =>
            return Err("此入口仅供显式授权的headless命令；桌面必须使用现有命令沙箱与审批入口".into()),
    };
    result.map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn refactor_operation<Runtime: tauri::Runtime>(app: tauri::AppHandle<Runtime>, workspace: State<'_, WorkspaceState>,
    index: State<'_, IndexState>, state: State<'_, RefactorState>, workspace_path: String,
    operation_id: String, request: RefactorRequest) -> Result<Value, String> {
    let event_root = workspace_path.clone();
    let event_id = operation_id.clone();
    execute_authorized(&workspace, index.inner().clone(), &state, AuthorizedOperation {
        workspace_path, operation_id, request,
        on_progress: Box::new(move |progress| {
            let _ = app.emit("refactor-progress", json!({ "workspacePath": event_root, "operationId": event_id, "progress": progress }));
            Ok(())
        }),
    }).await
}

pub(crate) struct AuthorizedOperation {
    pub(crate) workspace_path: String,
    pub(crate) operation_id: String,
    pub(crate) request: RefactorRequest,
    pub(crate) on_progress: Box<dyn FnMut(&BatchProgress) -> RefactorResult<()> + Send>,
}

fn authorized_root(workspace: &WorkspaceState, workspace_path: &str) -> RefactorResult<PathBuf> {
    if workspace_path.trim().is_empty() { return Err("重构需要明确的授权工作区".into()); }
    workspace.root_for(Some(workspace_path))
}

pub(crate) async fn execute_authorized(workspace: &WorkspaceState, index: IndexState, state: &RefactorState,
    request: AuthorizedOperation) -> RefactorResult<Value> {
    let AuthorizedOperation { workspace_path, operation_id, request, mut on_progress } = request;
    let critical = receipt_critical(&request);
    let (root, closing_root, operation) = (|| {
    let root = authorized_root(workspace, &workspace_path)?;
    let identity = refactor_fs::workspace_identity(&root)?;
    refactor_store::validate_id(&operation_id)?;
    let closing_root = match &request {
        RefactorRequest::FinishIsolation { id, .. } | RefactorRequest::FinishIsolatedCandidate { id, .. }
        | RefactorRequest::CompleteIsolationIntegration { id } | RefactorRequest::CleanupVerifiedIntegration { id } | RefactorRequest::CleanupIsolation { id, .. } =>
            Some(refactor_store::load::<subagent_worktree::Isolation>(&root, "isolations", id)?.path),
        _ => None,
    };
    // 取消后仅允许丢弃已登记隔离结果；仍核验身份并撤销隔离工作区授权。
    let discard_only = matches!(&request, RefactorRequest::FinishIsolation { commit: false, .. } | RefactorRequest::RetainIsolation { .. } | RefactorRequest::RollbackIsolationIntegration { .. });
    let operation = state.begin_with_cleanup(operation_id.clone(), identity, discard_only)?;
    Ok::<_, String>((root, closing_root, operation))
    })().map_err(|error| completed_error(critical, error))?;
    let workspace = workspace.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let result = (|| {
        operation.check_cancelled()?;
        let value = execute(&root, &index, request, &mut |progress| {
            operation.observe(progress)?;
            on_progress(progress)
        })?;
        if let Some(path) = value.get("path").and_then(Value::as_str) {
            workspace.authorize_root(path)?;
        }
        if value.get("cleaned").and_then(Value::as_bool) == Some(true) || value.get("status").and_then(Value::as_str) == Some("cleaned") {
            if let Some(path) = closing_root { workspace.revoke_root(Path::new(&path))?; }
        }
        Ok(value)
        })();
        // 仅正常返回的操作签发结束错误；panic/join/IPC失败绝不伪装成停止已确认。
        result.map_err(|error| completed_error(critical, error))
    }).await.map_err(|error| format!("重构工作线程失败：{error}")).and_then(|value| value)
}

#[tauri::command]
pub fn cancel_refactor(workspace: State<'_, WorkspaceState>, state: State<'_, RefactorState>,
    workspace_path: String, operation_id: String) -> Result<bool, String> {
    cancel_authorized(&workspace, &state, &workspace_path, operation_id)
}

pub(crate) fn cancel_authorized(workspace: &WorkspaceState, state: &RefactorState, workspace_path: &str,
    operation_id: String) -> RefactorResult<bool> {
    let root = authorized_root(workspace, workspace_path)?;
    let identity = refactor_fs::workspace_identity(&root)?;
    refactor_store::validate_id(&operation_id)?;
    state.request_cancel(operation_id, identity)
}

#[cfg(test)]
#[path = "refactor_state_tests.rs"]
mod state_tests;

#[cfg(test)]
#[path = "refactor_authorization_tests.rs"]
mod authorization_tests;

#[cfg(test)]
#[path = "refactor_ipc_tests.rs"]
mod ipc_tests;

pub fn run_cli(args: &[String]) -> i32 {
    crate::cli::attach_parent_console();
    let result = (|| {
        if args.len() != 3 || args[0] != "--workspace" || args[2] != "--allow-write" || args[1].trim().is_empty() {
            return Err("用法：CodeGhost refactor --workspace <已明确授权目录> --allow-write；stdin为单个重构请求。无隐式授权".into());
        }
        let root = Path::new(&args[1]).canonicalize().map_err(|error| error.to_string())?;
        let mut input = Vec::new();
        std::io::stdin().lock().take(48 * 1024 * 1024 + 1).read_until(b'\n', &mut input).map_err(|error| error.to_string())?;
        if input.len() > 48 * 1024 * 1024 { return Err("重构请求超过48MiB".into()); }
        let request: RefactorRequest = serde_json::from_slice(&input).map_err(|error| format!("重构请求无效：{error}"))?;
        match &request {
            RefactorRequest::AcquireLease { read_only, parent_lease_id, owner_pid, session_key } => {
                return crate::workspace_lock::acquire_headless(&root.to_string_lossy(), *read_only,
                    parent_lease_id.as_deref(), *owner_pid, session_key.as_deref()).map(Value::String);
            }
            RefactorRequest::ReleaseLease { lease_id, owner_pid } => {
                crate::workspace_lock::release_headless(lease_id, *owner_pid)?;
                return Ok(Value::Null);
            }
            _ => {}
        }
        let cancelled = Arc::new(AtomicBool::new(false));
        let cancel = cancelled.clone();
        std::thread::spawn(move || {
            let mut input = Vec::new();
            if std::io::stdin().lock().take(64).read_until(b'\n', &mut input).is_ok() && input == b"cancel\n" {
                cancel.store(true, Ordering::SeqCst);
            }
        });
        if let RefactorRequest::RunCommand { cmd, args, cwd, timeout_secs, env, track_workspace_changes } = request {
            let workspace = WorkspaceState::new(root);
            let output = crate::terminal::run_command(&workspace, &crate::system_resources::ResourceState::default(),
                cmd, args, cwd, timeout_secs, env, None, track_workspace_changes, &cancelled, false)?;
            return serde_json::to_value(output).map_err(|error| error.to_string());
        }
        let critical = receipt_critical(&request);
        execute(&root, &IndexState::default(), request, &mut |progress| {
            if cancelled.load(Ordering::SeqCst) && progress.phase == "applying" { return Err("父任务已取消".into()); }
            Ok(())
        }).map_err(|error| completed_error(critical, error))
    })();
    let status = if result.is_ok() { 0 } else { 2 };
    let response = match result { Ok(data) => json!({"success":true,"data":data}), Err(error) => json!({"success":false,"error":error}) };
    let mut output = std::io::stdout().lock();
    if serde_json::to_writer(&mut output, &response).is_err() || output.write_all(b"\n").is_err() { return 2; }
    status
}
