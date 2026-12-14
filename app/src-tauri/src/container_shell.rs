//! 可选本机容器Shell。桌面与原生Agent共用，不自动回退、拉镜像、续跑或安装服务。
use crate::{container_engine::EngineClient, container_journal::{self as journal, Run, RunState}, container_policy::{self as policy, ShellBackend},
    persistent_kv::PersistentKvStore, terminal::CommandResult, workspace::WorkspaceState, workspace_changes::WorkspaceSnapshot};
use serde_json::Value;
use std::{collections::HashMap, path::Path, sync::atomic::{AtomicBool, Ordering}, time::{SystemTime, UNIX_EPOCH}};

struct RunLock(std::fs::File);
impl RunLock {
    fn acquire(store: &PersistentKvStore) -> Result<Self, String> {
        let path = store.app_data_root().join("container-shell-execution.lock");
        let mut options = std::fs::OpenOptions::new(); options.read(true).write(true);
        match std::fs::symlink_metadata(&path) {
            Ok(info) => { crate::history_catalog::unlinked(&path)?; if !info.is_file() { return Err("容器锁不是普通文件".into()); } },
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => { options.create_new(true); },
            Err(_) => return Err("容器执行锁不可用".into()),
        }
        let file = options.open(path).map_err(|_| "容器执行锁不可用")?;
        fs2::FileExt::try_lock_exclusive(&file).map_err(|_| "另一个宿主仍管理容器命令；请先使用当前任务的停止按钮，不核对或删除在途容器")?;
        Ok(Self(file))
    }
}
impl Drop for RunLock { fn drop(&mut self) { let _ = fs2::FileExt::unlock(&self.0); } }

pub(crate) fn run(store: &PersistentKvStore, config: &ShellBackend, workspace: &WorkspaceState,
    cmd: String, args: Vec<String>, cwd: Option<String>, timeout_secs: Option<u64>, env: Option<HashMap<String, String>>,
    workspace_path: Option<String>, track: Option<bool>, cancelled: &AtomicBool, operation_id: Option<String>) -> Result<CommandResult, String> {
    if operation_id.as_deref().is_some_and(|id| !journal::valid_operation(id)) { return Err("宿主操作身份无效，未创建容器".into()); }
    if workspace.is_read_only() { return Err("只读任务禁止执行容器命令".into()); }
    if cancelled.load(Ordering::Acquire) { return Ok(result(false, true, String::new(), "容器命令已取消，尚未创建。".into(), None)); }
    let lease = RunLock::acquire(store)?;
    let root = workspace.root_for(workspace_path.as_deref())?.canonicalize().map_err(|_| "容器工作区不可用")?;
    let cwd = match cwd { Some(path) => workspace.resolve_existing_for(workspace_path.as_deref(), &path)?, None => root.clone() };
    let cwd = cwd.canonicalize().map_err(|_| "容器工作目录不可用")?;
    if !cwd.is_dir() || !cwd.starts_with(&root) { return Err("容器工作目录必须在当前项目内，完全控制不能越界".into()); }
    if store.app_data_root().canonicalize().map_err(|_| "应用控制目录不可用")?.starts_with(&root) { return Err("项目目录包含应用控制数据，不能作为容器工作区".into()); }
    if let ShellBackend::Container { executable, .. } = config {
        if Path::new(executable).canonicalize().map_err(|_| "容器引擎不可用")?.starts_with(&root) { return Err("容器引擎不能位于可修改的项目工作区".into()); }
    }
    let mut random = [0_u8; 16]; getrandom::fill(&mut random).map_err(|_| "无法生成容器写前身份")?;
    let name = format!("codeghost-{}", random.iter().map(|byte| format!("{byte:02x}")).collect::<String>());
    let seconds = crate::terminal::command_timeout_secs(timeout_secs);
    let arguments = policy::create_arguments(config, &policy::ContainerCall { name: &name, root: &root, cwd: &cwd, cmd: &cmd, args: &args, env: env.as_ref(), seconds })?;
    let engine = EngineClient::new(config, store.app_data_root())?; engine.inspect_image()?;
    if journal::runs(store)?.iter().any(Run::pending) { reconcile_locked(store, false, &lease)?; }
    let snapshot = track.unwrap_or(false).then(|| WorkspaceSnapshot::capture_cancellable(&root, cancelled));
    if cancelled.load(Ordering::Acquire) { return Ok(result(false, true, String::new(), "容器命令已取消，尚未创建。".into(), None)); }
    let record = Run { operation_id, name: name.clone(), container_id: None, project_digest: journal::digest(root.to_string_lossy().as_bytes()),
        command_digest: journal::digest(&serde_json::to_vec(&(&cmd, &args, &cwd, &env)).map_err(|_| "命令身份序列化失败")?),
        config_digest: journal::config_digest(config)?, config: config.clone(), created_at: SystemTime::now().duration_since(UNIX_EPOCH).map_err(|_| "系统时间无效")?.as_secs(),
        timeout_secs: seconds, start_requested: false, start_conflict: false, state: RunState::Prepared, exit_code: None, cleanup_complete: false };
    journal::begin(store, config, record)?;
    let execution = execute(store, &engine, &name, &arguments, seconds, cancelled);
    // 即使客户端失联或落盘失败，恢复记录仍是未完成；不能制造零退出码。
    let mut output = match execution {
        Ok(output) => output,
        Err(_) => {
            let _ = journal::update(store, &name, |run| { if run.pending() { run.state = RunState::Unknown; run.exit_code = None; run.cleanup_complete = false; } Ok(()) });
            let saved = journal::runs(store).ok().and_then(|runs| runs.into_iter().find(|run| run.name == name));
            let mut output = result(false, false, String::new(), "容器结果未知，已保留原生写前记录；请先在Shell设置核对，不能重复执行。".into(), None);
            output.outcome_unknown = saved.as_ref().is_none_or(Run::pending);
            if !output.outcome_unknown { output.exit_code = saved.and_then(|run| run.exit_code); output.stderr = "容器已停止，但回执或清理未完成；保留已核退出码，请检查Shell设置。".into(); }
            output
        },
    };
    if let Some(snapshot) = snapshot { output.workspace_changes = Some(snapshot.changes(&root)); }
    Ok(output)
}

