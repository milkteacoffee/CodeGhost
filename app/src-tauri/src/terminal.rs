// ══════════════════════════════════════════════════
// 终端工具 - 执行 shell 命令
// ══════════════════════════════════════════════════

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::Read;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};
use tauri::{command, Manager};

use crate::process_command::{background_command, command_working_directory};
use crate::system_resources::ResourceState;
use crate::workspace::WorkspaceState;
use crate::workspace_changes::{WorkspaceChanges, WorkspaceSnapshot};

const COMMAND_TIMEOUT: Duration = Duration::from_secs(120);
const MAX_COMMAND_OUTPUT_BYTES: usize = 1024 * 1024;
/// 沙箱路径按字符截断：它拿到的是管道里读出的字符串，没有字节流可数。
const MAX_SANDBOX_OUTPUT_CHARS: usize = 256 * 1024;

#[derive(Default)]
struct CapturedPipe {
    bytes: Mutex<Vec<u8>>,
    truncated: AtomicBool,
    done: AtomicBool,
    read_error: Mutex<Option<String>>,
}

#[derive(Serialize, Deserialize)]
pub struct CommandResult {
    pub success: bool,
    #[serde(default)]
    pub cancelled: bool,
    #[serde(default)]
    pub sandboxed: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub outcome_unknown: bool,
    pub stdout: String,
    pub stderr: String,
    pub exit_code: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub workspace_changes: Option<WorkspaceChanges>,
}

/// 执行 shell 命令
#[command]
pub async fn exec_command(
    app: tauri::AppHandle,
    cmd: String,
    args: Vec<String>,
    cwd: Option<String>,
    timeout_secs: Option<u64>,
    env: Option<HashMap<String, String>>,
    workspace_path: Option<String>,
    track_workspace_changes: Option<bool>,
    command_id: Option<String>,
    execution_mode: Option<crate::execution_mode::ExecutionMode>,
    operation_id: Option<String>,
    command_ticket: String,
) -> Result<crate::command_intent::Outcome, String> {
    let ticket = app.state::<crate::command_cancellation::CommandState>().register(command_id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let store = crate::persistent_kv::PersistentKvStore::from_app_data(&app.path().app_local_data_dir().map_err(|_| "无法定位Shell控制数据")?)?;
        let request = crate::command_intent::Request { cmd, args, cwd, timeout_secs, env, workspace_path,
            track_workspace_changes, operation_id, execution_mode };
        crate::command_intent::execute(&store, &app.state::<WorkspaceState>(), &app.state::<ResourceState>(),
            app.state::<crate::command_sandbox::CommandSandboxState>().enabled(), request, &command_ticket, &ticket.cancelled)
    }).await.map_err(|e| format!("命令执行线程异常：{e}"))?
}

fn cancelled_before_start() -> CommandResult {
    CommandResult { success: false, cancelled: true, sandboxed: false, outcome_unknown: false, stdout: String::new(),
        stderr: "命令已取消，尚未启动。".into(), exit_code: None, workspace_changes: None }
}

