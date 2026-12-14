//! 远程下载复用原有终端生命周期；拒绝覆盖目录和隐式合并。
use super::*;
use crate::{command_cancellation::CommandState, system_resources::ResourceState};
use std::{path::Path, sync::atomic::{AtomicBool, Ordering}, time::Duration};

const NETWORK_TIMEOUT_SECS: u64 = 300;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RemoteRequest {
    pub repo_path: String,
    pub url: Option<String>,
    pub workspace_path: Option<String>,
    pub timeout_secs: Option<u64>,
}

/// 参数结构与原生运行共享；command_id 使用既有停止通道。
#[tauri::command]
pub fn git_clone(workspace: State<'_, WorkspaceState>, resources: State<'_, ResourceState>,
    commands: State<'_, CommandState>, request: RemoteRequest, command_id: Option<String>,
    sandbox: State<'_, crate::command_sandbox::CommandSandboxState>,
    execution_mode: Option<crate::execution_mode::ExecutionMode>) -> GitResult<String> {
    let workspace = workspace.for_execution(execution_mode);
    let ticket = match commands.register(command_id) { Ok(ticket) => ticket, Err(error) => return GitResult::err(error) };
    execute_with_sandbox(&workspace, &resources, request, true, &ticket.cancelled, sandbox.enabled() && workspace.commands_require_sandbox())
}

/// 只拉取当前分支的既有上游，不自动 stash、合并或覆盖现场。
#[tauri::command]
pub fn git_pull(workspace: State<'_, WorkspaceState>, resources: State<'_, ResourceState>,
    commands: State<'_, CommandState>, request: RemoteRequest, command_id: Option<String>,
    sandbox: State<'_, crate::command_sandbox::CommandSandboxState>,
    execution_mode: Option<crate::execution_mode::ExecutionMode>) -> GitResult<String> {
    let workspace = workspace.for_execution(execution_mode);
    let ticket = match commands.register(command_id) { Ok(ticket) => ticket, Err(error) => return GitResult::err(error) };
    execute_with_sandbox(&workspace, &resources, request, false, &ticket.cancelled, sandbox.enabled() && workspace.commands_require_sandbox())
}

pub(crate) fn execute(workspace: &WorkspaceState, resources: &ResourceState, request: RemoteRequest,
    clone: bool, cancelled: &AtomicBool) -> GitResult<String> {
    execute_with_sandbox(workspace, resources, request, clone, cancelled, false)
}

pub(crate) fn execute_with_sandbox(workspace: &WorkspaceState, resources: &ResourceState, request: RemoteRequest,
    clone: bool, cancelled: &AtomicBool, sandboxed: bool) -> GitResult<String> {
    match run(workspace, resources, &request, clone, cancelled, sandboxed) {
        Ok(message) => GitResult::ok(crate::support::sanitize_support_text(&message)),
        Err(error) => GitResult::err(crate::support::sanitize_support_text(&error)),
    }
}