fn execute(store: &PersistentKvStore, engine: &EngineClient, name: &str, arguments: &[String], seconds: u64, cancelled: &AtomicBool) -> Result<CommandResult, String> {
    let created = engine.run(arguments, 30, cancelled)?;
    if created.code != Some(0) || created.interrupted || !created.complete {
        let state = reconcile_one(store, engine, name, false)?;
        let mut output = result(false, cancelled.load(Ordering::Acquire) && !state.pending(), String::new(),
            if state.pending() { "容器创建结果未知，请先核对。" } else { "容器未启动；请检查镜像与本机引擎，未改用本地Shell。" }.into(), None);
        output.outcome_unknown = state.pending(); return Ok(output);
    }
    let id = created.stdout.trim();
    if !journal::is_digest(id) { return Err("容器创建没有返回准确ID".into()); }
    journal::update(store, name, |run| { run.container_id = Some(id.into()); Ok(()) })?;
    let run = journal::runs(store)?.into_iter().find(|run| run.name == name).ok_or("容器身份丢失")?;
    let status = inspect(engine, &run)?.ok_or("刚创建容器未找到")?;
    if status.running || status.started {
        record_start_conflict(store, &run, &status)?;
        return Err("容器在宿主发出启动请求前已有运行记录，已阻止再次启动".into());
    }
    if cancelled.load(Ordering::Acquire) { let _ = reconcile_one(store, engine, name, false)?; return Ok(result(false, true, String::new(), "已取消，容器未启动。".into(), None)); }
    journal::update(store, name, |run| { run.start_requested = true; run.state = RunState::Running; Ok(()) })?;
    let started = engine.run(&["start".into(), "--attach".into(), id.into()], seconds + 5, cancelled)?;
    let stopped = reconcile_one(store, engine, name, started.interrupted || cancelled.load(Ordering::Acquire))?;
    let confirmed = !stopped.pending();
    let was_cancelled = cancelled.load(Ordering::Acquire) && confirmed;
    let mut stderr = started.stderr;
    if !confirmed { stderr.push_str("\n容器停止未确认；恢复记录保留未知，不能交付或重放。"); }
    if started.interrupted && !was_cancelled { stderr.push_str("\n容器命令已达到宿主等待时限；已请求停止并核对实际状态。"); }
    let success = confirmed && started.complete && started.code == Some(0) && !started.interrupted && !was_cancelled && stopped.exit_code == Some(0);
    let mut output = result(success, was_cancelled, started.stdout, stderr, stopped.exit_code);
    output.outcome_unknown = !confirmed; Ok(output)
}

struct Inspection { id: String, running: bool, exit_code: Option<i32>, started: bool }

// 未发出 start 却观察到启动，后续查无容器也不能抹去冲突或放行重放。
fn record_start_conflict(store: &PersistentKvStore, run: &Run, status: &Inspection) -> Result<Run, String> {
    journal::update(store, &run.name, |item| {
        item.start_conflict = true;
        item.container_id = Some(status.id.clone());
        item.state = RunState::Unknown;
        item.exit_code = None;
        item.cleanup_complete = false;
        Ok(())
    })
}