pub(crate) fn run_command(
    workspace: &WorkspaceState,
    resources: &ResourceState,
    cmd: String,
    args: Vec<String>,
    cwd: Option<String>,
    timeout_secs: Option<u64>,
    env: Option<HashMap<String, String>>,
    workspace_path: Option<String>,
    track_workspace_changes: Option<bool>,
    cancelled: &AtomicBool,
    sandboxed: bool,
) -> Result<CommandResult, String> {
    if cancelled.load(Ordering::Acquire) { return Ok(cancelled_before_start()); }
    if cmd.trim().is_empty() {
        return Err("命令不能为空".to_string());
    }
    validate_shell_arguments(&cmd, &args)?;
    let working_dir = match cwd {
        Some(path) => workspace.resolve_existing_for(workspace_path.as_deref(), &path)?,
        None => workspace.root_for(workspace_path.as_deref())?,
    };
    if !working_dir.is_dir() {
        return Err("命令工作目录必须是已存在的目录".to_string());
    }
    let mut command = execution_command(&cmd, &args);

    command.current_dir(command_working_directory(&working_dir));
    if let Some(values) = &env {
        for (key, value) in values {
            if is_safe_env_name(&key) {
                command.env(key, value);
            }
        }
    }

    // 一次性命令没有交互输入。不能继承宿主的 stdin：原生 CLI 的 stdin
    // 是保持打开的取消通道，Git 等程序会因此等待输入，直至命令超时。
    // 需要输入交互的命令应使用托管 PTY，而不是消费宿主协议管道。
    command.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());

    let timeout = Duration::from_secs(
        timeout_secs
            .unwrap_or(COMMAND_TIMEOUT.as_secs())
            .clamp(1, 600),
    );
    let tracked_root = if track_workspace_changes.unwrap_or(false) {
        Some(workspace.root_for(workspace_path.as_deref())?)
    } else { None };
    let snapshot = tracked_root.as_deref().map(|root| WorkspaceSnapshot::capture_cancellable(root, cancelled));
    if cancelled.load(Ordering::Acquire) { return Ok(cancelled_before_start()); }

    if sandboxed {
        let project = workspace.access_root_for(&workspace.root_for(workspace_path.as_deref())?);
        return run_sandboxed(&working_dir, &cmd, &args, env.as_ref(), timeout, tracked_root.as_deref(),
            snapshot, cancelled, &project, resources);
    }

    run_prepared_command(workspace, resources, command, timeout, workspace_path.as_deref(), cancelled,
        (snapshot, tracked_root))
}

/// Git 等结构化调用复用终端的超时、取消、资源预算和输出排空；参数无需经过 shell。
pub(crate) fn run_prepared_command(
    workspace: &WorkspaceState, resources: &ResourceState, mut command: std::process::Command,
    timeout: Duration, workspace_path: Option<&str>, cancelled: &AtomicBool,
    tracking: (Option<WorkspaceSnapshot>, Option<std::path::PathBuf>),
) -> Result<CommandResult, String> {
    if cancelled.load(Ordering::Acquire) { return Ok(cancelled_before_start()); }
    let (snapshot, tracked_root) = tracking;
    #[cfg(windows)]
    let (mut child, command_job) = crate::command_job::CommandJob::spawn(&mut command, |child| resources.attach_child(child))?;
    #[cfg(not(windows))]
    let mut child = command
        .spawn()
        .map_err(|e| format!("Failed to execute command: {}", e))?;
    #[cfg(not(windows))]
    if let Err(error) = resources.attach_child(&child) {
        let _ = child.kill();
        let _ = child.wait();
        return Err(error);
    }
    let stdout = capture_command_pipe(child.stdout.take());
    let stderr = capture_command_pipe(child.stderr.take());
    let started = Instant::now();
    loop {
        if child
            .try_wait()
            .map_err(|e| format!("无法等待命令完成：{e}"))?
            .is_some()
        {
            break;
        }
        let was_cancelled = cancelled.load(Ordering::Acquire) || workspace.root_for(workspace_path).is_err();
        if was_cancelled || started.elapsed() >= timeout {
            #[cfg(windows)]
            drop(command_job);
            let _ = child.kill();
            let status = child.wait().map_err(|e| format!("无法终止命令：{e}"))?;
            wait_for_capture(&stdout, &stderr);
            return Ok(CommandResult {
                outcome_unknown: false,
                sandboxed: false,
                success: false,
                cancelled: was_cancelled,
                stdout: captured_text(&stdout),
                stderr: format!(
                    "{}\n{}",
                    if was_cancelled { "命令已按停止请求终止。".to_string() }
                    else { format!("命令超过 {} 秒，已终止。", timeout.as_secs()) },
                    captured_text(&stderr)
                ),
                exit_code: status.code(),
                workspace_changes: snapshot.zip(tracked_root.as_deref()).map(|(before, root)| before.changes(root)),
            });
        }
        thread::sleep(Duration::from_millis(50));
    }
    let status = child.wait().map_err(|e| format!("无法读取命令状态：{e}"))?;
    #[cfg(windows)]
    drop(command_job);
    wait_for_capture(&stdout, &stderr);

    Ok(CommandResult {
        outcome_unknown: false,
        sandboxed: false,
        success: status.success() && capture_complete(&stdout) && capture_complete(&stderr),
        cancelled: false,
        stdout: captured_text(&stdout),
        stderr: captured_text(&stderr),
        exit_code: status.code(),
        workspace_changes: snapshot.zip(tracked_root.as_deref()).map(|(before, root)| before.changes(root)),
    })
}