fn run(workspace: &WorkspaceState, resources: &ResourceState, request: &RemoteRequest,
    clone: bool, cancelled: &AtomicBool, sandboxed: bool) -> Result<String, String> {
    if workspace.is_read_only() { return Err("仅预览模式禁止克隆或拉取代码".into()); }
    if cancelled.load(Ordering::Acquire) { return Err("Git 操作已取消，尚未开始".into()); }
    let timeout = request.timeout_secs.unwrap_or(NETWORK_TIMEOUT_SECS);
    if !(1..=600).contains(&timeout) { return Err("Git 超时必须为 1 到 600 秒".into()); }
    let root = request.workspace_path.as_deref();
    let mut command = if clone { prepare_clone(workspace, request)? } else { prepare_pull(workspace, request)? };
    command.env("GIT_TERMINAL_PROMPT", "0").env("GCM_INTERACTIVE", "Never")
        .env("GIT_SSH_COMMAND", "ssh -oBatchMode=yes -oStrictHostKeyChecking=yes")
        .stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    let result = if sandboxed {
        let cwd = command.get_current_dir().ok_or("Git命令缺少工作目录")?;
        let write_root = sandbox_write_root(workspace, root, cwd, clone)?;
        crate::terminal::run_prepared_sandboxed_command(workspace, resources, &command, Duration::from_secs(timeout),
            crate::terminal::PreparedSandboxScope { workspace_path: root, write_root: &write_root }, cancelled)?
    } else {
        crate::terminal::run_prepared_command(workspace, resources, command, Duration::from_secs(timeout), root, cancelled, (None, None))?
    };
    let detail = [result.stdout.trim(), result.stderr.trim()].into_iter().filter(|part| !part.is_empty()).collect::<Vec<_>>().join("\n");
    if !result.success {
        return Err(format!("Git {}{}（退出码 {:?}）: {detail}\n未自动清理或重试，请核对目标目录。",
            if clone { "克隆" } else { "拉取" }, if result.cancelled { "已停止" } else { "失败" }, result.exit_code));
    }
    Ok(if detail.is_empty() { "Git 操作已完成".into() } else { detail })
}

/// 普通仓库只租用自身；Worktree共用元数据时取已授权的最小共同父目录。
fn sandbox_write_root(workspace: &WorkspaceState, root: Option<&str>, cwd: &Path, clone: bool) -> Result<PathBuf, String> {
    let mut scope = workspace.resolve_existing_for(root, &cwd.to_string_lossy())?;
    if clone { return Ok(scope); }
    for flag in ["--absolute-git-dir", "--git-common-dir"] {
        let path = run_scoped_git(cwd, &["rev-parse", flag])?;
        let path = if Path::new(&path).is_absolute() { PathBuf::from(path) } else { cwd.join(path) };
        let path = workspace.resolve_existing_for(root, &path.to_string_lossy())?;
        while !path.starts_with(&scope) {
            if !scope.pop() { return Err("Git元数据与工作目录没有共同授权范围".into()); }
        }
    }
    workspace.resolve_existing_for(root, &scope.to_string_lossy())
}

fn network_command(path: &Path) -> std::process::Command {
    let mut command = readonly_git_command(path);
    command.current_dir(crate::process_command::command_working_directory(path));
    if let Some(socket) = std::env::var_os("SSH_AUTH_SOCK") { command.env("SSH_AUTH_SOCK", socket); }
    // 不运行 ext 等远程 helper。已有用户 Git/SSH 认证继续由本机配置承担。
    command.args(["-c", "protocol.allow=never", "-c", "protocol.https.allow=always",
        "-c", "protocol.ssh.allow=always", "-c", "credential.interactive=never"]);
    command
}

fn validate_url(workspace: &WorkspaceState, root: Option<&str>, input: &str) -> Result<bool, String> {
    if input.is_empty() || input.trim() != input || input.starts_with('-') || input.chars().any(char::is_control) {
        return Err("仓库地址为空或包含无效字符".into());
    }
    if input.starts_with("https://") || input.starts_with("ssh://") {
        let url = url::Url::parse(input).map_err(|_| "仓库地址格式无效")?;
        if url.host_str().is_none() || url.password().is_some() || url.query().is_some() || url.fragment().is_some()
            || (url.scheme() == "https" && !url.username().is_empty()) {
            return Err("请使用不含密码、Token 或查询参数的 HTTPS/SSH 仓库地址，认证沿用本机 Git 配置".into());
        }
        return Ok(false);
    }
    if let Some((host, path)) = input.split_once(':') {
        let host = host.strip_prefix("git@").unwrap_or(host);
        if !host.is_empty() && !host.contains(['/', '\\', '@']) && !host.starts_with('-') && !path.is_empty()
            && host.chars().all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '.' | '-')) && !input.contains("://")
            && !Path::new(input).is_absolute() {
            return Ok(false);
        }
    }
    // 本机仓库也可复用，但读取同样必须位于授权范围，不能借 clone 绕过路径授权。
    let source = workspace.resolve_existing_for(root, input).map_err(|_| "支持 HTTPS、SSH 或授权目录内的本机仓库路径")?;
    if !source.is_dir() { return Err("本机仓库来源必须是目录".into()); }
    Ok(true)
}