fn inspect(engine: &EngineClient, run: &Run) -> Result<Option<Inspection>, String> {
    let identity = run.container_id.as_deref().unwrap_or(&run.name);
    let output = engine.run(&["container".into(), "inspect".into(), identity.into()], 10, &AtomicBool::new(false))?;
    if output.interrupted || !output.complete { return Err("容器只读核对超时或回执不完整".into()); }
    if output.code != Some(0) {
        let filter = if run.container_id.is_some() { format!("id={identity}") } else { format!("name=^/{}$", run.name) };
        let listing = engine.run(&["container".into(), "ls".into(), "--all".into(), "--no-trunc".into(), "--filter".into(), filter,
            "--format={{.ID}}".into()], 10, &AtomicBool::new(false))?;
        if listing.code == Some(0) && !listing.interrupted && listing.complete && listing.stdout.trim().is_empty() { return Ok(None); }
        return Err("本机容器状态不可确定；未将引擎不可达当作容器已退出".into());
    }
    let parsed: Value = serde_json::from_str(&output.stdout).map_err(|_| "容器状态回执无效或超限")?;
    let list = parsed.as_array().filter(|list| list.len() == 1).ok_or("容器身份不唯一")?;
    let item = &list[0]; let id = item["Id"].as_str().filter(|id| journal::is_digest(id)).ok_or("容器ID无效")?;
    if run.container_id.as_deref().is_some_and(|expected| expected != id)
        || item["Name"].as_str().map(|name| name.trim_start_matches('/')) != Some(&run.name)
        || item["Config"]["Labels"]["io.codeghost.owner"].as_str() != Some("container-shell-v1") {
        return Err("容器不属于原生写前身份，禁止停止或删除".into());
    }
    let running = item["State"]["Running"].as_bool().ok_or("容器运行状态无效")?;
    let started_at = item["State"]["StartedAt"].as_str().filter(|value| !value.is_empty()).ok_or("容器缺少启动状态")?;
    let started = !started_at.starts_with("0001-");
    let exit_code = item["State"]["ExitCode"].as_i64().and_then(|code| i32::try_from(code).ok());
    if !running && started && exit_code.is_none() { return Err("容器缺少真实退出码".into()); }
    Ok(Some(Inspection { id: id.into(), running, exit_code, started }))
}

fn reconcile_one(store: &PersistentKvStore, engine: &EngineClient, name: &str, stop: bool) -> Result<Run, String> {
    let run = journal::runs(store)?.into_iter().find(|run| run.name == name).ok_or("容器恢复身份不存在")?;
    if run.start_conflict { return Ok(run); }
    let mut inspected = inspect(engine, &run)?;
    if let Some(status) = &inspected {
        if !run.start_requested && (status.started || status.running) {
            return record_start_conflict(store, &run, status);
        }
    }
    if inspected.is_none() && !run.pending() {
        return journal::update(store, name, |run| { run.cleanup_complete = true; Ok(()) });
    }
    if let Some(state) = &inspected { if state.running && stop {
        let _ = engine.run(&["kill".into(), "--signal=KILL".into(), state.id.clone()], 10, &AtomicBool::new(false));
        inspected = inspect(engine, &run)?;
    } }
    let observed_created = inspected.as_ref().is_some_and(|state| !state.running && !state.started);
    let (state, exit_code, id) = match inspected {
        Some(state) if state.running => (RunState::Unknown, None, Some(state.id)),
        Some(state) if state.started && run.start_requested => (RunState::Exited, state.exit_code, Some(state.id)),
        Some(state) if state.started => (RunState::Unknown, None, Some(state.id)),
        Some(state) => (if run.start_requested { RunState::Unknown } else { RunState::NotStarted }, None, Some(state.id)),
        None if !run.start_requested => (RunState::NotStarted, None, run.container_id.clone()),
        None => (RunState::Unknown, None, run.container_id.clone()), // 消失不是零退出码或已验证成功。
    };
    let mut next = journal::update(store, name, |run| { run.state = state; run.exit_code = exit_code; run.container_id = id.clone(); Ok(()) })?;
    if observed_created && run.start_requested {
        if let Some(id) = &id { if let Ok(removed) = engine.run(&["rm".into(), id.clone()], 10, &AtomicBool::new(false)) {
            if removed.code == Some(0) && !removed.interrupted {
                next = journal::update(store, name, |run| { run.state = RunState::NotStarted; run.exit_code = None; run.cleanup_complete = true; Ok(()) })?;
            }
        } }
        return Ok(next);
    }
    if !next.pending() { if let Some(id) = &id {
        // 只移除已经证明停止且身份一致的本次容器；不用--force或宽泛prune。
        if let Ok(removed) = engine.run(&["rm".into(), id.clone()], 10, &AtomicBool::new(false)) {
            if removed.code == Some(0) && !removed.interrupted { next = journal::update(store, name, |run| { run.cleanup_complete = true; Ok(()) })?; }
        }
    } else { next = journal::update(store, name, |run| { run.cleanup_complete = true; Ok(()) })?; } }
    Ok(next)
}