/// 结构化Git命令保留已准备的参数与安全环境，直接进入受限进程，不经过shell重解析。
pub(crate) struct PreparedSandboxScope<'a> {
    pub workspace_path: Option<&'a str>,
    pub write_root: &'a std::path::Path,
}

pub(crate) fn run_prepared_sandboxed_command(
    workspace: &WorkspaceState, resources: &ResourceState, command: &std::process::Command,
    timeout: Duration, scope: PreparedSandboxScope<'_>, cancelled: &AtomicBool,
) -> Result<CommandResult, String> {
    if cancelled.load(Ordering::Acquire) { return Ok(cancelled_before_start()); }
    let project = workspace.resolve_existing_for(scope.workspace_path, &scope.write_root.to_string_lossy())?;
    let cwd = command.get_current_dir().ok_or("结构化命令缺少工作目录")?;
    let working_dir = workspace.resolve_existing_for(scope.workspace_path, &cwd.to_string_lossy())?;
    if !working_dir.starts_with(&project) { return Err("结构化Git命令目录不属于本次写入范围".into()); }
    let program = command.get_program().to_str().ok_or("命令程序路径不是有效UTF-8")?;
    #[cfg(windows)]
    let program = resolve_windows_program(program).to_string_lossy().into_owned();
    let args = command.get_args().map(|value| value.to_str().map(str::to_owned)
        .ok_or("命令参数不是有效UTF-8")).collect::<Result<Vec<_>, _>>()?;
    let environment = command.get_envs().filter_map(|(key, value)| value.map(|value| (key, value)))
        .map(|(key, value)| Ok((key.to_str().ok_or("环境变量名不是有效UTF-8")?.to_owned(),
            value.to_str().ok_or("环境变量值不是有效UTF-8")?.to_owned())))
        .collect::<Result<Vec<_>, &str>>()?;
    let output = crate::command_sandbox::spawn_sandboxed(&crate::command_sandbox::SandboxedCommand {
        program: &program, args: &args, cwd: &command_working_directory(&working_dir), workspace: Some(&project),
        resources: Some(resources), timeout_ms: timeout.as_millis().min(u32::MAX as u128) as u32,
        max_output_chars: MAX_SANDBOX_OUTPUT_CHARS, cancelled: Some(cancelled), env: &environment,
    })?;
    Ok(sandbox_command_result(output, None))
}

/// 把 (cmd, args) 解析成可直接执行的 (program, argv)。
///
/// 抽出来是因为沙箱路径不走 `std::process::Command`——它需要 program 字符串
/// 才能自己拼命令行交给 `CreateProcessAsUserW`。两条路径必须得到同一个结果，
/// 否则"开不开沙箱"会变成命令语义不一致。
fn resolve_command_invocation(cmd: &str, args: &[String]) -> (String, Vec<String>) {
    if let Some((program, arguments)) = crate::portable_runtime::invocation(std::ffi::OsStr::new(cmd), args) {
        return (program.to_string_lossy().into_owned(), arguments);
    }
    if !args.is_empty() {
        #[cfg(windows)]
        let program = resolve_windows_program(cmd).to_string_lossy().into_owned();
        #[cfg(not(windows))]
        let program = cmd.to_string();
        return (program, args.to_vec());
    }
    #[cfg(windows)]
    return ("cmd".to_string(), vec!["/D".to_string(), "/C".to_string(), cmd.to_string()]);
    #[cfg(not(windows))]
    return ("sh".to_string(), vec!["-c".to_string(), cmd.to_string()]);
}