fn prepare_clone(workspace: &WorkspaceState, request: &RemoteRequest) -> Result<std::process::Command, String> {
    let root = request.workspace_path.as_deref();
    let path = workspace.resolve_for_write_for(root, &request.repo_path)?;
    if std::fs::symlink_metadata(&path).is_ok() { return Err("克隆目标已存在，请选择全新目录；未覆盖任何文件".into()); }
    let parent = path.parent().filter(|path| path.is_dir()).ok_or("请先选择已存在的父目录")?;
    let url = request.url.as_deref().ok_or("克隆需要仓库地址")?;
    validate_url(workspace, root, url)?;
    let expanded = run_scoped_git(parent, &["ls-remote", "--get-url", "--", url])?;
    let local = validate_url(workspace, root, &expanded)?;
    let expanded = if local {
        crate::process_command::command_working_directory(&workspace.resolve_existing_for(root, &expanded)?).to_string_lossy().into_owned()
    } else { expanded };
    let mut command = network_command(parent);
    if local { command.args(["-c", "protocol.file.allow=always"]); }
    std::fs::create_dir(&path).map_err(|error| format!("无法预留全新克隆目录：{error}"))?;
    // 只给全新目标租用写标签；在父目录运行会迫使沙箱扫描所有同级工程。
    command.current_dir(crate::process_command::command_working_directory(&path));
    command.args(["-c", "core.bare=false", "clone", "--template=", "--no-hardlinks", "--no-recurse-submodules", "--"])
        .arg(expanded).arg(crate::process_command::command_working_directory(&path));
    Ok(command)
}

fn prepare_pull(workspace: &WorkspaceState, request: &RemoteRequest) -> Result<std::process::Command, String> {
    let root = request.workspace_path.as_deref();
    let path = resolve_repo(workspace, &request.repo_path, root)?;
    validate_git_commit_metadata(workspace, &path, root)?;
    for name in ["FETCH_HEAD", "ORIG_HEAD", "packed-refs", "shallow", "objects/pack"] {
        let target = run_scoped_git(&path, &["rev-parse", "--git-path", name])?;
        let target = if Path::new(&target).is_absolute() { PathBuf::from(target) } else { path.join(target) };
        if std::fs::symlink_metadata(&target).is_ok() { workspace.resolve_existing_for(root, &target.to_string_lossy())?; }
        workspace.resolve_for_write_for(root, &target.to_string_lossy())?;
    }
    if !read_status(&path)?.is_empty() { return Err("工作区有未提交或未跟踪文件，请先提交或自行整理；未执行拉取".into()); }
    run_scoped_git(&path, &["rev-parse", "--abbrev-ref", "@{upstream}"])
        .map_err(|_| "当前分支尚未配置上游，请先设置跟踪分支")?;
    let branch = run_scoped_git(&path, &["symbolic-ref", "--quiet", "--short", "HEAD"])?;
    let remote = run_scoped_git(&path, &["config", "--get", &format!("branch.{branch}.remote")])?;
    if remote == "." { return Err("当前上游为本机分支，请使用分支管理合并".into()); }
    let url = run_scoped_git(&path, &["remote", "get-url", "--", &remote])?;
    let local = validate_url(workspace, root, &url)?;
    let mut command = network_command(&path);
    if local { command.args(["-c", "protocol.file.allow=always"]); }
    command.args(["pull", "--ff-only", "--no-rebase", "--no-recurse-submodules"]);
    Ok(command)
}

#[cfg(test)]
#[path = "git_remote_tests.rs"]
mod tests;