pub fn reconcile(store: &PersistentKvStore, stop: bool) -> Result<Vec<Run>, String> {
    let lease = RunLock::acquire(store)?;
    reconcile_locked(store, stop, &lease)
}

/// 人工核对只释放执行槽，保留原操作的未知结论和防重放身份。
pub fn release_conflict(store: &PersistentKvStore, name: &str, id: &str) -> Result<(), String> {
    let _lease = RunLock::acquire(store)?;
    let run = journal::runs(store)?.into_iter().find(|run| run.name == name && run.start_conflict
        && run.pending() && run.container_id.as_deref() == Some(id)).ok_or("冲突记录已变化，请刷新后重新核对")?;
    let engine = EngineClient::new(&run.config, store.app_data_root())?;
    if inspect(&engine, &run)?.is_some() {
        return Err("原容器仍存在，无法解除占用。请在本机引擎中核对来源和运行情况".into());
    }
    let mut by_name = run.clone();
    by_name.container_id = None;
    if inspect(&engine, &by_name)?.is_some() {
        return Err("发现同名容器，未解除占用".into());
    }
    journal::update(store, name, |item| {
        if !item.start_conflict || !item.pending() || item.container_id != run.container_id
            || item.config_digest != run.config_digest || item.operation_id != run.operation_id {
            return Err("冲突记录已变化，未解除占用".into());
        }
        item.cleanup_complete = true;
        Ok(())
    })?;
    Ok(())
}

/// 恢复任务只读取准确容器状态，不删除容器、不重放命令、不使用退出码补造验证回执。
pub fn inspect_operation(store: &PersistentKvStore, workspace: &WorkspaceState, root: &str, operation_id: &str) -> Result<Value, String> {
    if !journal::valid_operation(operation_id) { return Err("容器恢复操作身份无效".into()); }
    let lease = RunLock::acquire(store)?;
    let root = workspace.root_for(Some(root))?.canonicalize().map_err(|_| "原任务工作区不可用")?;
    let project = journal::digest(root.to_string_lossy().as_bytes());
    let record = journal::runs(store)?.into_iter().find(|run| run.operation_id.as_deref()==Some(operation_id)&&run.project_digest==project);
    let Some(record) = record else { return Ok(serde_json::json!({"operationId":operation_id,"state":"unknown"})); };
    let resolved = if record.pending() && !record.start_conflict {
        let engine = EngineClient::new(&record.config, store.app_data_root())?;
        match inspect(&engine, &record)? {
            Some(status) if !record.start_requested && (status.started || status.running) =>
                record_start_conflict(store, &record, &status)?,
            Some(status) if !status.running && status.started && record.start_requested => journal::update(store,&record.name,|run| {
                run.state=RunState::Exited; run.exit_code=status.exit_code; run.container_id=Some(status.id.clone()); Ok(())
            })?,
            Some(status) if !status.running && !record.start_requested => journal::update(store,&record.name,|run| {
                run.state=RunState::NotStarted; run.container_id=Some(status.id.clone()); Ok(())
            })?,
            None if !record.start_requested => journal::update(store,&record.name,|run| {run.state=RunState::NotStarted;Ok(())})?,
            _ => record,
        }
    } else {record};
    drop(lease);
    Ok(serde_json::json!({"operationId":operation_id,"state":if resolved.pending() || resolved.start_conflict {"unknown"}else if resolved.state==RunState::NotStarted{"not-started"}else{"exited"},"exitCode":resolved.exit_code}))
}

fn reconcile_locked(store: &PersistentKvStore, stop: bool, _lease: &RunLock) -> Result<Vec<Run>, String> {
    for run in journal::runs(store)?.into_iter().filter(|run| run.pending() || !run.cleanup_complete) {
        let engine = EngineClient::new(&run.config, store.app_data_root())?;
        reconcile_one(store, &engine, &run.name, stop)?;
    }
    journal::runs(store)
}

fn result(success: bool, cancelled: bool, stdout: String, stderr: String, exit_code: Option<i32>) -> CommandResult {
    CommandResult { success, cancelled, sandboxed: true, outcome_unknown: false, stdout, stderr, exit_code, workspace_changes: None }
}

#[cfg(test)]
#[path = "container_shell_tests.rs"]
mod tests;