/// exec_command没有交互输入，裸cmd必须带/c，避免把内置命令当作交互壳参数挂起。
fn validate_shell_arguments(cmd: &str, args: &[String]) -> Result<(), String> {
    if cfg!(windows) {
        let program = cmd.rsplit(['/', '\\']).next().unwrap_or(cmd).to_ascii_lowercase();
        let command_switch = args.iter().position(|arg| arg.get(..2).is_some_and(|prefix| prefix.eq_ignore_ascii_case("/c")));
        let interactive_switch = args.iter().position(|arg| arg.get(..2).is_some_and(|prefix| prefix.eq_ignore_ascii_case("/k")));
        if ["cmd", "cmd.exe"].contains(&program.as_str()) && !(args.len() == 1 && args[0] == "/?")
            && (command_switch.is_none() || interactive_switch.is_some_and(|index| index < command_switch.unwrap_or(usize::MAX))) {
            return Err("WINDOWS_SHELL_ARGUMENTS_REQUIRED: 一次性cmd命令需要args=[\"/d\",\"/c\",命令,参数]；未启动进程。删除空目录请使用remove_empty_dir。".into());
        }
    }
    Ok(())
}

/// 以 OS 级沙箱执行一条命令。
///
/// 与常规路径的三个真实差异，都会在结果里如实体现，不假装等价：
///   1. 没有 PTY，输出是管道读回的字符串；
///   2. 取消靠轮询标志后 `TerminateProcess`，不是 `Child::kill`；
///   3. 沙箱起不来时**直接失败**，绝不退回无沙箱执行——用户是看到"已开启"才触发的。
fn run_sandboxed(
    working_dir: &std::path::Path,
    cmd: &str,
    args: &[String],
    env: Option<&HashMap<String, String>>,
    timeout: Duration,
    tracked_root: Option<&std::path::Path>,
    snapshot: Option<WorkspaceSnapshot>,
    cancelled: &AtomicBool,
    project: &std::path::Path,
    resources: &ResourceState,
) -> Result<CommandResult, String> {
    let (program, argv) = resolve_command_invocation(cmd, args);
    let overrides: Vec<(String, String)> = env
        .map(|values| {
            values
                .iter()
                .filter(|(key, _)| is_safe_env_name(key))
                .map(|(key, value)| (key.clone(), value.clone()))
                .collect()
        })
        .unwrap_or_default();
    let process_dir = command_working_directory(working_dir);
    let request = crate::command_sandbox::SandboxedCommand {
        program: &program,
        args: &argv,
        cwd: &process_dir,
        workspace: Some(project),
        resources: Some(resources),
        timeout_ms: timeout.as_millis().min(u32::MAX as u128) as u32,
        max_output_chars: MAX_SANDBOX_OUTPUT_CHARS,
        cancelled: Some(cancelled),
        env: &overrides,
    };
    let output = crate::command_sandbox::spawn_sandboxed(&request)?;
    Ok(sandbox_command_result(output, snapshot.zip(tracked_root).map(|(before, root)| before.changes(root))))
}

fn sandbox_command_result(output: crate::command_sandbox::SandboxedOutput, workspace_changes: Option<WorkspaceChanges>) -> CommandResult {
    let success = output.exit_code == Some(0) && !output.timed_out && !output.cancelled
        && output.execution_errors.is_empty();
    let mut stderr = if output.cancelled {
        format!("命令已按停止请求终止。\n{}", output.stderr)
    } else if output.timed_out {
        format!("命令超过执行时限，已请求终止。\n{}", output.stderr)
    } else {
        output.stderr
    };
    for error in output.execution_errors {
        stderr.push_str(&format!("\n[CodeGhost 宿主诊断：{error}]"));
    }
    if let Some(note) = output.permission_note { stderr.push_str(&format!("\n[CodeGhost 沙箱权限说明：{note}]")); }
    CommandResult {
        outcome_unknown: false,
        sandboxed: true,
        success,
        cancelled: output.cancelled,
        stdout: output.stdout,
        stderr,
        exit_code: output.exit_code,
        workspace_changes,
    }
}

