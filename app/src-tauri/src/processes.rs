use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize};
use serde::Serialize;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::process::{Child, ChildStdin, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use tauri::State;

use crate::process_command::background_command;
use crate::system_resources::ResourceState;
use crate::workspace::WorkspaceState;

const MAX_CAPTURE_BYTES: usize = 512 * 1024;

struct ProcessDirectory(std::path::PathBuf, same_file::Handle);

impl ProcessDirectory {
    fn open(path: &std::path::Path) -> Result<Self, String> {
        let path = path.canonicalize().map_err(|_| "无法确认进程工作目录")?;
        let handle = same_file::Handle::from_path(&path).map_err(|_| "无法固定进程工作目录")?;
        Ok(Self(path, handle))
    }

    fn check(&self, workspace: &WorkspaceState, mode: Option<crate::execution_mode::ExecutionMode>) -> Result<(), String> {
        let root = workspace.for_execution(mode).root()?.canonicalize().map_err(|_| "无法确认项目目录")?;
        let current = Self::open(&self.0)?;
        if !current.0.starts_with(root) || current.1 != self.1 {
            return Err("目标进程不属于当前项目或工作目录已替换".into());
        }
        Ok(())
    }
}

struct ManagedProcess {
    directory: ProcessDirectory,
    child: Child,
    #[cfg(windows)]
    job: Option<crate::command_job::CommandJob>,
    stdin: Option<ChildStdin>,
    stdout: Arc<Mutex<Vec<u8>>>,
    stderr: Arc<Mutex<Vec<u8>>>,
}

impl ManagedProcess {
    fn stop(&mut self) -> Result<(), String> {
        #[cfg(windows)]
        if let Some(job) = self.job.as_ref() {
            job.terminate_and_wait(std::time::Duration::from_secs(5))?;
            drop(self.job.take());
            self.child.wait().map_err(|error| format!("无法等待进程清理: {error}"))?;
            return Ok(());
        }
        if self.child.try_wait().map_err(|error| error.to_string())?.is_none() {
            self.child.kill().map_err(|error| format!("无法停止进程: {error}"))?;
            self.child.wait().map_err(|error| error.to_string())?;
        }
        Ok(())
    }
}

impl Drop for ManagedProcess {
    fn drop(&mut self) { let _ = self.stop(); }
}

struct ManagedPty {
    directory: ProcessDirectory,
    child: Box<dyn portable_pty::Child + Send + Sync>,
    #[cfg(windows)]
    job: Option<crate::command_job::CommandJob>,
    writer: Box<dyn Write + Send>,
    master: Box<dyn MasterPty + Send>,
    output: Arc<Mutex<Vec<u8>>>,
    pid: u32,
    rows: u16,
    cols: u16,
}

impl ManagedPty {
    fn stop(&mut self) -> Result<(), String> {
        #[cfg(windows)]
        if let Some(job) = self.job.take() {
            drop(job);
            self.child.wait().map_err(|error| error.to_string())?;
            return Ok(());
        }
        if self.child.try_wait().map_err(|error| error.to_string())?.is_none() {
            self.child.kill().map_err(|error| error.to_string())?;
            self.child.wait().map_err(|error| error.to_string())?;
        }
        Ok(())
    }
}

impl Drop for ManagedPty {
    fn drop(&mut self) { let _ = self.stop(); }
}

#[derive(Default)]
pub struct ProcessState {
    pub(crate) actions: crate::process_intent::Registry,
    next_id: AtomicU64,
    processes: Mutex<HashMap<String, ManagedProcess>>,
    ptys: Mutex<HashMap<String, ManagedPty>>,
}

impl Drop for ProcessState {
    fn drop(&mut self) {
        let Ok(mut processes) = self.processes.lock() else {
            return;
        };
        for process in processes.values_mut() {
            let _ = process.stop();
        }
        drop(processes);
        let Ok(mut ptys) = self.ptys.lock() else {
            return;
        };
        for pty in ptys.values_mut() {
            let _ = pty.stop();
        }
    }
}

#[derive(Serialize)]
pub struct ProcessSnapshot {
    pub id: String,
    pub pid: u32,
    pub running: bool,
    pub exit_code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
    pub pty: bool,
    pub rows: Option<u16>,
    pub cols: Option<u16>,
}

#[derive(Serialize)]
pub struct ProcessStatus {
    pub id: String,
    pub pid: u32,
    pub running: bool,
    pub exit_code: Option<i32>,
}

#[tauri::command]
pub fn process_status_summaries(
    state: State<'_, ProcessState>,
    process_ids: Vec<String>,
) -> Result<Vec<ProcessStatus>, String> {
    status_summaries(&state, &process_ids)
}

fn status_summaries(state: &ProcessState, process_ids: &[String]) -> Result<Vec<ProcessStatus>, String> {
    let mut ptys = state.ptys.lock().map_err(|_| "PTY 管理器已锁定".to_string())?;
    let mut processes = state.processes.lock().map_err(|_| "进程管理器已锁定".to_string())?;
    process_ids.iter().map(|id| {
        if let Some(pty) = ptys.get_mut(id) { return status_pty(id, pty); }
        let process = processes.get_mut(id).ok_or_else(|| "找不到该托管进程".to_string())?;
        status_process(id, process)
    }).collect()
}

pub(crate) fn checked_process_running(state: &ProcessState, process_id: &str, pid: u32) -> Result<(), String> {
    let status = status_summaries(state, &[process_id.to_string()])?.remove(0);
    if status.pid != pid { return Err("托管进程身份已变化，未执行服务检测".into()); }
    if !status.running { return Err(format!("进程已退出（退出码 {}），不能将地址响应当作该服务就绪", status.exit_code.map_or("未知".into(), |code| code.to_string()))); }
    Ok(())
}

#[tauri::command]
pub fn start_process(
    workspace: State<'_, WorkspaceState>,
    state: State<'_, ProcessState>,
    resources: State<'_, ResourceState>,
    sandbox: State<'_, crate::command_sandbox::CommandSandboxState>,
    cmd: String,
    args: Vec<String>,
    cwd: Option<String>,
    pty: Option<bool>,
    rows: Option<u16>,
    cols: Option<u16>,
    workspace_path: Option<String>,
    execution_mode: Option<crate::execution_mode::ExecutionMode>,
    action_ticket: String,
) -> Result<ProcessSnapshot, String> {
    state.actions.consume(&workspace, &action_ticket, execution_mode,
        crate::process_intent::Action::Start { cmd: cmd.clone(), args: args.clone(), cwd: cwd.clone(),
            pty, rows, cols, workspace_path: workspace_path.clone() })?;
    let workspace = workspace.for_execution(execution_mode);
    if workspace.is_read_only() { return Err("计划只读模式禁止启动进程".into()); }
    if (sandbox.enabled() || execution_mode.is_some()) && workspace.commands_require_sandbox() {
        return Err("托管交互进程尚未支持项目沙箱，请使用 exec_command 执行有界命令，或显式选择本机完整访问".into());
    }
    if cmd.trim().is_empty() || cmd.contains(['\r', '\n']) {
        return Err("程序名不能为空或包含换行".to_string());
    }
    let working_dir = match cwd {
        Some(path) => workspace.resolve_existing_for(workspace_path.as_deref(), &path)?,
        None => workspace.root_for(workspace_path.as_deref())?,
    };
    if !working_dir.is_dir() {
        return Err("进程工作目录必须是已存在的目录".to_string());
    }
    if pty.unwrap_or(false) {
        return start_pty_process(resources, state, cmd.trim(), args, working_dir, rows, cols);
    }
    start_managed_process(&state, &resources, cmd.trim(), args, working_dir)
}

/// 桌面与官方 CLI 共用同一捕获、资源约束和进程树停止实现。
pub(crate) fn start_managed_process(state: &ProcessState, resources: &ResourceState, cmd: &str,
    args: Vec<String>, working_dir: std::path::PathBuf) -> Result<ProcessSnapshot, String> {
    start_managed_process_observed(state, resources, cmd, args, working_dir, None)
}

pub(crate) type CaptureObserver = Arc<dyn Fn(&[u8], bool, bool) + Send + Sync>;
pub(crate) fn start_managed_process_observed(state: &ProcessState, resources: &ResourceState, cmd: &str,
    args: Vec<String>, working_dir: std::path::PathBuf, observer: Option<CaptureObserver>) -> Result<ProcessSnapshot, String> {
    let directory = ProcessDirectory::open(&working_dir)?;
    let mut command = background_command(cmd);
    command
        .args(args)
        .current_dir(crate::process_command::command_working_directory(&working_dir))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    let (mut child, job) = crate::command_job::CommandJob::spawn(&mut command, |child| resources.attach_child(child))?;
    #[cfg(not(windows))]
    let mut child = command
        .spawn()
        .map_err(|error| format!("无法启动进程: {error}"))?;
    #[cfg(not(windows))]
    if let Err(error) = resources.attach_child(&child) {
        let _ = child.kill();
        let _ = child.wait();
        return Err(error);
    }
    let pid = child.id();
    let stdin = child.stdin.take();
    let stdout = Arc::new(Mutex::new(Vec::new()));
    let stderr = Arc::new(Mutex::new(Vec::new()));
    if let Some(pipe) = child.stdout.take() {
        capture_pipe_observed(pipe, Arc::clone(&stdout), observer);
    }
    if let Some(pipe) = child.stderr.take() {
        capture_pipe(pipe, Arc::clone(&stderr));
    }
    let id = format!(
        "process-{}",
        state.next_id.fetch_add(1, Ordering::Relaxed) + 1
    );
    state
        .processes
        .lock()
        .map_err(|_| "进程管理器已锁定".to_string())?
        .insert(
            id.clone(),
            ManagedProcess {
                directory,
                child,
                #[cfg(windows)]
                job: Some(job),
                stdin,
                stdout,
                stderr,
            },
        );
    Ok(ProcessSnapshot {
        id,
        pid,
        running: true,
        exit_code: None,
        stdout: String::new(),
        stderr: String::new(),
        pty: false,
        rows: None,
        cols: None,
    })
}

fn start_pty_process(
    resources: State<'_, ResourceState>,
    state: State<'_, ProcessState>,
    cmd: &str,
    args: Vec<String>,
    working_dir: std::path::PathBuf,
    rows: Option<u16>,
    cols: Option<u16>,
) -> Result<ProcessSnapshot, String> {
    let rows = rows.unwrap_or(24).clamp(2, 500);
    let cols = cols.unwrap_or(120).clamp(10, 1000);
    let process = create_pty_process(&resources, cmd, args, working_dir, rows, cols)?;
    let pid = process.pid;
    let output = Arc::clone(&process.output);
    let id = format!("pty-{}", state.next_id.fetch_add(1, Ordering::Relaxed) + 1);
    state
        .ptys
        .lock()
        .map_err(|_| "PTY 管理器已锁定".to_string())?
        .insert(id.clone(), process);
    Ok(ProcessSnapshot {
        id,
        pid,
        running: true,
        exit_code: None,
        stdout: buffer_text(&output),
        stderr: String::new(),
        pty: true,
        rows: Some(rows),
        cols: Some(cols),
    })
}

fn create_pty_process(
    resources: &ResourceState,
    cmd: &str,
    args: Vec<String>,
    working_dir: std::path::PathBuf,
    rows: u16,
    cols: u16,
) -> Result<ManagedPty, String> {
    let pair = native_pty_system()
        .openpty(PtySize {
            rows,
            cols,
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|error| format!("无法创建 PTY: {error}"))?;
    let (program, arguments) = crate::portable_runtime::invocation(std::ffi::OsStr::new(cmd), &args)
        .unwrap_or_else(|| (std::path::PathBuf::from(cmd), args));
    let mut command = CommandBuilder::new(program);
    command.env_clear();
    for (key, value) in crate::child_environment::inherited() { command.env(key, value); }
    command.args(arguments);
    let directory = ProcessDirectory::open(&working_dir)?;
    command.cwd(working_dir);
    #[cfg(windows)]
    command.set_start_suspended(true);
    let mut child = pair
        .slave
        .spawn_command(command)
        .map_err(|error| format!("无法在 PTY 中启动进程: {error}"))?;
    let pid = child.process_id().unwrap_or(0);
    #[cfg(windows)]
    let job = crate::command_job::CommandJob::attach_suspended_pty(child.as_mut(), |pid| resources.attach_pid(pid))?;
    #[cfg(not(windows))]
    if let Err(error) = resources.attach_pid(pid) {
        let _ = child.kill();
        let _ = child.wait();
        return Err(error);
    }
    let reader = pair
        .master
        .try_clone_reader()
        .map_err(|error| format!("无法读取 PTY: {error}"))?;
    let mut writer = pair
        .master
        .take_writer()
        .map_err(|error| format!("无法写入 PTY: {error}"))?;
    #[cfg(windows)]
    {
        // ConPTY's console host asks for the initial cursor position before
        // cmd.exe becomes interactive. We are a headless agent terminal rather
        // than a full terminal emulator, so answer the standard DSR request.
        writer
            .write_all(b"\x1b[1;1R")
            .and_then(|_| writer.flush())
            .map_err(|error| format!("无法初始化 ConPTY: {error}"))?;
    }
    let output = Arc::new(Mutex::new(Vec::new()));
    capture_pipe(reader, Arc::clone(&output));
    Ok(ManagedPty {
        directory,
        child,
        #[cfg(windows)]
        job: Some(job),
        writer,
        master: pair.master,
        output,
        pid,
        rows,
        cols,
    })
}

#[tauri::command]
pub fn process_write_stdin(
    workspace: State<'_, WorkspaceState>,
    state: State<'_, ProcessState>,
    process_id: String,
    input: String,
    append_newline: Option<bool>,
    execution_mode: Option<crate::execution_mode::ExecutionMode>,
    action_ticket: String,
) -> Result<ProcessSnapshot, String> {
    state.actions.consume(&workspace, &action_ticket, execution_mode,
        crate::process_intent::Action::Input { process_id: process_id.clone(), input: input.clone(), append_newline })?;
    validate_process_input_access(&workspace, execution_mode)?;
    if input.len() > 64 * 1024 {
        return Err("单次进程输入不能超过 64 KiB".to_string());
    }
    {
        let mut ptys = state
            .ptys
            .lock()
            .map_err(|_| "PTY 管理器已锁定".to_string())?;
        if let Some(pty) = ptys.get_mut(&process_id) {
            pty.directory.check(&workspace, execution_mode)?;
            if pty
                .child
                .try_wait()
                .map_err(|error| error.to_string())?
                .is_some()
            {
                return Err("PTY 进程已经退出".to_string());
            }
            pty.writer
                .write_all(input.as_bytes())
                .map_err(|error| format!("写入 PTY 失败: {error}"))?;
            if append_newline.unwrap_or(true) {
                pty.writer
                    .write_all(b"\r")
                    .map_err(|error| format!("写入 PTY 换行失败: {error}"))?;
            }
            pty.writer
                .flush()
                .map_err(|error| format!("刷新 PTY 输入失败: {error}"))?;
            return snapshot_pty(&process_id, pty);
        }
    }
    let mut processes = state
        .processes
        .lock()
        .map_err(|_| "进程管理器已锁定".to_string())?;
    let process = processes
        .get_mut(&process_id)
        .ok_or_else(|| "找不到该托管进程".to_string())?;
    process.directory.check(&workspace, execution_mode)?;
    if process
        .child
        .try_wait()
        .map_err(|error| error.to_string())?
        .is_some()
    {
        return Err("托管进程已经退出".to_string());
    }
    let stdin = process
        .stdin
        .as_mut()
        .ok_or_else(|| "托管进程不接受标准输入".to_string())?;
    stdin
        .write_all(input.as_bytes())
        .map_err(|error| format!("写入进程失败: {error}"))?;
    if append_newline.unwrap_or(true) {
        stdin
            .write_all(b"\n")
            .map_err(|error| format!("写入换行失败: {error}"))?;
    }
    stdin
        .flush()
        .map_err(|error| format!("刷新进程输入失败: {error}"))?;
    snapshot(&process_id, process)
}

#[tauri::command]
pub fn process_status(
    state: State<'_, ProcessState>,
    process_id: String,
) -> Result<ProcessSnapshot, String> {
    managed_snapshot(&state, &process_id)
}

pub(crate) fn managed_snapshot(state: &ProcessState, process_id: &str) -> Result<ProcessSnapshot, String> {
    {
        let mut ptys = state
            .ptys
            .lock()
            .map_err(|_| "PTY 管理器已锁定".to_string())?;
        if let Some(pty) = ptys.get_mut(process_id) {
            return snapshot_pty(process_id, pty);
        }
    }
    let mut processes = state
        .processes
        .lock()
        .map_err(|_| "进程管理器已锁定".to_string())?;
    let process = processes
        .get_mut(process_id)
        .ok_or_else(|| "找不到该托管进程".to_string())?;
    snapshot(process_id, process)
}

#[tauri::command]
pub fn stop_process(
    state: State<'_, ProcessState>,
    process_id: String,
) -> Result<ProcessSnapshot, String> {
    stop_managed(&state, &process_id)
}

pub(crate) fn stop_managed(state: &ProcessState, process_id: &str) -> Result<ProcessSnapshot, String> {
    {
        let mut ptys = state
            .ptys
            .lock()
            .map_err(|_| "PTY 管理器已锁定".to_string())?;
        if let Some(pty) = ptys.get_mut(process_id) {
            pty.stop()?;
            return snapshot_pty(process_id, pty);
        }
    }
    let mut processes = state
        .processes
        .lock()
        .map_err(|_| "进程管理器已锁定".to_string())?;
    let process = processes
        .get_mut(process_id)
        .ok_or_else(|| "找不到该托管进程".to_string())?;
    process.stop()?;
    snapshot(process_id, process)
}

/// 只清理已退出的自有进程；不保留无限增长的官方 CLI 日志缓冲。
pub(crate) fn forget_managed(state: &ProcessState, process_id: &str) -> Result<(), String> {
    let mut processes = state.processes.lock().map_err(|_| "进程管理器已锁定")?;
    let process = processes.get_mut(process_id).ok_or("找不到该托管进程")?;
    if status_process(process_id, process)?.running { return Err("进程仍在运行，不能清理记录".into()); }
    processes.remove(process_id);
    Ok(())
}

/// 非交互 CLI 必须收到 EOF，否则会一直等待管道任务输入。
pub(crate) fn close_managed_input(state: &ProcessState, process_id: &str) -> Result<(), String> {
    let mut processes = state.processes.lock().map_err(|_| "进程管理器已锁定")?;
    let process = processes.get_mut(process_id).ok_or("找不到该托管进程")?;
    drop(process.stdin.take());
    Ok(())
}

#[tauri::command]
pub fn resize_process(
    workspace: State<'_, WorkspaceState>,
    state: State<'_, ProcessState>,
    process_id: String,
    rows: u16,
    cols: u16,
    execution_mode: Option<crate::execution_mode::ExecutionMode>,
    action_ticket: String,
) -> Result<ProcessSnapshot, String> {
    state.actions.consume(&workspace, &action_ticket, execution_mode,
        crate::process_intent::Action::Resize { process_id: process_id.clone(), rows, cols })?;
    validate_process_input_access(&workspace, execution_mode)?;
    let rows = rows.clamp(2, 500);
    let cols = cols.clamp(10, 1000);
    let mut ptys = state
        .ptys
        .lock()
        .map_err(|_| "PTY 管理器已锁定".to_string())?;
    let pty = ptys
        .get_mut(&process_id)
        .ok_or_else(|| "该进程不是可调整尺寸的 PTY 会话".to_string())?;
    pty.directory.check(&workspace, execution_mode)?;
    pty.master
        .resize(PtySize {
            rows,
            cols,
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|error| format!("调整 PTY 尺寸失败: {error}"))?;
    pty.rows = rows;
    pty.cols = cols;
    snapshot_pty(&process_id, pty)
}

/// 界面人工接手沿用其生命周期检查；Agent 输入必须带有效的当轮命令授权。
fn validate_process_input_access(workspace: &WorkspaceState, mode: Option<crate::execution_mode::ExecutionMode>) -> Result<(), String> {
    if mode.is_none() { return Ok(()); }
    let access = workspace.for_execution(mode);
    access.root()?;
    if access.commands_require_sandbox() {
        return Err("托管进程输入未实施项目沙箱，需要本轮有效的完全控制或本机完整访问授权".into());
    }
    Ok(())
}

fn status_process(id: &str, process: &mut ManagedProcess) -> Result<ProcessStatus, String> {
    let status = process
        .child
        .try_wait()
        .map_err(|error| format!("无法读取进程状态: {error}"))?;
    #[cfg(windows)]
    if status.is_some() {
        if let Some(job) = process.job.as_ref() { job.terminate_and_wait(std::time::Duration::from_secs(5))?; }
        drop(process.job.take());
    }
    Ok(ProcessStatus {
        id: id.to_string(),
        pid: process.child.id(),
        running: status.is_none(),
        exit_code: status.and_then(|value| value.code()),
    })
}

fn snapshot(id: &str, process: &mut ManagedProcess) -> Result<ProcessSnapshot, String> {
    let status = status_process(id, process)?;
    Ok(ProcessSnapshot {
        id: status.id,
        pid: status.pid,
        running: status.running,
        exit_code: status.exit_code,
        stdout: buffer_text(&process.stdout),
        stderr: buffer_text(&process.stderr),
        pty: false,
        rows: None,
        cols: None,
    })
}

fn status_pty(id: &str, pty: &mut ManagedPty) -> Result<ProcessStatus, String> {
    let status = pty
        .child
        .try_wait()
        .map_err(|error| format!("无法读取 PTY 状态: {error}"))?;
    #[cfg(windows)]
    if status.is_some() { drop(pty.job.take()); }
    Ok(ProcessStatus {
        id: id.to_string(),
        pid: pty.pid,
        running: status.is_none(),
        exit_code: status.map(|value| value.exit_code() as i32),
    })
}

fn snapshot_pty(id: &str, pty: &mut ManagedPty) -> Result<ProcessSnapshot, String> {
    let status = status_pty(id, pty)?;
    Ok(ProcessSnapshot {
        id: status.id,
        pid: status.pid,
        running: status.running,
        exit_code: status.exit_code,
        stdout: buffer_text(&pty.output),
        stderr: String::new(),
        pty: true,
        rows: Some(pty.rows),
        cols: Some(pty.cols),
    })
}

fn capture_pipe(pipe: impl Read + Send + 'static, target: Arc<Mutex<Vec<u8>>>) {
    capture_pipe_observed(pipe, target, None);
}

fn capture_pipe_observed(mut pipe: impl Read + Send + 'static, target: Arc<Mutex<Vec<u8>>>, observer: Option<CaptureObserver>) {
    thread::spawn(move || {
        let mut chunk = [0_u8; 4096];
        loop {
            let Ok(count) = pipe.read(&mut chunk) else {
                if let Some(observer) = &observer { observer(&[], true, false); }
                break;
            };
            if count == 0 {
                if let Some(observer) = &observer { observer(&[], true, true); }
                break;
            }
            if let Some(observer) = &observer { observer(&chunk[..count], false, true); }
            let Ok(mut buffer) = target.lock() else { break };
            buffer.extend_from_slice(&chunk[..count]);
            if buffer.len() > MAX_CAPTURE_BYTES {
                let overflow = buffer.len() - MAX_CAPTURE_BYTES;
                buffer.drain(..overflow);
            }
        }
    });
}

fn buffer_text(buffer: &Arc<Mutex<Vec<u8>>>) -> String {
    buffer
        .lock()
        .map(|value| String::from_utf8_lossy(&value).to_string())
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    #[test]
    fn process_intent_rejects_a_different_project() {
        let first = tempfile::tempdir().unwrap();
        let second = tempfile::tempdir().unwrap();
        let dir = super::ProcessDirectory::open(first.path()).unwrap();
        dir.check(&crate::workspace::WorkspaceState::new(first.path().into()), None).unwrap();
        assert!(dir.check(&crate::workspace::WorkspaceState::new(second.path().into()), None).is_err());
    }

    #[test]
    fn agent_process_input_requires_active_machine_grant() {
        use crate::{execution_mode::ExecutionMode, run_access::RunAccessRequest, workspace::WorkspaceState};
        let root = tempfile::tempdir().unwrap();
        let workspace = WorkspaceState::new(root.path().into());
        let mut request = RunAccessRequest { workspace_path: root.path().to_string_lossy().into_owned(),
            run_id: "process-input".into(), execution_mode: ExecutionMode::Fullauto, access_scope: "machine".into(),
            read_only: false, computer: false, computer_target: None };
        assert!(super::validate_process_input_access(&workspace, None).is_ok());
        assert!(super::validate_process_input_access(&workspace, Some(ExecutionMode::Fullauto)).is_err());
        let token = workspace.begin_run_access(&request).unwrap();
        let mode = serde_json::from_value(serde_json::json!({"grant":token})).unwrap();
        assert!(super::validate_process_input_access(&workspace, Some(mode)).is_ok());
        let readonly = serde_json::from_value(serde_json::json!({"grant":token,"readOnly":true})).unwrap();
        assert!(super::validate_process_input_access(&workspace, Some(readonly)).is_err());
        workspace.revoke_run_access(&token).unwrap();
        assert!(super::validate_process_input_access(&workspace, Some(mode)).is_err());
        request.access_scope = "project".into();
        let token = workspace.begin_run_access(&request).unwrap();
        let mode = serde_json::from_value(serde_json::json!({"grant":token})).unwrap();
        assert!(super::validate_process_input_access(&workspace, Some(mode)).is_ok());
        request.execution_mode = ExecutionMode::Autoedit;
        let token = workspace.begin_run_access(&request).unwrap();
        let mode = serde_json::from_value(serde_json::json!({"grant":token})).unwrap();
        assert!(super::validate_process_input_access(&workspace, Some(mode)).is_err());
    }
    use super::*;
    use std::time::Duration;

    #[cfg(windows)]
    #[test]
    fn managed_service_http_probe_covers_real_responses_and_lifecycle() {
        use std::io::{BufRead, BufReader};
        let resources = ResourceState::new();
        let state = ProcessState::default();
        let program = r#"const server=require('node:http').createServer((req,res)=>{
            if(req.url==='/slow'){setTimeout(()=>res.end('late'),1000);return;}
            if(req.url==='/exit'){process.exit(9);return;}
            if(req.url==='/redirect'){res.writeHead(302,{location:'https://example.com/'});res.end();return;}
            res.writeHead(req.url==='/error'?503:200,{'content-type':req.url==='/binary'?'application/octet-stream':'application/json'});
            res.end(req.url==='/large'?'x'.repeat(20000):'{"ok":true}');
        });server.listen(0,'127.0.0.1',()=>console.log('http://127.0.0.1:'+server.address().port));
        setTimeout(()=>process.exit(99),30000);"#;
        let mut command = background_command("node.exe");
        command.args(["-e", program]).stdout(Stdio::piped()).stderr(Stdio::piped());
        let (mut child, job) = crate::command_job::CommandJob::spawn(&mut command, |child| resources.attach_child(child)).unwrap();
        let pid = child.id();
        let stdout = child.stdout.take().unwrap();
        let (sender, receiver) = std::sync::mpsc::channel();
        thread::spawn(move || {
            let mut line = String::new();
            let result = BufReader::new(stdout).read_line(&mut line).map(|_| line.trim().to_string());
            let _ = sender.send(result);
        });
        state.processes.lock().unwrap().insert("service".into(), ManagedProcess { directory: super::ProcessDirectory::open(std::path::Path::new(".")).unwrap(), child, job: Some(job), stdin: None,
            stdout: Arc::new(Mutex::new(Vec::new())), stderr: Arc::new(Mutex::new(Vec::new())) });
        let url = receiver.recv_timeout(Duration::from_secs(10)).unwrap().unwrap();
        tauri::async_runtime::block_on(async {
            let check = crate::process_service::probe(&state, "service", pid, &url, Duration::from_secs(2)).await.unwrap();
            assert!(check.ready); assert_eq!(check.http_status, Some(200)); assert_eq!(check.body_preview, "{\"ok\":true}");
            for path in ["/error", "/redirect"] {
                let check = crate::process_service::probe(&state, "service", pid, &format!("{url}{path}"), Duration::from_secs(2)).await.unwrap();
                assert!(!check.ready); assert!(!check.error.is_empty());
                assert_eq!(check.http_status, Some(if path == "/error" { 503 } else { 302 }));
            }
            let binary = crate::process_service::probe(&state, "service", pid, &format!("{url}/binary"), Duration::from_secs(2)).await.unwrap();
            assert!(binary.ready); assert!(binary.body_preview.is_empty());
            let large = crate::process_service::probe(&state, "service", pid, &format!("{url}/large"), Duration::from_secs(2)).await.unwrap();
            assert!(large.body_truncated); assert_eq!(large.body_preview.len(), 8192);
            let timeout = crate::process_service::probe(&state, "service", pid, &format!("{url}/slow"), Duration::from_millis(50)).await.unwrap();
            assert!(!timeout.ready); assert!(timeout.error.contains("超时"));
            assert!(crate::process_service::probe(&state, "service", pid + 1, &url, Duration::from_secs(1)).await.is_err());
            assert!(crate::process_service::probe(&state, "external", pid, &url, Duration::from_secs(1)).await.is_err());
            let commands = crate::command_cancellation::CommandState::default();
            let ticket = commands.register(Some("service-cancel".into())).unwrap();
            thread::spawn(move || { thread::sleep(Duration::from_millis(30)); commands.cancel("service-cancel").unwrap(); });
            let cancelled = ticket.run(crate::process_service::probe(&state, "service", pid, &format!("{url}/slow"), Duration::from_secs(2))).await;
            assert!(cancelled.unwrap_err().contains("cancelled"));
            assert!(checked_process_running(&state, "service", pid).is_ok());
            let unused = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            let unavailable_url = format!("http://{}", unused.local_addr().unwrap());
            drop(unused);
            let unavailable = crate::process_service::probe(&state, "service", pid, &unavailable_url, Duration::from_secs(1)).await.unwrap();
            assert!(!unavailable.ready); assert!(unavailable.http_status.is_none());
            assert!(unavailable.error.contains("连接") || unavailable.error.contains("超时"));
            let exit = crate::process_service::probe(&state, "service", pid, &format!("{url}/exit"), Duration::from_secs(2)).await;
            assert!(exit.is_err() || !exit.unwrap().ready);
            let started = std::time::Instant::now();
            while checked_process_running(&state, "service", pid).is_ok() {
                assert!(started.elapsed() < Duration::from_secs(2));
                thread::sleep(Duration::from_millis(10));
            }
            assert!(crate::process_service::probe(&state, "service", pid, &url, Duration::from_secs(1)).await.is_err());
        });
        assert_eq!(status_summaries(&state, &["service".into()]).unwrap()[0].exit_code, Some(9));
    }

    #[cfg(windows)]
    #[test]
    fn status_summaries_observe_exit_without_copying_output() {
        let resources = ResourceState::new();
        let state = ProcessState::default();
        let mut command = background_command("node.exe");
        command.args(["-e", "setTimeout(()=>process.exit(7),300)"]);
        let (child, job) = crate::command_job::CommandJob::spawn(&mut command, |child| resources.attach_child(child)).unwrap();
        let stdout = Arc::new(Mutex::new(vec![b'x'; MAX_CAPTURE_BYTES]));
        let process = ManagedProcess { directory: super::ProcessDirectory::open(std::path::Path::new(".")).unwrap(), child, job: Some(job), stdin: None, stdout: stdout.clone(), stderr: Arc::new(Mutex::new(Vec::new())) };
        state.processes.lock().unwrap().insert("normal".into(), process);
        let pty = create_pty_process(&resources, "node.exe", vec!["-e".into(), "setInterval(()=>{},1000)".into()],
            std::env::current_dir().unwrap(), 24, 80).unwrap();
        state.ptys.lock().unwrap().insert("pty".into(), pty);
        let locked_output = stdout.lock().unwrap();
        let statuses = status_summaries(&state, &["normal".into(), "pty".into()]).unwrap();
        assert_eq!(statuses.len(), 2);
        assert!(statuses.iter().all(|status| status.running));
        for status in statuses {
            let value = serde_json::to_value(status).unwrap();
            assert_eq!(value.as_object().unwrap().len(), 4);
            assert!(value.get("stdout").is_none());
        }
        drop(locked_output);
        assert!(status_summaries(&state, &[]).unwrap().is_empty());
        assert!(status_summaries(&state, &["external".into()]).is_err());
        let started = std::time::Instant::now();
        loop {
            let status = status_summaries(&state, &["normal".into()]).unwrap().remove(0);
            if !status.running { assert_eq!(status.exit_code, Some(7)); break; }
            assert!(started.elapsed() < Duration::from_secs(10));
            thread::sleep(Duration::from_millis(10));
        }
        let process_status = snapshot("normal", state.processes.lock().unwrap().get_mut("normal").unwrap()).unwrap();
        assert!(!process_status.running);
        assert_eq!(process_status.stdout.len(), MAX_CAPTURE_BYTES);
        state.ptys.lock().unwrap().get_mut("pty").unwrap().stop().unwrap();
        assert!(!status_summaries(&state, &["pty".into()]).unwrap()[0].running);
    }

    #[cfg(windows)]
    #[test]
    fn managed_process_stop_and_drop_release_descendants() {
        use std::io::{BufRead, BufReader};
        use windows_sys::Win32::{Foundation::CloseHandle, System::Threading::{OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE}};
        for explicit_stop in [true, false] {
            let resources = ResourceState::new();
            let mut command = background_command("node.exe");
            command.args(["-e", "const p=require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'}); console.log(p.pid); setInterval(()=>{},1000)"])
                .stdout(Stdio::piped());
            let (mut child, job) = crate::command_job::CommandJob::spawn(&mut command, |c| resources.attach_child(c)).unwrap();
            let pipe = child.stdout.take().unwrap();
            let mut process = ManagedProcess {
                directory: super::ProcessDirectory::open(std::path::Path::new(".")).unwrap(),
                child, job: Some(job), stdin: None,
                stdout: Arc::new(Mutex::new(Vec::new())), stderr: Arc::new(Mutex::new(Vec::new())),
            };
            let (tx, rx) = std::sync::mpsc::channel();
            thread::spawn(move || {
                let mut line = String::new();
                let result = BufReader::new(pipe).read_line(&mut line).map(|_| line);
                let _ = tx.send(result);
            });
            let pid = rx.recv_timeout(Duration::from_secs(10)).unwrap().unwrap().trim().parse::<u32>().unwrap();
            let handle = unsafe { OpenProcess(PROCESS_SYNCHRONIZE, 0, pid) };
            assert!(!handle.is_null());
            if explicit_stop {
                process.stop().unwrap();
                process.stop().unwrap(); // 重复点击停止应幂等。
                assert!(!snapshot("fixture", &mut process).unwrap().running);
            }
            drop(process);
            let result = unsafe { WaitForSingleObject(handle, 5000) };
            unsafe { CloseHandle(handle); }
            assert_eq!(result, 0, "停止或释放托管进程必须清理子进程");
        }
    }

    #[cfg(windows)]
    #[test]
    fn conpty_stop_and_drop_clean_children_without_stopping_other_sessions() {
        use windows_sys::Win32::{Foundation::CloseHandle, System::Threading::{OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE}};
        let resources = ResourceState::new();
        let mut other = create_pty_process(&resources, "node.exe",
            vec!["-e".into(), "setInterval(()=>{},1000)".into()],
            std::env::current_dir().unwrap(), 24, 80).unwrap();
        for explicit_stop in [true, false] {
            let dir = tempfile::tempdir().unwrap();
            let mut process = create_pty_process(&resources, "node.exe", vec!["-e".into(),
                "const p=require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'}); require('fs').writeFileSync('child.pid',String(p.pid)); setInterval(()=>{},1000)".into()],
                dir.path().to_path_buf(), 24, 80).unwrap();
            let started = std::time::Instant::now();
            let pid = loop {
                if let Ok(text) = std::fs::read_to_string(dir.path().join("child.pid")) {
                    if let Ok(pid) = text.parse::<u32>() { break pid; }
                }
                assert!(started.elapsed() < Duration::from_secs(10), "PTY 子进程未就绪");
                thread::sleep(Duration::from_millis(10));
            };
            let handle = unsafe { OpenProcess(PROCESS_SYNCHRONIZE, 0, pid) };
            assert!(!handle.is_null());
            if explicit_stop {
                process.stop().unwrap();
                process.stop().unwrap();
                assert!(!snapshot_pty("fixture", &mut process).unwrap().running);
            }
            drop(process);
            let result = unsafe { WaitForSingleObject(handle, 5000) };
            unsafe { CloseHandle(handle); }
            assert_eq!(result, 0, "PTY 后代必须退出");
            assert!(other.child.try_wait().unwrap().is_none(), "其他 PTY 会话必须保持运行");
        }
        other.stop().unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn conpty_runs_command_captures_output_and_resizes() {
        let resources = ResourceState::new();
        let mut process = create_pty_process(
            &resources,
            "cmd.exe",
            vec!["/D".into(), "/Q".into()],
            std::env::current_dir().unwrap(),
            20,
            90,
        )
        .unwrap();
        process
            .master
            .resize(PtySize {
                rows: 30,
                cols: 100,
                pixel_width: 0,
                pixel_height: 0,
            })
            .unwrap();
        let size = process.master.get_size().unwrap();
        assert_eq!((size.rows, size.cols), (30, 100));
        process
            .writer
            .write_all(b"echo CODEGHOST_PTY_OK\rexit\r")
            .unwrap();
        process.writer.flush().unwrap();
        for _ in 0..500 {
            if let Some(status) = process.child.try_wait().unwrap() {
                assert!(status.success());
                for _ in 0..50 {
                    if buffer_text(&process.output).contains("CODEGHOST_PTY_OK") {
                        return;
                    }
                    thread::sleep(Duration::from_millis(10));
                }
                break;
            }
            thread::sleep(Duration::from_millis(10));
        }
        let _ = process.child.kill();
        panic!(
            "PTY command did not exit or output was not captured: {}",
            buffer_text(&process.output)
        );
    }
}