fn execution_command(cmd: &str, args: &[String]) -> std::process::Command {
    // Structured arguments must not be reparsed as shell source. Hooks and old
    // callers with an empty argument list retain their shell-command contract.
    let (program, argv) = resolve_command_invocation(cmd, args);
    let mut command = background_command(program);
    command.args(argv);
    command
}

#[cfg(windows)]
fn resolve_windows_program(cmd: &str) -> std::path::PathBuf {
    let path = std::path::Path::new(cmd);
    if path.extension().is_some() { return path.to_path_buf(); }
    let directories = if path.components().count() > 1 {
        vec![std::path::PathBuf::new()]
    } else {
        std::env::var_os("PATH").map(|paths| std::env::split_paths(&paths).collect()).unwrap_or_default()
    };
    for directory in directories {
        for extension in ["exe", "com", "cmd", "bat"] {
            let candidate = directory.join(path).with_extension(extension);
            if candidate.is_file() { return candidate; }
        }
    }
    path.to_path_buf()
}

fn capture_command_pipe<R: Read + Send + 'static>(pipe: Option<R>) -> Arc<CapturedPipe> {
    let capture = Arc::new(CapturedPipe::default());
    let state = Arc::clone(&capture);
    thread::spawn(move || {
        let Some(mut pipe) = pipe else {
            state.done.store(true, Ordering::Release);
            return;
        };
        let mut chunk = [0_u8; 8192];
        loop {
            let read = match pipe.read(&mut chunk) {
                Ok(read) => read,
                Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(error) => {
                    if let Ok(mut failure) = state.read_error.lock() {
                        *failure = Some(error.to_string());
                    }
                    break;
                }
            };
            if read == 0 {
                break;
            }
            if let Ok(mut bytes) = state.bytes.lock() {
                let remaining = MAX_COMMAND_OUTPUT_BYTES.saturating_sub(bytes.len());
                bytes.extend_from_slice(&chunk[..read.min(remaining)]);
                if read > remaining {
                    state.truncated.store(true, Ordering::Release);
                }
            }
        }
        state.done.store(true, Ordering::Release);
    });
    capture
}

fn wait_for_capture(stdout: &Arc<CapturedPipe>, stderr: &Arc<CapturedPipe>) {
    let started = Instant::now();
    while started.elapsed() < Duration::from_millis(250)
        && (!stdout.done.load(Ordering::Acquire) || !stderr.done.load(Ordering::Acquire))
    {
        thread::sleep(Duration::from_millis(5));
    }
}

fn captured_text(capture: &Arc<CapturedPipe>) -> String {
    let mut text = capture
        .bytes
        .lock()
        .map(|bytes| String::from_utf8_lossy(&bytes).to_string())
        .unwrap_or_default();
    if capture.truncated.load(Ordering::Acquire) {
        text.push_str("\n[CodeGhost：输出超过 1 MiB，后续内容已截断，但管道已持续排空]\n");
    }
    if let Ok(error) = capture.read_error.lock() {
        if let Some(error) = error.as_ref() {
            text.push_str(&format!("\n[CodeGhost：读取命令输出失败：{error}]\n"));
        }
    }
    if !capture.done.load(Ordering::Acquire) {
        text.push_str("\n[CodeGhost：输出管道尚未关闭，结果可能不完整；请检查后台子进程]\n");
    }
    text
}

fn capture_complete(capture: &CapturedPipe) -> bool {
    capture.done.load(Ordering::Acquire)
        && capture.read_error.lock().map(|error| error.is_none()).unwrap_or(false)
}

fn is_safe_env_name(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 64
        && value.chars().all(|character| {
            character.is_ascii_uppercase() || character.is_ascii_digit() || character == '_'
        })
}

/// 测试命令是否存在
pub fn command_exists(cmd: String) -> bool {
    let cmd = cmd.trim();
    // 这里只接受单个可执行文件名；不能让本应只读的探测命令携带 shell 元字符。
    if !is_command_name(cmd) {
        return false;
    }
    if crate::portable_runtime::invocation(std::ffi::OsStr::new(cmd), &[]).is_some()
        || crate::local_components::resolve_runtime(std::ffi::OsStr::new(cmd)).is_some() {
        return true;
    }
    #[cfg(target_os = "windows")]
    let test_cmd = format!("where {cmd}");
    #[cfg(not(target_os = "windows"))]
    let test_cmd = format!("command -v {}", cmd);

    #[cfg(target_os = "windows")]
    let mut command = background_command("cmd");
    #[cfg(target_os = "windows")]
    command.args(["/C", &test_cmd]);

    #[cfg(not(target_os = "windows"))]
    let mut command = background_command("sh");
    #[cfg(not(target_os = "windows"))]
    command.args(["-c", &test_cmd]);

    command
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|status| status.success())
        .unwrap_or(false)
}

fn is_command_name(value: &str) -> bool {
    !value.is_empty()
        && value.chars().all(|character| {
            character.is_ascii_alphanumeric() || matches!(character, '.' | '_' | '-')
        })
}

#[cfg(test)]
mod tests {
    #[test]
    #[cfg(windows)]
    fn cmd_arguments_require_a_noninteractive_switch_before_start() {
        for args in [vec!["rmdir", "empty"], vec!["/k", "rmdir", "empty"]] {
            let error = super::validate_shell_arguments("cmd", &args.into_iter().map(String::from).collect::<Vec<_>>()).unwrap_err();
            assert!(error.contains("WINDOWS_SHELL_ARGUMENTS_REQUIRED"));
        }
        for args in [vec!["/d", "/c", "echo", "ok"], vec!["/cecho ok"], vec!["/?"]] {
            assert!(super::validate_shell_arguments("C:\\Windows\\System32\\cmd.exe", &args.into_iter().map(String::from).collect::<Vec<_>>()).is_ok());
        }
    }
    use super::{
        capture_command_pipe, captured_text, is_command_name, is_safe_env_name, wait_for_capture,
        MAX_COMMAND_OUTPUT_BYTES,
    };
    use crate::process_command::background_command;
    use std::io::Cursor;
    use std::process::Stdio;
    use std::sync::atomic::Ordering;
    use std::thread;
    use std::time::Duration;

    #[cfg(windows)]
    #[test]
    fn read_only_command_in_fresh_nested_workspace_keeps_verification_current() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().canonicalize().unwrap();
        for relative in ["ordinary/file.ts", "node_modules/library.js"] {
            let path = root.join(relative);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, "unchanged").unwrap();
        }
        let workspace = crate::workspace::WorkspaceState::new(root);
        let result = super::run_command(&workspace, &crate::system_resources::ResourceState::default(),
            "node.exe".into(), vec!["--version".into()], None, Some(10), None, None, Some(true),
            &std::sync::atomic::AtomicBool::new(false), false).unwrap();
        assert!(result.success, "{}", result.stderr);
        let changes = result.workspace_changes.unwrap();
        assert!(changes.complete);
        assert_eq!(changes.total, 0);
        assert!(!changes.verification_invalidated);
        assert!(changes.code_version.is_some());
    }

    #[test]
    fn sandbox_result_preserves_exit_code_but_rejects_host_failures() {
        for (code, errors, timed_out, cancelled, expected) in [
            (Some(0), vec![], false, false, true),
            (Some(0), vec!["ReadFile failed".to_string()], false, false, false),
            (None, vec!["GetExitCodeProcess failed".to_string()], false, false, false),
            (Some(37), vec![], false, false, false),
            (Some(0), vec![], true, false, false),
            (Some(0), vec![], false, true, false),
        ] {
            let output = super::sandbox_command_result(crate::command_sandbox::SandboxedOutput {
                permission_note: None,
                stdout: "partial output".into(), stderr: "child stderr".into(), exit_code: code,
                execution_errors: errors.clone(), timed_out, cancelled,
            }, None);
            assert_eq!(output.success, expected);
            assert_eq!(output.exit_code, code);
            assert_eq!(output.stdout, "partial output");
            assert!(output.stderr.contains("child stderr"));
            if timed_out { assert!(output.stderr.contains("超过执行时限")); }
            if cancelled { assert!(output.stderr.contains("停止请求")); }
            for error in errors { assert!(output.stderr.contains(&error)); }
            assert!(!output.stderr.contains("命令未执行"));
        }
    }

    #[test]
    fn command_probe_only_accepts_a_single_executable_name() {
        assert!(is_command_name("cargo"));
        assert!(is_command_name("npm.cmd"));
        assert!(!is_command_name("cargo & whoami"));
        assert!(!is_command_name("cmd /c dir"));
    }

    #[test]
    fn hook_environment_only_accepts_portable_names() {
        assert!(is_safe_env_name("CODEGHOST_HOOK_EVENT"));
        assert!(!is_safe_env_name("Path"));
        assert!(!is_safe_env_name("BAD-NAME"));
    }

    #[test]
    fn structured_arguments_are_not_wrapped_in_a_shell() {
        let args = vec!["a b".to_string(), "%PATH% & literal".to_string()];
        let command = super::execution_command("example.exe", &args);
        assert_eq!(command.get_program(), "example.exe");
        assert_eq!(command.get_args().collect::<Vec<_>>(), args.iter().map(std::ffi::OsStr::new).collect::<Vec<_>>());
    }

    #[cfg(windows)]
    #[test]
    fn node_test_runner_accepts_verified_working_directory() {
        let directory = tempfile::Builder::new().prefix("codeghost node cwd ").tempdir().unwrap();
        std::fs::write(directory.path().join("directory.test.mjs"),
            "import { test } from 'node:test'; test('verified directory', () => {});").unwrap();
        let canonical = directory.path().canonicalize().unwrap();
        let output = super::execution_command("node", &[
            "--test".to_string(), "directory.test.mjs".to_string(),
        ]).current_dir(super::command_working_directory(&canonical))
            .output().expect("本机开发环境必须能够运行 Node 测试");
        assert!(output.status.success(), "{}{}",
            String::from_utf8_lossy(&output.stdout), String::from_utf8_lossy(&output.stderr));
        assert_eq!(super::command_working_directory(&canonical).canonicalize().unwrap(), canonical);
    }

    #[cfg(windows)]
    #[test]
    fn real_npm_runs_tests_in_a_workspace_with_spaces() {
        let dir = tempfile::Builder::new().prefix("codeghost npm ").tempdir().unwrap();
        std::fs::write(dir.path().join("package.json"),
            r#"{"name":"codeghost-command-fixture","version":"1.0.0","scripts":{"test":"node test.cjs"}}"#).unwrap();
        std::fs::write(dir.path().join("test.cjs"),
            "require('node:assert/strict').equal(2 + 2, 4); console.log('fixture passed');").unwrap();
        let output = super::execution_command("npm", &["test".to_string(), "--offline".to_string()])
            .current_dir(dir.path()).output().expect("本机开发环境必须能够运行 npm");
        assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
        assert!(String::from_utf8_lossy(&output.stdout).contains("fixture passed"));
        std::fs::write(dir.path().join("test.cjs"), "process.exitCode = 7;").unwrap();
        let failed = super::execution_command("npm", &["test".to_string(), "--offline".to_string()])
            .current_dir(dir.path()).output().unwrap();
        assert!(!failed.status.success(), "npm 测试失败不能被包装层吞掉");
    }

    #[cfg(windows)]
    #[test]
    fn real_structured_command_preserves_percent_and_shell_metacharacters() {
        let script = "[Console]::Out.Write('literal %PATH% & 中文 空格')";
        let output = super::execution_command("powershell.exe", &[
            "-NoProfile".to_string(), "-NonInteractive".to_string(),
            "-Command".to_string(), script.to_string(),
        ]).output().unwrap();
        assert!(output.status.success());
        let text = String::from_utf8_lossy(&output.stdout);
        assert!(text.contains("literal %PATH% &"), "{text}");
    }

    #[test]
    fn large_command_output_is_drained_and_bounded() {
        let capture = capture_command_pipe(Some(Cursor::new(vec![
            b'x';
            MAX_COMMAND_OUTPUT_BYTES
                + 65_536
        ])));
        for _ in 0..100 {
            if capture.done.load(Ordering::Acquire) {
                break;
            }
            thread::sleep(Duration::from_millis(5));
        }
        let text = captured_text(&capture);
        assert!(capture.done.load(Ordering::Acquire));
        assert!(capture.truncated.load(Ordering::Acquire));
        assert!(text.contains("输出超过 1 MiB"));
        assert!(text.len() < MAX_COMMAND_OUTPUT_BYTES + 200);
    }

    #[test]
    fn failed_output_capture_is_visible_and_not_successful() {
        struct FailingReader;
        impl std::io::Read for FailingReader {
            fn read(&mut self, _: &mut [u8]) -> std::io::Result<usize> {
                Err(std::io::Error::other("fixture pipe failure"))
            }
        }
        let capture = capture_command_pipe(Some(FailingReader));
        wait_for_capture(&capture, &capture);
        assert!(!super::capture_complete(&capture));
        assert!(captured_text(&capture).contains("读取命令输出失败"));
        let pending = std::sync::Arc::new(super::CapturedPipe::default());
        assert!(!super::capture_complete(&pending));
        assert!(captured_text(&pending).contains("结果可能不完整"));
    }

    #[test]
    fn interrupted_pipe_reads_are_retried_without_losing_output() {
        struct InterruptedReader(u8);
        impl std::io::Read for InterruptedReader {
            fn read(&mut self, bytes: &mut [u8]) -> std::io::Result<usize> {
                if self.0 == 0 {
                    self.0 = 1;
                    return Err(std::io::Error::from(std::io::ErrorKind::Interrupted));
                }
                if self.0 == 1 && !bytes.is_empty() {
                    self.0 = 2;
                    bytes[0] = b'x';
                    return Ok(1);
                }
                Ok(0)
            }
        }
        let capture = capture_command_pipe(Some(InterruptedReader(0)));
        wait_for_capture(&capture, &capture);
        assert!(super::capture_complete(&capture));
        assert_eq!(captured_text(&capture), "x");
    }

    #[cfg(windows)]
    #[test]
    fn real_large_output_command_does_not_deadlock() {
        let mut command = background_command("powershell.exe");
        command
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                "[Console]::Out.Write('x' * 1200000)",
            ])
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let mut child = command.spawn().unwrap();
        let stdout = capture_command_pipe(child.stdout.take());
        let stderr = capture_command_pipe(child.stderr.take());
        let started = std::time::Instant::now();
        let status = loop {
            if let Some(status) = child.try_wait().unwrap() {
                break status;
            }
            assert!(
                started.elapsed() < Duration::from_secs(10),
                "large-output command deadlocked"
            );
            thread::sleep(Duration::from_millis(10));
        };
        assert!(status.success());
        wait_for_capture(&stdout, &stderr);
        assert!(stdout.truncated.load(Ordering::Acquire));
        assert!(captured_text(&stdout).contains("输出超过 1 MiB"));
    }
}
