// ══════════════════════════════════════════════════
// Git 工具 - 提供 Git 操作能力
// ══════════════════════════════════════════════════

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::io::Write;
use std::path::PathBuf;
use std::process::Stdio;
use tauri::State;

use crate::process_command::background_command;
use crate::workspace::WorkspaceState;

#[path = "git_remote.rs"]
pub mod remote;

#[path = "git_push_intent.rs"]
pub mod push_intent;

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct GitFileStatus {
    pub path: String,
    pub status: String, // "modified", "added", "deleted", "untracked"
    pub staged: bool,
    pub unstaged: bool,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct GitDiffHunk {
    pub index: usize,
    pub header: String,
    pub preview: String,
    pub fingerprint: String,
    pub patch: String,
    pub additions: usize,
    pub deletions: usize,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct GitStatus {
    pub branch: String,
    pub files: Vec<GitFileStatus>,
    pub is_clean: bool,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct GitCommitInfo {
    pub hash: String,
    pub short_hash: String,
    pub subject: String,
    pub author: String,
    pub date: String,
    pub refs: String,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct GitBranchInfo {
    pub name: String,
    pub current: bool,
    pub remote: bool,
    pub upstream: String,
    pub local_name: String,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct GitWorktree {
    pub path: String,
    pub branch: String,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct GitWorktreeInfo {
    pub path: String,
    pub branch: String,
    pub head: String,
    pub is_main: bool,
    pub is_current: bool,
    pub locked: bool,
    pub prunable: bool,
    pub exists: bool,
    pub clean: bool,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct GitWorktreeRemoval {
    pub path: String,
    pub branch: String,
    pub branch_deleted: bool,
    pub message: String,
}

#[derive(Serialize, Debug)]
pub struct GitFileListSummary {
    pub limit: usize,
    pub total_count: usize,
    pub returned_count: usize,
    pub omitted_count: usize,
    pub excluded_count: usize,
    pub truncated: bool,
}

#[derive(Serialize, Debug)]
pub struct GitCommitListSummary {
    pub limit: usize,
    pub returned_count: usize,
    pub has_more: bool,
    pub omitted_count_lower_bound: usize,
    pub truncated: bool,
}

#[derive(Serialize)]
pub struct GitResult<T> {
    pub success: bool,
    pub data: Option<T>,
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub file_list_summary: Option<GitFileListSummary>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub commit_list_summary: Option<GitCommitListSummary>,
}

impl<T> GitResult<T> {
    fn ok(data: T) -> Self {
        Self {
            success: true,
            data: Some(data),
            error: None,
            file_list_summary: None,
            commit_list_summary: None,
        }
    }

    fn err(msg: String) -> Self {
        Self {
            success: false,
            data: None,
            error: Some(msg),
            file_list_summary: None,
            commit_list_summary: None,
        }
    }
}

fn resolve_repo(
    workspace: &WorkspaceState,
    repo_path: &str,
    workspace_path: Option<&str>,
) -> Result<PathBuf, String> {
    let path = workspace.resolve_existing_for(workspace_path, repo_path)?;
    if !path.is_dir() || !path.join(".git").exists() {
        return Err("Not a git repository in the active workspace".to_string());
    }
    Ok(path)
}

/// 获取 Git 仓库状态
#[tauri::command]
pub fn git_status(
    workspace: State<'_, WorkspaceState>,
    repo_path: String,
    workspace_path: Option<String>,
    execution_mode: Option<crate::execution_mode::ExecutionMode>,
) -> GitResult<GitStatus> {
    let workspace = workspace.for_execution(execution_mode);
    git_status_in_workspace(&workspace, repo_path, workspace_path)
}

pub fn git_status_in_workspace(workspace: &WorkspaceState, repo_path: String, workspace_path: Option<String>) -> GitResult<GitStatus> {
    let path = match resolve_repo(&workspace, &repo_path, workspace_path.as_deref()) {
        Ok(path) => path,
        Err(error) => return GitResult::err(error),
    };

    if let Err(error) = validate_git_metadata(workspace, &path, workspace_path.as_deref()) {
        return GitResult::err(error);
    }
    let branch = match read_current_branch(&path) {
        Ok(branch) => branch,
        Err(error) => return GitResult::err(error),
    };

    // 获取文件状态
    let files = match read_status(&path) {
        Ok(files) => files,
        Err(error) => return GitResult::err(error),
    };

    let is_clean = files.is_empty();

    GitResult::ok(GitStatus {
        branch,
        files,
        is_clean,
    })
}

fn read_current_branch(repo: &std::path::Path) -> Result<String, String> {
    // symbolic-ref 在首次提交之前同样可读取分支，不依赖 HEAD 提交存在。
    let output = readonly_git_command(repo)
        .args(["symbolic-ref", "--quiet", "--short", "HEAD"])
        .current_dir(repo)
        .output()
        .map_err(|error| format!("无法读取 Git 分支: {error}"))?;
    if output.status.success() {
        return Ok(String::from_utf8_lossy(&output.stdout).trim().to_string());
    }
    if output.status.code() == Some(1) {
        // 只有真实的 detached HEAD 才使用此标签；损坏的仓库必须报告错误。
        let commit = run_scoped_git(repo, &["rev-parse", "--verify", "--short", "HEAD"])?;
        return Ok(format!("分离 HEAD · {commit}"));
    }
    Err(format!("无法读取 Git 分支: {}", String::from_utf8_lossy(&output.stderr).trim()))
}

fn read_status(repo: &std::path::Path) -> Result<Vec<GitFileStatus>, String> {
    let output = readonly_git_command(repo)
        .args([
            "status",
            "--porcelain=v1",
            "-z",
            "--untracked-files=all",
        ])
        .current_dir(repo)
        .output()
        .map_err(|error| format!("无法读取 Git 状态: {error}"))?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).trim().to_string());
    }
    Ok(parse_porcelain_v1_z(&output.stdout))
}

fn parse_porcelain_v1_z(output: &[u8]) -> Vec<GitFileStatus> {
    let mut records = output.split(|byte| *byte == 0).filter(|record| !record.is_empty());
    let mut files = Vec::new();
    while let Some(record) = records.next() {
        if record.len() < 4 || record[2] != b' ' {
            continue;
        }
        let index_status = record[0];
        let worktree_status = record[1];
        let renamed = matches!(index_status, b'R' | b'C') || matches!(worktree_status, b'R' | b'C');
        let path = String::from_utf8_lossy(&record[3..]).into_owned();
        if renamed {
            // porcelain -z 把当前路径放在首条记录，下一条是重命名前的路径。
            let _original_path = records.next();
        }
        let status = if index_status == b'?' && worktree_status == b'?' {
            "untracked"
        } else if renamed {
            "renamed"
        } else if index_status == b'D' || worktree_status == b'D' {
            "deleted"
        } else if index_status == b'A' || worktree_status == b'A' {
            "added"
        } else {
            "modified"
        };
        files.push(GitFileStatus {
            path,
            status: status.to_string(),
            staged: index_status != b' ' && index_status != b'?',
            unstaged: worktree_status != b' ' || (index_status == b'?' && worktree_status == b'?'),
        });
    }
    files
}

#[tauri::command]
pub fn git_list_commits(
    workspace: State<'_, WorkspaceState>,
    repo_path: String,
    workspace_path: Option<String>,
    limit: Option<usize>,
    execution_mode: Option<crate::execution_mode::ExecutionMode>,
) -> GitResult<Vec<GitCommitInfo>> {
    let workspace = workspace.for_execution(execution_mode);
    git_list_commits_in_workspace(&workspace, repo_path, workspace_path, limit)
}

pub fn git_list_commits_in_workspace(workspace: &WorkspaceState, repo_path: String, workspace_path: Option<String>, limit: Option<usize>) -> GitResult<Vec<GitCommitInfo>> {
    let cap = limit.unwrap_or(200);
    if !(1..=2_000).contains(&cap) {
        return GitResult::err("limit 必须是 1 到 2000 的整数".into());
    }
    let repo = match resolve_repo(workspace, &repo_path, workspace_path.as_deref()) {
        Ok(path) => path,
        Err(error) => return GitResult::err(error),
    };
    if let Err(error) = validate_git_history_metadata(workspace, &repo, workspace_path.as_deref()) {
        return GitResult::err(error);
    }
    match list_commits(&repo, cap) {
        Ok(mut commits) => {
            let has_more = commits.len() > cap;
            commits.truncate(cap);
            let summary = GitCommitListSummary { limit: cap, returned_count: commits.len(), has_more,
                omitted_count_lower_bound: usize::from(has_more), truncated: has_more };
            let mut result = GitResult::ok(commits);
            result.commit_list_summary = Some(summary);
            result
        }
        Err(error) => GitResult::err(format!("读取提交历史失败: {error}")),
    }
}

#[tauri::command]
pub fn git_list_branches(
    workspace: State<'_, WorkspaceState>,
    repo_path: String,
    workspace_path: Option<String>,
    execution_mode: Option<crate::execution_mode::ExecutionMode>,
) -> GitResult<Vec<GitBranchInfo>> {
    let workspace = workspace.for_execution(execution_mode);
    git_list_branches_in_workspace(&workspace, repo_path, workspace_path)
}

pub fn git_list_branches_in_workspace(workspace: &WorkspaceState, repo_path: String, workspace_path: Option<String>) -> GitResult<Vec<GitBranchInfo>> {
    let repo = match resolve_repo(workspace, &repo_path, workspace_path.as_deref()) {
        Ok(path) => path,
        Err(error) => return GitResult::err(error),
    };
    if let Err(error) = validate_git_metadata(workspace, &repo, workspace_path.as_deref()) {
        return GitResult::err(error);
    }
    match list_branches(&repo) {
        Ok(branches) => GitResult::ok(branches),
        Err(error) => GitResult::err(format!("读取分支列表失败: {error}")),
    }
}

#[tauri::command]
pub fn git_switch_branch(
    workspace: State<'_, WorkspaceState>,
    repo_path: String,
    branch: String,
    remote: bool,
    workspace_path: Option<String>,
) -> GitResult<String> {
    let repo = match resolve_repo(&workspace, &repo_path, workspace_path.as_deref()) {
        Ok(path) => path,
        Err(error) => return GitResult::err(error),
    };
    match switch_branch(&repo, &branch, remote) {
        Ok(()) => GitResult::ok(format!("已切换到分支 {}", branch.trim())),
        Err(error) => GitResult::err(format!("切换分支失败: {error}")),
    }
}

#[tauri::command]
pub fn git_create_branch(
    workspace: State<'_, WorkspaceState>,
    repo_path: String,
    branch: String,
    workspace_path: Option<String>,
) -> GitResult<String> {
    let repo = match resolve_repo(&workspace, &repo_path, workspace_path.as_deref()) {
        Ok(path) => path,
        Err(error) => return GitResult::err(error),
    };
    match create_branch(&repo, &branch) {
        Ok(()) => GitResult::ok(format!("已新建并切换到分支 {}", branch.trim())),
        Err(error) => GitResult::err(format!("新建分支失败: {error}")),
    }
}

#[tauri::command]
pub fn git_delete_branch(
    workspace: State<'_, WorkspaceState>,
    repo_path: String,
    branch: String,
    workspace_path: Option<String>,
) -> GitResult<String> {
    let repo = match resolve_repo(&workspace, &repo_path, workspace_path.as_deref()) {
        Ok(path) => path,
        Err(error) => return GitResult::err(error),
    };
    match delete_branch(&repo, &branch) {
        Ok(()) => GitResult::ok(format!("已安全删除分支 {}", branch.trim())),
        Err(error) => GitResult::err(format!("删除分支失败: {error}")),
    }
}

fn unstaged_patch(repo: &std::path::Path, relative: &str) -> Result<String, String> {
    run_git(
        repo,
        &["diff", "--no-ext-diff", "--unified=3", "--", relative],
    )
}

fn split_patch_hunks(patch: &str) -> Vec<(GitDiffHunk, String)> {
    let lines = patch.lines().collect::<Vec<_>>();
    let Some(first_hunk) = lines.iter().position(|line| line.starts_with("@@")) else {
        return Vec::new();
    };
    let file_header = &lines[..first_hunk];
    let mut starts = lines
        .iter()
        .enumerate()
        .filter_map(|(index, line)| line.starts_with("@@").then_some(index))
        .collect::<Vec<_>>();
    starts.push(lines.len());
    starts
        .windows(2)
        .enumerate()
        .map(|(index, window)| {
            let body = &lines[window[0]..window[1]];
            let header = body.first().copied().unwrap_or("@@").to_string();
            let additions = body.iter().filter(|line| line.starts_with('+')).count();
            let deletions = body.iter().filter(|line| line.starts_with('-')).count();
            let preview = body
                .iter()
                .skip(1)
                .find(|line| line.starts_with('+') || line.starts_with('-'))
                .map_or_else(|| header.clone(), |line| line.chars().take(160).collect());
            let mut selected = file_header.join("\n");
            selected.push('\n');
            selected.push_str(&body.join("\n"));
            selected.push('\n');
            (
                GitDiffHunk {
                    index,
                    header,
                    preview,
                    fingerprint: format!("{:x}", Sha256::digest(selected.as_bytes())),
                    patch: selected.clone(),
                    additions,
                    deletions,
                },
                selected,
            )
        })
        .collect()
}

fn apply_hunk_patch(
    repo: &std::path::Path,
    patch: &str,
    cached: bool,
    reverse: bool,
) -> Result<(), String> {
    let mut command = background_command("git");
    command.arg("apply").arg("--whitespace=nowarn");
    if cached {
        command.arg("--cached");
    }
    if reverse {
        command.arg("--reverse");
    }
    let mut child = command
        .arg("-")
        .current_dir(repo)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| format!("无法启动 Git hunk 操作: {error}"))?;
    child
        .stdin
        .take()
        .ok_or_else(|| "无法写入 Git patch".to_string())?
        .write_all(patch.as_bytes())
        .map_err(|error| format!("无法写入 Git patch: {error}"))?;
    let output = child
        .wait_with_output()
        .map_err(|error| format!("Git hunk 操作失败: {error}"))?;
    if output.status.success() {
        Ok(())
    } else {
        Err(String::from_utf8_lossy(&output.stderr).trim().to_string())
    }
}

#[tauri::command]
pub fn git_diff_hunks(
    workspace: State<'_, WorkspaceState>,
    repo_path: String,
    file_path: String,
    workspace_path: Option<String>,
) -> GitResult<Vec<GitDiffHunk>> {
    let (repo, _file, relative) = match resolve_repo_file_for(
        &workspace,
        &repo_path,
        &file_path,
        workspace_path.as_deref(),
    ) {
        Ok(value) => value,
        Err(error) => return GitResult::err(error),
    };
    match unstaged_patch(&repo, &relative) {
        Ok(patch) => GitResult::ok(
            split_patch_hunks(&patch)
                .into_iter()
                .map(|item| item.0)
                .collect(),
        ),
        Err(error) => GitResult::err(format!("读取未暂存 Diff 失败: {error}")),
    }
}

fn apply_selected_hunk(
    repo: &std::path::Path,
    relative: &str,
    hunk_index: usize,
    expected_fingerprint: &str,
    accept: bool,
) -> Result<(), String> {
    let patch = unstaged_patch(repo, relative)?;
    let hunks = split_patch_hunks(&patch);
    let selected = hunks
        .get(hunk_index)
        .ok_or_else(|| "该变更块已经变化或不存在，请刷新后重试".to_string())?;
    if expected_fingerprint.is_empty() || expected_fingerprint != selected.0.fingerprint {
        return Err("该变更块已被外部修改，请刷新审查区后重试".to_string());
    }
    apply_hunk_patch(repo, &selected.1, accept, !accept)
}

#[tauri::command]
pub fn git_accept_hunk(
    workspace: State<'_, WorkspaceState>,
    repo_path: String,
    file_path: String,
    hunk_index: usize,
    hunk_fingerprint: String,
    workspace_path: Option<String>,
) -> GitResult<String> {
    let (repo, _file, relative) = match resolve_repo_file_for(
        &workspace,
        &repo_path,
        &file_path,
        workspace_path.as_deref(),
    ) {
        Ok(value) => value,
        Err(error) => return GitResult::err(error),
    };
    match apply_selected_hunk(&repo, &relative, hunk_index, &hunk_fingerprint, true) {
        Ok(()) => GitResult::ok(format!("已接受 {relative} 的变更块 {}", hunk_index + 1)),
        Err(error) => GitResult::err(format!("接受变更块失败: {error}")),
    }
}

#[tauri::command]
pub fn git_reject_hunk(
    workspace: State<'_, WorkspaceState>,
    repo_path: String,
    file_path: String,
    hunk_index: usize,
    hunk_fingerprint: String,
    workspace_path: Option<String>,
) -> GitResult<String> {
    let (repo, _file, relative) = match resolve_repo_file_for(
        &workspace,
        &repo_path,
        &file_path,
        workspace_path.as_deref(),
    ) {
        Ok(value) => value,
        Err(error) => return GitResult::err(error),
    };
    match apply_selected_hunk(&repo, &relative, hunk_index, &hunk_fingerprint, false) {
        Ok(()) => GitResult::ok(format!("已拒绝 {relative} 的变更块 {}", hunk_index + 1)),
        Err(error) => GitResult::err(format!("拒绝变更块失败: {error}")),
    }
}

fn resolve_repo_file_for(
    workspace: &WorkspaceState,
    repo_path: &str,
    file_path: &str,
    workspace_path: Option<&str>,
) -> Result<(PathBuf, PathBuf, String), String> {
    let repo = resolve_repo(workspace, repo_path, workspace_path)?;
    let file = workspace.resolve_for_write_for(workspace_path, file_path)?;
    let relative = file
        .strip_prefix(&repo)
        .map_err(|_| "文件不属于当前 Git 仓库".to_string())?
        .to_string_lossy()
        .to_string();
    if relative.is_empty() {
        return Err("不能对仓库根目录执行文件审查操作".to_string());
    }
    Ok((repo, file, relative))
}

fn run_git(repo: &std::path::Path, args: &[&str]) -> Result<String, String> {
    git_command_text(background_command("git"), repo, args)
}

fn run_scoped_git(repo: &std::path::Path, args: &[&str]) -> Result<String, String> {
    git_command_text(readonly_git_command(repo), repo, args)
}

fn git_command_text(mut command: std::process::Command, repo: &std::path::Path, args: &[&str]) -> Result<String, String> {
    // 查看/审查差异不能执行仓库配置指定的 diff 或 textconv 程序。
    if args.first() == Some(&"diff") {
        command.args(["diff", "--no-ext-diff", "--no-textconv"]).args(&args[1..]);
    } else {
        command.args(args);
    }
    let output = command
        .current_dir(repo)
        .output()
        .map_err(|error| format!("无法执行 Git: {error}"))?;
    if output.status.success() {
        Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
    } else {
        Err(String::from_utf8_lossy(&output.stderr).trim().to_string())
    }
}

pub(crate) fn readonly_git_command(repo: &std::path::Path) -> std::process::Command {
    let mut command = background_command("git");
    for (key, _) in std::env::vars_os() {
        if key.to_string_lossy().to_ascii_uppercase().starts_with("GIT_") {
            command.env_remove(key);
        }
    }
    command.args(["-c", "core.fsmonitor=false"]).env("GIT_OPTIONAL_LOCKS", "0").current_dir(repo);
    command
}

fn validate_git_metadata(workspace: &WorkspaceState, repo: &std::path::Path, root: Option<&str>) -> Result<(), String> {
    // 工作树在范围内仍不足以授权外部元数据；七个共享查询/暂存/提交入口复用此检查。
    for flag in ["--absolute-git-dir", "--git-common-dir"] {
        let output = readonly_git_command(repo).args(["rev-parse", flag]).output()
            .map_err(|error| format!("无法检查 Git 元数据：{error}"))?;
        if !output.status.success() {
            return Err(String::from_utf8_lossy(&output.stderr).into_owned());
        }
        let text = String::from_utf8(output.stdout).map_err(|_| "Git 元数据路径不是有效 UTF-8".to_string())?;
        let line = text.strip_suffix('\n').unwrap_or(&text);
        let metadata_path = std::path::Path::new(line.strip_suffix('\r').unwrap_or(line));
        let metadata_path = if metadata_path.is_absolute() { metadata_path.to_path_buf() } else { repo.join(metadata_path) };
        let metadata = workspace.resolve_existing_for(root, &metadata_path.to_string_lossy())?;
        // Git 读取 split index 会刷新共享索引 mtime；连遗留/悬空链接也先拒绝，不能跟随目标。
        for entry in std::fs::read_dir(&metadata).map_err(|error| format!("无法检查 Git 共享索引：{error}"))? {
            let entry = entry.map_err(|error| format!("无法检查 Git 共享索引：{error}"))?;
            if entry.file_name().to_string_lossy().to_ascii_lowercase().starts_with("sharedindex.") {
                return Err("Git 查询或暂存提交暂不支持 split index 或遗留 sharedindex 元数据".into());
            }
        }
        let index = metadata.join("index");
        if std::fs::symlink_metadata(&index).is_ok() {
            workspace.resolve_existing_for(root, &index.to_string_lossy())?;
        }
    }
    let output = readonly_git_command(repo).args(["rev-parse", "--show-toplevel"]).output()
        .map_err(|error| format!("无法检查 Git 实际工作树：{error}"))?;
    if !output.status.success() { return Err(String::from_utf8_lossy(&output.stderr).into_owned()); }
    let text = String::from_utf8(output.stdout).map_err(|_| "Git 实际工作树路径不是有效 UTF-8".to_string())?;
    let line = text.strip_suffix('\n').unwrap_or(&text);
    let worktree = workspace.resolve_existing_for(root, line.strip_suffix('\r').unwrap_or(line))?;
    if worktree != repo {
        return Err("Git 实际工作树与选定仓库目录不一致，拒绝重定向扫描".into());
    }
    Ok(())
}

/// 列出索引文件与未忽略的未跟踪文件（仓库相对路径），供模型浏览与 headless 检查点使用。
/// 保留 data 数组兼容形状，file_list_summary 明确披露上限与内部目录排除数量。
#[tauri::command]
pub fn git_list_files(
    workspace: State<'_, WorkspaceState>,
    repo_path: String,
    workspace_path: Option<String>,
    limit: Option<usize>,
    execution_mode: Option<crate::execution_mode::ExecutionMode>,
) -> GitResult<Vec<String>> {
    let workspace = workspace.for_execution(execution_mode);
    git_list_files_in_workspace(&workspace, repo_path, workspace_path, limit)
}

pub fn git_list_files_in_workspace(workspace: &WorkspaceState, repo_path: String, workspace_path: Option<String>, limit: Option<usize>) -> GitResult<Vec<String>> {
    let path = match resolve_repo(&workspace, &repo_path, workspace_path.as_deref()) {
        Ok(path) => path,
        Err(error) => return GitResult::err(error),
    };
    let cap = limit.unwrap_or(2_000);
    if !(1..=20_000).contains(&cap) {
        return GitResult::err("limit 必须是 1 到 20000 的整数".into());
    }
    if let Err(error) = validate_git_metadata(workspace, &path, workspace_path.as_deref()) {
        return GitResult::err(error);
    }
    let output = match readonly_git_command(&path).args(["ls-files", "-z", "--cached", "--others", "--exclude-standard"]).output() {
        Ok(output) if output.status.success() => output,
        Ok(output) => return GitResult::err(String::from_utf8_lossy(&output.stderr).into_owned()),
        Err(error) => return GitResult::err(format!("无法列出 Git 文件：{error}")),
    };
    let mut files = Vec::new();
    let mut total_count = 0;
    let mut excluded_count = 0;
    let mut seen = std::collections::HashSet::new();
    for raw in output.stdout.split(|byte| *byte == 0).filter(|raw| !raw.is_empty()) {
        let file = match std::str::from_utf8(raw) {
            Ok(file) => file,
            Err(_) => return GitResult::err("Git 文件名不是有效 UTF-8，无法返回完整清单".into()),
        };
        if !seen.insert(file) { continue; }
        if file == ".codeghost" || file.starts_with(".codeghost/") {
            excluded_count += 1;
            continue;
        }
        total_count += 1;
        if files.len() < cap { files.push(file.to_owned()); }
    }
    let returned_count = files.len();
    let omitted_count = total_count - returned_count;
    let mut result = GitResult::ok(files);
    result.file_list_summary = Some(GitFileListSummary {
        limit: cap, total_count, returned_count, omitted_count, excluded_count, truncated: omitted_count > 0,
    });
    result
}

// History must not follow an object alternate or metadata link outside the authorization root.
fn validate_git_history_metadata(workspace: &WorkspaceState, repo: &std::path::Path, root: Option<&str>) -> Result<(), String> {
    validate_git_metadata(workspace, repo, root)?;
    let mut pending = Vec::new();
    for name in ["HEAD", "objects", "refs", "packed-refs", "shallow", "info/grafts"] {
        let output = readonly_git_command(repo).args(["rev-parse", "--git-path", name]).output()
            .map_err(|error| format!("无法检查 Git 历史路径：{error}"))?;
        if !output.status.success() { return Err(String::from_utf8_lossy(&output.stderr).into_owned()); }
        let text = String::from_utf8(output.stdout).map_err(|_| "Git 历史路径不是有效 UTF-8".to_string())?;
        let path = std::path::Path::new(text.trim_end_matches(['\r', '\n']));
        let path = if path.is_absolute() { path.to_path_buf() } else { repo.join(path) };
        match std::fs::symlink_metadata(&path) {
            Ok(_) => pending.push(path),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(format!("无法检查 Git 历史元数据：{error}")),
        }
    }
    let mut entries = 0;
    while let Some(path) = pending.pop() {
        entries += 1;
        if entries > 100_000 { return Err("Git 历史元数据超过 100000 项检查上限，未返回部分历史".into()); }
        let authorized = workspace.resolve_existing_for(root, &path.to_string_lossy())?;
        if path.file_name().is_some_and(|name| name == "alternates") {
            // Fail closed instead of recursively granting another object database.
            if std::fs::metadata(&authorized).map_err(|e| e.to_string())?.len() > 0 {
                return Err("提交历史查询不支持 Git alternates 对象库".into());
            }
        }
        if authorized.is_dir() {
            // Linked directories are rejected even when their target is internal, avoiding cycles.
            if std::fs::symlink_metadata(&path).map_err(|e| e.to_string())?.file_type().is_symlink() {
                return Err("提交历史查询不支持链接元数据目录".into());
            }
            for entry in std::fs::read_dir(&path).map_err(|e| e.to_string())? {
                pending.push(entry.map_err(|e| e.to_string())?.path());
                if pending.len() + entries > 100_000 {
                    return Err("Git 历史元数据超过 100000 项检查上限，未返回部分历史".into());
                }
            }
        }
    }
    Ok(())
}

// Drain both pipes with byte caps; kill/reap the process on overflow or deadline.
fn bounded_history_output(command: &mut std::process::Command) -> Result<std::process::Output, String> {
    use std::io::Read;
    use std::time::{Duration, Instant};
    let mut child = command.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn()
        .map_err(|error| format!("无法执行 Git 历史查询：{error}"))?;
    let (sender, receiver) = std::sync::mpsc::channel();
    let pipes: Vec<(bool, Box<dyn Read + Send>, usize)> = vec![
        (true, Box::new(child.stdout.take().unwrap()), 4 * 1024 * 1024),
        (false, Box::new(child.stderr.take().unwrap()), 64 * 1024),
    ];
    let readers: Vec<_> = pipes.into_iter().map(|(stdout, reader, cap)| {
        let sender = sender.clone();
        std::thread::spawn(move || {
            let mut bytes = Vec::new();
            let result = reader.take((cap + 1) as u64).read_to_end(&mut bytes)
                .map_err(|error| error.to_string()).and_then(|_| {
                    if bytes.len() > cap { Err("Git 历史输出超过字节上限，未返回部分历史".into()) } else { Ok(bytes) }
                });
            let _ = sender.send((stdout, result));
        })
    }).collect();
    drop(sender);
    let deadline = Instant::now() + Duration::from_secs(10);
    let mut stdout = None;
    let mut stderr = None;
    let result = loop {
        match receiver.recv_timeout(Duration::from_millis(10)) {
            Ok((is_stdout, Ok(bytes))) => { if is_stdout { stdout = Some(bytes); } else { stderr = Some(bytes); } }
            Ok((_, Err(error))) => break Err(error),
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {}
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) if stdout.is_none() || stderr.is_none() => {
                break Err("Git 历史输出读取失败".into());
            }
            Err(_) => std::thread::sleep(Duration::from_millis(1)),
        }
        match child.try_wait() {
            Ok(Some(status)) if stdout.is_some() && stderr.is_some() => {
                break Ok(std::process::Output { status, stdout: stdout.take().unwrap(), stderr: stderr.take().unwrap() });
            }
            Ok(_) => {}
            Err(error) => break Err(error.to_string()),
        }
        if Instant::now() >= deadline { break Err("Git 历史查询超过 10 秒，已终止".into()); }
    };
    if result.is_err() { let _ = child.kill(); }
    let _ = child.wait();
    for reader in readers { let _ = reader.join(); }
    result
}

fn parse_commit_records(bytes: &[u8]) -> Result<Vec<GitCommitInfo>, String> {
    if bytes.is_empty() { return Ok(Vec::new()); }
    if bytes.last() != Some(&0) { return Err("Git 提交历史缺少记录终止符".into()); }
    let text = std::str::from_utf8(&bytes[..bytes.len() - 1]).map_err(|_| "Git 提交历史不是有效 UTF-8".to_string())?;
    let fields: Vec<_> = text.split('\0').collect();
    if fields.len() % 6 != 0 { return Err("Git 提交历史记录格式不完整".into()); }
    fields.chunks_exact(6).map(|fields| {
        if !matches!(fields[0].len(), 40 | 64) || !fields[0].bytes().all(|byte| byte.is_ascii_hexdigit()) {
            return Err("Git 提交散列格式无效".into());
        }
        Ok(GitCommitInfo { hash: fields[0].into(), short_hash: fields[1].into(), author: fields[2].into(),
            date: fields[3].into(), refs: fields[4].into(), subject: fields[5].into() })
    }).collect()
}

fn list_commits(repo: &std::path::Path, limit: usize) -> Result<Vec<GitCommitInfo>, String> {
    let mut probe = readonly_git_command(repo);
    probe.args(["--no-replace-objects", "rev-parse", "--verify", "--quiet", "HEAD^{commit}"]);
    probe.env("GIT_NO_LAZY_FETCH", "1");
    let head = bounded_history_output(&mut probe)?;
    if !head.status.success() && head.status.code() != Some(1) {
        return Err(String::from_utf8_lossy(&head.stderr).into_owned());
    }
    if !head.status.success() {
        // Only a symbolic HEAD pointing to a genuinely absent branch is an unborn repository.
        let symbolic = readonly_git_command(repo).args(["symbolic-ref", "--quiet", "HEAD"]).output()
            .map_err(|error| error.to_string())?;
        if !symbolic.status.success() { return Err("Git HEAD 无效，无法读取提交历史".into()); }
        let reference = String::from_utf8(symbolic.stdout).map_err(|_| "Git HEAD 不是有效 UTF-8".to_string())?;
        let reference = reference.trim_end_matches(['\r', '\n']);
        let present = readonly_git_command(repo).args(["show-ref", "--verify", "--quiet", reference]).output()
            .map_err(|error| error.to_string())?;
        if present.status.code() != Some(1) { return Err("Git HEAD 指向存在但不可读取的提交".into()); }
        // show-ref --quiet also returns 1 for a malformed loose ref. Do not call it unborn.
        let reference_path = readonly_git_command(repo).args(["rev-parse", "--git-path", reference]).output()
            .map_err(|error| error.to_string())?;
        if !reference_path.status.success() { return Err("无法检查 Git HEAD 目标引用".into()); }
        let text = String::from_utf8(reference_path.stdout).map_err(|_| "Git 引用路径不是有效 UTF-8".to_string())?;
        let path = std::path::Path::new(text.trim_end_matches(['\r', '\n']));
        let path = if path.is_absolute() { path.to_path_buf() } else { repo.join(path) };
        match std::fs::symlink_metadata(path) {
            Ok(_) => return Err("Git HEAD 目标引用存在但已损坏".into()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.to_string()),
        }
    }
    let mut command = readonly_git_command(repo);
    command.args(["--no-pager", "--no-replace-objects", "log", "--all", "--date-order", "--no-show-signature",
        "--no-color", "--decorate=short", "--encoding=UTF-8", "-z",
        "--format=%H%x00%h%x00%an%x00%aI%x00%D%x00%s"])
        .arg(format!("--max-count={}", limit + 1)).env("GIT_NO_LAZY_FETCH", "1");
    if head.status.success() { command.arg("HEAD"); }
    command.arg("--");
    let output = bounded_history_output(&mut command)?;
    if !output.status.success() { return Err(String::from_utf8_lossy(&output.stderr).into_owned()); }
    parse_commit_records(&output.stdout)
}

fn list_branches(repo: &std::path::Path) -> Result<Vec<GitBranchInfo>, String> {
    let output = readonly_git_command(repo).args([
        "for-each-ref",
        "--format=%(refname)\t%(HEAD)\t%(upstream:short)\t%(symref)\tEND",
        "refs/heads/",
        "refs/remotes/",
    ]).output().map_err(|error| format!("无法读取 Git 分支：{error}"))?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).into_owned());
    }
    let output = String::from_utf8(output.stdout).map_err(|_| "Git 分支名称不是有效 UTF-8".to_string())?;
    // remote 名称本身可含斜杠；按已配置名称的最长前缀识别本地分支名。
    let remotes = readonly_git_command(repo).arg("remote").output()
        .map_err(|error| format!("无法读取 Git 远程名称：{error}"))?;
    if !remotes.status.success() { return Err(String::from_utf8_lossy(&remotes.stderr).into_owned()); }
    let remotes = String::from_utf8(remotes.stdout).map_err(|_| "Git 远程名称不是有效 UTF-8".to_string())?;
    let mut remote_names: Vec<&str> = remotes.lines().filter(|name| !name.is_empty()).collect();
    remote_names.sort_by_key(|name| std::cmp::Reverse(name.len()));
    let mut branches = output
        .lines()
        .filter_map(|line| {
            let fields = line.split('\t').collect::<Vec<_>>();
            if fields.len() != 5 || fields[4] != "END" || !fields[3].trim().is_empty() {
                return None;
            }
            let reference = fields[0].trim();
            let (name, remote, local_name) = if let Some(name) = reference.strip_prefix("refs/heads/") {
                (name, false, name)
            } else if let Some(name) = reference.strip_prefix("refs/remotes/") {
                let local_name = remote_names.iter().find_map(|remote| name.strip_prefix(*remote)?.strip_prefix('/'))
                    .or_else(|| name.split_once('/').map(|(_, local)| local))?;
                (name, true, local_name)
            } else {
                return None;
            };
            (!name.is_empty()).then(|| GitBranchInfo {
                name: name.to_string(),
                current: fields[1].trim() == "*",
                remote,
                upstream: fields[2].trim().to_string(),
                local_name: local_name.to_string(),
            })
        })
        .collect::<Vec<_>>();
    branches.sort_by(|left, right| {
        left.remote
            .cmp(&right.remote)
            .then_with(|| right.current.cmp(&left.current))
            .then_with(|| left.name.cmp(&right.name))
    });
    Ok(branches)
}

fn validate_branch_name(repo: &std::path::Path, branch: &str) -> Result<String, String> {
    let branch = branch.trim();
    if branch.is_empty() || branch.len() > 255 {
        return Err("分支名称无效".to_string());
    }
    run_git(repo, &["check-ref-format", "--branch", branch])
        .map_err(|_| "分支名称不符合 Git 规则".to_string())?;
    Ok(branch.to_string())
}

fn switch_branch(repo: &std::path::Path, branch: &str, remote: bool) -> Result<(), String> {
    let branch = validate_branch_name(repo, branch)?;
    let branches = list_branches(repo)?;
    let target = branches
        .iter()
        .find(|item| item.name == branch && item.remote == remote)
        .ok_or_else(|| "目标分支不存在于当前仓库".to_string())?;
    if target.current {
        return Ok(());
    }
    if !remote {
        return run_git(repo, &["switch", &branch]).map(|_| ());
    }
    if target.local_name.is_empty() {
        return Err("目标分支不存在于当前仓库".to_string());
    }
    if branches
        .iter()
        .any(|item| !item.remote && item.name == target.local_name)
    {
        return run_git(repo, &["switch", &target.local_name]).map(|_| ());
    }
    run_git(
        repo,
        &["switch", "--track", "-c", &target.local_name, &branch],
    )
    .map(|_| ())
}

fn create_branch(repo: &std::path::Path, branch: &str) -> Result<(), String> {
    let branch = validate_branch_name(repo, branch)?;
    if list_branches(repo)?
        .iter()
        .any(|item| !item.remote && item.name == branch)
    {
        return Err("同名本地分支已存在".to_string());
    }
    run_git(repo, &["switch", "-c", &branch]).map(|_| ())
}

fn delete_branch(repo: &std::path::Path, branch: &str) -> Result<(), String> {
    let branch = validate_branch_name(repo, branch)?;
    let branches = list_branches(repo)?;
    let target = branches
        .iter()
        .find(|item| !item.remote && item.name == branch)
        .ok_or_else(|| "目标本地分支不存在".to_string())?;
    if target.current {
        return Err("不能删除当前分支，请先切换到其他分支".to_string());
    }
    run_git(repo, &["branch", "-d", "--", &branch]).map(|_| ())
}

fn git_compatible_path(path: &std::path::Path) -> String {
    let value = path.to_string_lossy();
    if let Some(rest) = value.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{rest}")
    } else if let Some(rest) = value.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        value.to_string()
    }
}

fn comparable_path(path: &std::path::Path) -> String {
    let resolved = path.canonicalize().unwrap_or_else(|_| path.to_path_buf());
    let text = git_compatible_path(&resolved).replace('/', "\\");
    if cfg!(windows) { text.to_lowercase() } else { text }
}

fn list_worktrees(repo: &std::path::Path) -> Result<Vec<GitWorktreeInfo>, String> {
    let output = run_git(repo, &["worktree", "list", "--porcelain"])?;
    let current = comparable_path(repo);
    let mut items = Vec::new();
    for (index, record) in output.split("\n\n").filter(|value| !value.trim().is_empty()).enumerate() {
        let mut path = String::new();
        let mut head = String::new();
        let mut branch = String::new();
        let mut locked = false;
        let mut prunable = false;
        for line in record.lines() {
            if let Some(value) = line.strip_prefix("worktree ") {
                path = value.trim().to_string();
            } else if let Some(value) = line.strip_prefix("HEAD ") {
                head = value.trim().to_string();
            } else if let Some(value) = line.strip_prefix("branch ") {
                branch = value.trim().strip_prefix("refs/heads/").unwrap_or(value.trim()).to_string();
            } else if line == "locked" || line.starts_with("locked ") {
                locked = true;
            } else if line == "prunable" || line.starts_with("prunable ") {
                prunable = true;
            }
        }
        if path.is_empty() {
            continue;
        }
        let target = PathBuf::from(&path);
        let exists = target.is_dir();
        let clean = exists && run_git(&target, &["status", "--porcelain"]).map(|value| value.is_empty()).unwrap_or(false);
        items.push(GitWorktreeInfo {
            is_main: index == 0,
            is_current: comparable_path(&target) == current,
            path: git_compatible_path(&target),
            branch,
            head,
            locked,
            prunable,
            exists,
            clean,
        });
    }
    Ok(items)
}

fn remove_worktree(
    repo: &std::path::Path,
    target_path: &str,
    delete_branch: bool,
) -> Result<GitWorktreeRemoval, String> {
    let requested = PathBuf::from(target_path);
    let requested_key = comparable_path(&requested);
    let worktrees = list_worktrees(repo)?;
    let item = worktrees
        .into_iter()
        .find(|candidate| comparable_path(std::path::Path::new(&candidate.path)) == requested_key)
        .ok_or_else(|| "目标目录不是当前仓库登记的 Worktree".to_string())?;
    if item.is_main {
        return Err("不能移除仓库主工作树".to_string());
    }
    if item.is_current {
        return Err("不能移除当前正在使用的 Worktree".to_string());
    }
    if item.locked {
        return Err("该 Worktree 已被 Git 锁定，请先解除锁定".to_string());
    }
    if !item.exists || item.prunable {
        return Err("Worktree 目录已丢失或等待清理，请先使用 Git 修复登记状态".to_string());
    }
    if !item.clean {
        return Err("Worktree 存在未提交改动，为防止数据丢失已拒绝移除".to_string());
    }
    let target = git_compatible_path(std::path::Path::new(&item.path));
    run_git(repo, &["worktree", "remove", "--", &target])
        .map_err(|error| format!("移除 Worktree 失败：{error}"))?;

    let mut branch_deleted = false;
    let message = if delete_branch && !item.branch.is_empty() {
        match run_git(repo, &["branch", "-d", "--", &item.branch]) {
            Ok(_) => {
                branch_deleted = true;
                format!("已移除 Worktree，并安全删除已合并分支 {}", item.branch)
            }
            Err(_) => format!("已移除 Worktree；分支 {} 尚未合并或仍被使用，因此已保留", item.branch),
        }
    } else {
        "已移除 Worktree，分支保持不变".to_string()
    };
    Ok(GitWorktreeRemoval { path: target, branch: item.branch, branch_deleted, message })
}

fn create_worktree(
    repo: &std::path::Path,
    destination: &str,
    branch: &str,
) -> Result<GitWorktree, String> {
    let branch = branch.trim();
    if branch.is_empty() || branch.len() > 180 {
        return Err("分支名称不能为空且不能超过 180 个字符".to_string());
    }
    run_git(repo, &["check-ref-format", "--branch", branch])
        .map_err(|_| "分支名称不符合 Git 规则".to_string())?;
    if !run_git(repo, &["status", "--porcelain"])?.is_empty() {
        return Err("创建隔离 Worktree 前请先提交或处理当前工作区改动".to_string());
    }
    let target = PathBuf::from(destination);
    if !target.is_absolute() || !target.is_dir() {
        return Err("请选择一个已经存在的空目录".to_string());
    }
    let target = target
        .canonicalize()
        .map_err(|error| format!("无法访问目标目录：{error}"))?;
    let repo = repo
        .canonicalize()
        .map_err(|error| format!("无法访问仓库：{error}"))?;
    if target == repo || target.starts_with(&repo) {
        return Err("Worktree 目录必须位于当前仓库之外".to_string());
    }
    if target
        .read_dir()
        .map_err(|error| format!("无法读取目标目录：{error}"))?
        .next()
        .is_some()
    {
        return Err("Worktree 目标目录必须为空".to_string());
    }
    let target_text = git_compatible_path(&target);
    run_git(
        &repo,
        &["worktree", "add", "-b", branch, &target_text, "HEAD"],
    )
    .map_err(|error| format!("创建 Worktree 失败：{error}"))?;
    Ok(GitWorktree {
        path: target_text,
        branch: branch.to_string(),
    })
}

#[tauri::command]
pub fn git_create_worktree(
    workspace: State<'_, WorkspaceState>,
    repo_path: String,
    destination: String,
    branch: String,
) -> GitResult<GitWorktree> {
    let repo = match resolve_repo(&workspace, &repo_path, None) {
        Ok(path) => path,
        Err(error) => return GitResult::err(error),
    };
    match create_worktree(&repo, &destination, &branch) {
        Ok(worktree) => GitResult::ok(worktree),
        Err(error) => GitResult::err(error),
    }
}

/// IDE 复用桌面 Worktree 实现；目标目录仍由用户显式选择，创建/移除不绕过干净状态检查。
pub(crate) fn ide_worktree(workspace: &WorkspaceState, root: &str, request: &serde_json::Value) -> Result<serde_json::Value, String> {
    let repo = resolve_repo(workspace, root, None)?;
    let text = |key: &str| request.get(key).and_then(serde_json::Value::as_str).ok_or_else(|| format!("缺少 Worktree {key}"));
    match text("action")? {
        "worktrees" => Ok(serde_json::json!({"items":list_worktrees(&repo)?})),
        "worktreeCreate" => Ok(serde_json::json!({"created":create_worktree(&repo, text("destination")?, text("branch")?)?})),
        "worktreeRemove" => Ok(serde_json::json!({"removed":remove_worktree(&repo, text("path")?, false)?})),
        _ => Err("Worktree 操作无效".into()),
    }
}

#[tauri::command]
pub fn git_list_worktrees(
    workspace: State<'_, WorkspaceState>,
    repo_path: String,
) -> GitResult<Vec<GitWorktreeInfo>> {
    let repo = match resolve_repo(&workspace, &repo_path, None) {
        Ok(path) => path,
        Err(error) => return GitResult::err(error),
    };
    match list_worktrees(&repo) {
        Ok(items) => GitResult::ok(items),
        Err(error) => GitResult::err(format!("读取 Worktree 失败：{error}")),
    }
}

#[tauri::command]
pub fn git_remove_worktree(
    workspace: State<'_, WorkspaceState>,
    repo_path: String,
    target_path: String,
    delete_branch: bool,
) -> GitResult<GitWorktreeRemoval> {
    let repo = match resolve_repo(&workspace, &repo_path, None) {
        Ok(path) => path,
        Err(error) => return GitResult::err(error),
    };
    match remove_worktree(&repo, &target_path, delete_branch) {
        Ok(result) => GitResult::ok(result),
        Err(error) => GitResult::err(error),
    }
}

fn discard_resolved_file(
    repo: &std::path::Path,
    file: &std::path::Path,
    relative: &str,
) -> Result<(), String> {
    let status = run_git(repo, &["status", "--porcelain", "--", relative])?;
    if status.is_empty() {
        return Err("文件没有可拒绝的 Git 变更".to_string());
    }
    let code = status.get(..2).unwrap_or("  ");
    let is_new = code == "??" || code.starts_with('A');
    if is_new {
        if code.starts_with('A') {
            run_git(
                repo,
                &["rm", "--cached", "--ignore-unmatch", "--", relative],
            )
            .map_err(|error| format!("无法移出暂存区: {error}"))?;
        }
        if file.is_file() || file.is_symlink() {
            std::fs::remove_file(file).map_err(|error| format!("无法删除未跟踪文件: {error}"))?;
        } else if file.exists() {
            return Err("拒绝目录变更需要逐个处理其中的文件".to_string());
        }
    } else {
        run_git(
            repo,
            &[
                "restore",
                "--source=HEAD",
                "--staged",
                "--worktree",
                "--",
                relative,
            ],
        )
        .map_err(|error| format!("恢复文件失败: {error}"))?;
    }
    Ok(())
}

fn discard_unstaged_resolved_file(
    repo: &std::path::Path,
    file: &std::path::Path,
    relative: &str,
) -> Result<(), String> {
    let status = run_git(repo, &["status", "--porcelain", "--", relative])?;
    if status.is_empty() {
        return Err("文件没有可拒绝的未接受变更".to_string());
    }
    let code = status.get(..2).unwrap_or("  ");
    if code == "??" {
        return discard_resolved_file(repo, file, relative);
    }
    run_git(repo, &["restore", "--worktree", "--", relative])
        .map(|_| ())
        .map_err(|error| format!("恢复未接受变更失败: {error}"))
}

/// 接受单个文件：加入暂存区，作为后续提交的明确候选。
pub fn git_stage_file_in_workspace(
    workspace: &WorkspaceState,
    repo_path: String,
    file_path: String,
    workspace_path: Option<String>,
) -> GitResult<String> {
    let (repo, _file, relative) = match resolve_repo_file_for(
        workspace,
        &repo_path,
        &file_path,
        workspace_path.as_deref(),
    ) {
        Ok(value) => value,
        Err(error) => return GitResult::err(error),
    };
    if let Err(error) = validate_git_metadata(workspace, &repo, workspace_path.as_deref()) {
        return GitResult::err(error);
    }
    match run_scoped_git(&repo, &["add", "--", &relative]) {
        Ok(_) => GitResult::ok(format!("已接受 {relative}")),
        Err(error) => GitResult::err(format!("接受文件失败: {error}")),
    }
}

#[tauri::command]
pub fn git_stage_file(
    workspace: State<'_, WorkspaceState>,
    repo_path: String,
    file_path: String,
    workspace_path: Option<String>,
    execution_mode: Option<crate::execution_mode::ExecutionMode>,
) -> GitResult<String> {
    let workspace = workspace.for_execution(execution_mode);
    git_stage_file_in_workspace(&workspace, repo_path, file_path, workspace_path)
}

/// 拒绝单个文件：恢复 HEAD 版本；未跟踪/新文件会被删除。
#[tauri::command]
pub fn git_discard_file(
    workspace: State<'_, WorkspaceState>,
    repo_path: String,
    file_path: String,
    workspace_path: Option<String>,
    execution_mode: Option<crate::execution_mode::ExecutionMode>,
) -> GitResult<String> {
    let workspace = workspace.for_execution(execution_mode);
    let (repo, file, relative) = match resolve_repo_file_for(
        &workspace,
        &repo_path,
        &file_path,
        workspace_path.as_deref(),
    ) {
        Ok(value) => value,
        Err(error) => return GitResult::err(error),
    };
    if let Err(error) = discard_resolved_file(&repo, &file, &relative) {
        return GitResult::err(error);
    }
    GitResult::ok(format!("已拒绝 {relative}"))
}

#[tauri::command]
pub fn git_discard_unstaged_file(
    workspace: State<'_, WorkspaceState>,
    repo_path: String,
    file_path: String,
    workspace_path: Option<String>,
) -> GitResult<String> {
    let (repo, file, relative) = match resolve_repo_file_for(
        &workspace,
        &repo_path,
        &file_path,
        workspace_path.as_deref(),
    ) {
        Ok(value) => value,
        Err(error) => return GitResult::err(error),
    };
    if let Err(error) = discard_unstaged_resolved_file(&repo, &file, &relative) {
        return GitResult::err(error);
    }
    GitResult::ok(format!("已拒绝未接受变更 {relative}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tempfile::tempdir;

    fn push_fixture() -> (tempfile::TempDir, PathBuf, PathBuf) {
        let fixture = tempdir().unwrap();
        let repo = fixture.path().join("repo");
        let remote = fixture.path().join("remote.git");
        fs::create_dir(&repo).unwrap();
        fs::create_dir(&remote).unwrap();
        run_git(&repo, &["init", "-b", "main"]).unwrap();
        run_git(&remote, &["init", "--bare", "-b", "main"]).unwrap();
        for (key, value) in [("user.name", "CodeGhost fixture"), ("user.email", "fixture@example.invalid"),
            ("commit.gpgsign", "false"), ("core.hooksPath", ".git/hooks"),
            ("branch.main.remote", "origin"), ("branch.main.merge", "refs/heads/main")] {
            run_git(&repo, &["config", key, value]).unwrap();
        }
        fs::write(repo.join("tracked.txt"), "fixture\n").unwrap();
        run_git(&repo, &["add", "tracked.txt"]).unwrap();
        run_git(&repo, &["commit", "-m", "fixture"]).unwrap();
        run_git(&repo, &["remote", "add", "origin", remote.to_str().unwrap()]).unwrap();
        (fixture, repo, remote)
    }

    #[test]
    fn git_push_preserves_success_stderr_and_real_remote_ref() {
        let (fixture, repo, remote) = push_fixture();
        let workspace = WorkspaceState::new(fixture.path().to_path_buf());
        let result = git_push_in_workspace(&workspace, repo.to_string_lossy().into_owned(), None);
        assert!(result.success, "{:?}", result.error);
        assert!(result.data.unwrap().contains("main"));
        assert_eq!(run_git(&repo, &["rev-parse", "HEAD"]).unwrap(), run_git(&remote, &["rev-parse", "refs/heads/main"]).unwrap());
        let repeated = git_push_in_workspace(&workspace, repo.to_string_lossy().into_owned(), None);
        assert!(repeated.success, "{:?}", repeated.error);
        assert!(repeated.data.unwrap().contains("Everything up-to-date"));
    }

    #[test]
    fn git_push_preserves_missing_upstream_and_remote_rejection() {
        let (fixture, repo, remote) = push_fixture();
        let workspace = WorkspaceState::new(fixture.path().to_path_buf());
        run_git(&repo, &["config", "--unset", "branch.main.remote"]).unwrap();
        let missing = git_push_in_workspace(&workspace, repo.to_string_lossy().into_owned(), None);
        assert!(!missing.success);
        assert!(missing.error.unwrap().contains("upstream"));
        run_git(&repo, &["config", "branch.main.remote", "origin"]).unwrap();
        fs::write(remote.join("hooks/pre-receive"), "#!/bin/sh\necho fixture-remote-rejection >&2\nexit 1\n").unwrap();
        let rejected = git_push_in_workspace(&workspace, repo.to_string_lossy().into_owned(), None);
        assert!(!rejected.success);
        assert!(rejected.error.unwrap().contains("fixture-remote-rejection"));
        assert!(run_git(&remote, &["rev-parse", "--verify", "refs/heads/main"]).is_err());
    }

    #[test]
    fn git_push_rejects_external_metadata_before_running_push() {
        let fixture = tempdir().unwrap();
        let outside = tempdir().unwrap();
        run_git(outside.path(), &["init"]).unwrap();
        fs::write(fixture.path().join(".git"), format!("gitdir: {}\n", outside.path().join(".git").display())).unwrap();
        let workspace = WorkspaceState::new(fixture.path().to_path_buf());
        let result = git_push_in_workspace(&workspace, ".".into(), None);
        assert!(!result.success);
        assert!(result.error.unwrap().contains("工作区"));
    }

    #[cfg(windows)]
    #[test]
    fn sandbox_git_add_commit_and_local_push_keep_restricted_boundary() {
        let (fixture, repo, remote) = push_fixture();
        let outside = tempdir().unwrap();
        let locate = background_command("where.exe").arg("git.exe").output().unwrap();
        assert!(locate.status.success());
        let git = String::from_utf8(locate.stdout).unwrap().lines().next().unwrap().to_owned();
        let environment = vec![("GIT_CONFIG_NOSYSTEM".into(), "1".into()), ("GIT_CONFIG_GLOBAL".into(), "NUL".into()), ("GIT_TERMINAL_PROMPT".into(), "0".into())];
        let run = |arguments: &[&str]| {
            let arguments: Vec<String> = arguments.iter().map(|value| value.to_string()).collect();
            crate::command_sandbox::spawn_sandboxed(&crate::command_sandbox::SandboxedCommand {
                program: &git, args: &arguments, cwd: &repo, workspace: Some(fixture.path()), resources: None,
                timeout_ms: 15000, max_output_chars: 8192, cancelled: None, env: &environment,
            }).expect("沙箱Git不允许降级运行")
        };
        fs::write(repo.join("tracked.txt"), "sandbox change\n").unwrap();
        for arguments in [vec!["status", "--short"], vec!["add", "--", "tracked.txt"],
            vec!["commit", "-m", "sandbox commit"], vec!["push"]] {
            let output = run(&arguments);
            assert_eq!(output.exit_code, Some(0), "{:?}: {output:?}", arguments);
            assert!(output.execution_errors.is_empty());
        }
        assert_eq!(run_git(&repo, &["rev-parse", "HEAD"]).unwrap(), run_git(&remote, &["rev-parse", "refs/heads/main"]).unwrap());
        let blocked = run(&["-C", outside.path().to_str().unwrap(), "init"]);
        assert_ne!(blocked.exit_code, Some(0));
        assert!(!outside.path().join(".git").exists());
    }

    #[test]
    fn metadata_guard_rejects_legacy_sharedindex_without_active_split_index() {
        let fixture = tempdir().unwrap();
        let repo = fixture.path();
        run_git(repo, &["init"]).unwrap();
        fs::write(repo.join("tracked.txt"), "original\n").unwrap();
        run_git(repo, &["add", "tracked.txt"]).unwrap();
        let workspace = WorkspaceState::new(repo.to_path_buf());
        let canonical_repo = repo.canonicalize().unwrap();
        assert!(validate_git_metadata(&workspace, &canonical_repo, None).is_ok());
        for name in ["sharedindex.legacy", "SharedIndex.fixture"] {
            let stale = repo.join(".git").join(name);
            fs::write(&stale, b"not-an-active-split-index").unwrap();
            let before = fs::read(repo.join(".git/index")).unwrap();
            let modified = fs::metadata(&stale).unwrap().modified().unwrap();
            let error = validate_git_metadata(&workspace, &canonical_repo, None).unwrap_err();
            assert!(error.contains("sharedindex"), "{error}");
            assert_eq!(before, fs::read(repo.join(".git/index")).unwrap());
            assert_eq!(modified, fs::metadata(&stale).unwrap().modified().unwrap());
            fs::remove_file(stale).unwrap();
        }
        assert!(validate_git_metadata(&workspace, &canonical_repo, None).is_ok());
    }

    #[test]
    fn sharedindex_in_common_directory_is_rejected_for_internal_linked_worktree() {
        let fixture = tempdir().unwrap();
        let main = fixture.path().join("main");
        let linked = fixture.path().join("linked");
        fs::create_dir(&main).unwrap();
        run_git(&main, &["init"]).unwrap();
        fs::write(main.join("tracked.txt"), "original\n").unwrap();
        run_git(&main, &["add", "tracked.txt"]).unwrap();
        run_git(&main, &["-c", "user.name=fixture", "-c", "user.email=fixture@example.invalid", "commit", "-m", "initial"]).unwrap();
        run_git(&main, &["worktree", "add", "-b", "linked", linked.to_str().unwrap()]).unwrap();
        let workspace = WorkspaceState::new(fixture.path().to_path_buf());
        let canonical_linked = linked.canonicalize().unwrap();
        assert!(validate_git_metadata(&workspace, &canonical_linked, None).is_ok());
        let stale = main.join(".git/sharedindex.legacy");
        fs::write(&stale, b"legacy").unwrap();
        let error = validate_git_metadata(&workspace, &canonical_linked, None).unwrap_err();
        assert!(error.contains("sharedindex"), "{error}");
        assert_eq!(fs::read(&stale).unwrap(), b"legacy");
    }

    #[cfg(windows)]
    #[test]
    fn sharedindex_directory_junction_is_rejected_without_following_external_target() {
        let fixture = tempdir().unwrap();
        let repo = fixture.path().join("workspace");
        let outside = fixture.path().join("outside");
        fs::create_dir(&repo).unwrap();
        fs::create_dir(&outside).unwrap();
        run_git(&repo, &["init"]).unwrap();
        let sentinel = outside.join("private.txt");
        fs::write(&sentinel, "private\n").unwrap();
        let before = fs::metadata(&sentinel).unwrap().modified().unwrap();
        let link = repo.join(".git").join("sharedindex.external");
        let output = background_command("cmd").args(["/C", "mklink", "/J"])
            .arg(&link).arg(&outside).output().unwrap();
        assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
        let workspace = WorkspaceState::new(repo.clone());
        let error = validate_git_metadata(&workspace, &repo.canonicalize().unwrap(), None).unwrap_err();
        assert!(error.contains("sharedindex"), "{error}");
        assert_eq!(fs::read(&sentinel).unwrap(), b"private\n");
        assert_eq!(before, fs::metadata(&sentinel).unwrap().modified().unwrap());
        assert_eq!(fs::read_dir(&outside).unwrap().count(), 1);
        fs::remove_dir(&link).unwrap();
    }

    #[test]
    fn commit_records_reject_invalid_utf8_and_incomplete_records() {
        let hash = "a".repeat(40);
        let bytes = format!("{hash}\0aaaaaaa\0作者\0date\0\0 主题\u{1e}\u{1f}\t \0").into_bytes();
        let parsed = parse_commit_records(&bytes).unwrap();
        assert_eq!(parsed[0].subject, " 主题\u{1e}\u{1f}\t ");
        assert_eq!(parsed[0].author, "作者");
        assert!(parse_commit_records(&bytes[..bytes.len() - 1]).is_err());
        assert!(parse_commit_records(b"invalid\0").is_err());
        let mut invalid = bytes;
        invalid[48] = 0xff;
        assert!(parse_commit_records(&invalid).unwrap_err().contains("UTF-8"));
    }

    #[test]
    fn history_process_rejects_stdout_and_stderr_overflow() {
        const FIXTURE: &str = "CODEGHOST_HISTORY_OVERFLOW_FIXTURE";
        if let Ok(pipe) = std::env::var(FIXTURE) {
            let bytes = vec![b'x'; if pipe == "stdout" { 5 * 1024 * 1024 } else { 65 * 1024 }];
            if pipe == "stdout" { let _ = std::io::stdout().write_all(&bytes); }
            else { let _ = std::io::stderr().write_all(&bytes); }
            return;
        }
        for pipe in ["stdout", "stderr"] {
            let mut command = background_command(std::env::current_exe().unwrap());
            command.args(["--exact", "git_tools::tests::history_process_rejects_stdout_and_stderr_overflow", "--nocapture"])
                .env(FIXTURE, pipe);
            let started = std::time::Instant::now();
            let error = bounded_history_output(&mut command).unwrap_err();
            assert!(error.contains("字节上限"), "{pipe}: {error}");
            assert!(started.elapsed() < std::time::Duration::from_secs(10));
        }
    }

    #[test]
    fn readonly_diff_never_invokes_configured_external_converters() {
        let parent = tempdir().unwrap();
        let repo = parent.path();
        run_git(repo, &["init"]).unwrap();
        fs::write(repo.join(".gitattributes"), "*.txt diff=unsafe\n").unwrap();
        fs::write(repo.join("tracked.txt"), "before\n").unwrap();
        run_git(repo, &["add", ".gitattributes", "tracked.txt"]).unwrap();
        fs::write(repo.join("tracked.txt"), "after\n").unwrap();
        fs::write(repo.join("untracked.txt"), "new\n").unwrap();
        let converter = "echo executed > converter-ran; exit 42; #";
        run_git(repo, &["config", "diff.external", converter]).unwrap();
        run_git(repo, &["config", "diff.unsafe.textconv", converter]).unwrap();
        run_git(repo, &["config", "diff.unsafe.command", converter]).unwrap();
        let diff = diff_for_repository(repo).unwrap();
        assert!(diff.contains("+after"), "{diff}");
        assert!(diff.contains("+new"), "{diff}");
        assert!(diff_for_path(repo, "tracked.txt").unwrap().contains("+after"));
        assert!(!repo.join("converter-ran").exists());
        // 夹具正控制：未带防护参数的 Git 确实会调用配置的转换器。
        let unsafe_result = background_command("git").args(["diff", "--", "tracked.txt"])
            .current_dir(repo).output().unwrap();
        assert!(!unsafe_result.status.success());
        assert!(repo.join("converter-ran").exists());
    }

    #[test]
    fn repository_diff_includes_unborn_staged_unstaged_and_new_files() {
        let parent = tempdir().unwrap();
        let repo = parent.path();
        assert!(diff_for_repository(repo).is_err());
        run_git(repo, &["init"]).unwrap();
        assert_eq!(diff_for_repository(repo).unwrap(), "");
        fs::write(repo.join("staged.txt"), "first\n").unwrap();
        run_git(repo, &["add", "staged.txt"]).unwrap();
        fs::write(repo.join("staged.txt"), "second\n").unwrap();
        fs::write(repo.join("new file.txt"), "new content\n").unwrap();
        let diff = diff_for_repository(repo).unwrap();
        assert!(diff.contains("+first"));
        assert!(diff.contains("+second"));
        assert!(diff.contains("+new content"));
        // 审查不得改变用户的暂存选择。
        assert_eq!(run_git(repo, &["show", ":staged.txt"]).unwrap(), "first");
        run_git(repo, &["config", "user.email", "tests@codeghost.local"]).unwrap();
        run_git(repo, &["config", "user.name", "CodeGhost Tests"]).unwrap();
        run_git(repo, &["commit", "-m", "初始化测试项目"]).unwrap();
        let diff = diff_for_repository(repo).unwrap();
        assert!(diff.contains("-first"));
        assert!(diff.contains("+second"));
        assert!(diff.contains("+new content"));
    }

    #[test]
    fn current_branch_handles_unborn_detached_and_invalid_repositories() {
        let parent = tempdir().unwrap();
        let repo = parent.path();
        assert!(read_current_branch(repo).is_err());
        run_git(repo, &["init"]).unwrap();
        run_git(repo, &["symbolic-ref", "HEAD", "refs/heads/project-start"]).unwrap();
        assert_eq!(read_current_branch(repo).unwrap(), "project-start");
        run_git(repo, &["config", "user.email", "tests@codeghost.local"]).unwrap();
        run_git(repo, &["config", "user.name", "CodeGhost Tests"]).unwrap();
        fs::write(repo.join("README.md"), "hello").unwrap();
        run_git(repo, &["add", "README.md"]).unwrap();
        run_git(repo, &["commit", "-m", "初始化测试项目"]).unwrap();
        assert_eq!(read_current_branch(repo).unwrap(), "project-start");
        run_git(repo, &["checkout", "--detach", "HEAD"]).unwrap();
        let commit = run_git(repo, &["rev-parse", "--short", "HEAD"]).unwrap();
        assert_eq!(read_current_branch(repo).unwrap(), format!("分离 HEAD · {commit}"));
    }

    #[test]
    fn creates_clean_isolated_worktree_and_rejects_dirty_repository() {
        let parent = tempdir().unwrap();
        let repo = parent.path().join("repo");
        fs::create_dir_all(&repo).unwrap();
        run_git(&repo, &["init"]).unwrap();
        run_git(&repo, &["config", "user.email", "tests@codeghost.local"]).unwrap();
        run_git(&repo, &["config", "user.name", "CodeGhost Tests"]).unwrap();
        fs::write(repo.join("README.md"), "hello").unwrap();
        run_git(&repo, &["add", "README.md"]).unwrap();
        run_git(&repo, &["commit", "-m", "initial"]).unwrap();
        let destination = parent.path().join("task-worktree");
        fs::create_dir_all(&destination).unwrap();
        let created =
            create_worktree(&repo, destination.to_str().unwrap(), "codeghost/task-one").unwrap();
        assert_eq!(created.branch, "codeghost/task-one");
        assert!(destination.join("README.md").is_file());
        fs::write(repo.join("dirty.txt"), "dirty").unwrap();
        let second = parent.path().join("second-worktree");
        fs::create_dir_all(&second).unwrap();
        assert!(
            create_worktree(&repo, second.to_str().unwrap(), "codeghost/task-two")
                .unwrap_err()
                .contains("处理当前工作区改动")
        );
    }

    #[test]
    fn lists_and_safely_removes_registered_worktrees() {
        let parent = tempdir().unwrap();
        let repo = parent.path().join("repo");
        fs::create_dir_all(&repo).unwrap();
        run_git(&repo, &["init"]).unwrap();
        run_git(&repo, &["config", "user.email", "tests@codeghost.local"]).unwrap();
        run_git(&repo, &["config", "user.name", "CodeGhost Tests"]).unwrap();
        fs::write(repo.join("README.md"), "hello").unwrap();
        run_git(&repo, &["add", "README.md"]).unwrap();
        run_git(&repo, &["commit", "-m", "initial"]).unwrap();

        let destination = parent.path().join("managed-worktree");
        fs::create_dir_all(&destination).unwrap();
        create_worktree(&repo, destination.to_str().unwrap(), "codeghost/managed").unwrap();
        let listed = list_worktrees(&repo).unwrap();
        assert_eq!(listed.len(), 2);
        assert!(listed[0].is_main && listed[0].is_current);
        assert!(listed[1].clean && !listed[1].is_main);

        fs::write(destination.join("dirty.txt"), "keep me").unwrap();
        assert!(remove_worktree(&repo, destination.to_str().unwrap(), false)
            .unwrap_err()
            .contains("未提交改动"));
        assert!(destination.exists());
        fs::remove_file(destination.join("dirty.txt")).unwrap();
        let removed = remove_worktree(&repo, destination.to_str().unwrap(), false).unwrap();
        assert!(!removed.branch_deleted);
        assert!(!destination.exists());
        assert!(run_git(&repo, &["branch", "--list", "codeghost/managed"])
            .unwrap()
            .contains("codeghost/managed"));
        assert!(remove_worktree(&repo, repo.to_str().unwrap(), false)
            .unwrap_err()
            .contains("主工作树"));
    }

    #[test]
    fn stage_and_discard_tracked_and_untracked_files() {
        let directory = tempfile::tempdir().unwrap();
        let repo = directory.path();
        run_git(repo, &["init"]).unwrap();
        run_git(repo, &["config", "user.email", "codeghost@test.local"]).unwrap();
        run_git(repo, &["config", "user.name", "CodeGhost Test"]).unwrap();
        let tracked = repo.join("tracked.txt");
        fs::write(&tracked, "before").unwrap();
        run_git(repo, &["add", "--", "tracked.txt"]).unwrap();
        run_git(repo, &["commit", "-m", "initial"]).unwrap();

        fs::write(&tracked, "after").unwrap();
        run_git(repo, &["add", "--", "tracked.txt"]).unwrap();
        assert!(run_git(repo, &["diff", "--cached", "--name-only"])
            .unwrap()
            .contains("tracked.txt"));
        discard_resolved_file(repo, &tracked, "tracked.txt").unwrap();
        assert_eq!(fs::read_to_string(&tracked).unwrap(), "before");

        let untracked = repo.join("new.txt");
        fs::write(&untracked, "new").unwrap();
        discard_resolved_file(repo, &untracked, "new.txt").unwrap();
        assert!(!untracked.exists());

        fs::write(&tracked, "accepted").unwrap();
        let unreviewed = repo.join("unreviewed.txt");
        fs::write(&unreviewed, "do not commit").unwrap();
        run_git(repo, &["add", "--", "tracked.txt"]).unwrap();
        run_git(repo, &["commit", "-m", "accepted only"]).unwrap();
        let status = run_git(repo, &["status", "--porcelain"]).unwrap();
        assert!(status.contains("?? unreviewed.txt"));
        assert!(!status.contains("tracked.txt"));
    }

    #[test]
    fn status_preserves_special_paths_and_rename_destinations() {
        let directory = tempfile::tempdir().unwrap();
        let repo = directory.path();
        run_git(repo, &["init"]).unwrap();
        run_git(repo, &["config", "user.email", "codeghost@test.local"]).unwrap();
        run_git(repo, &["config", "user.name", "CodeGhost Test"]).unwrap();
        fs::write(repo.join("old name.txt"), "rename me\n").unwrap();
        fs::write(repo.join("space name.txt"), "before\n").unwrap();
        run_git(repo, &["add", "--", "old name.txt", "space name.txt"]).unwrap();
        run_git(repo, &["commit", "-m", "initial"]).unwrap();

        fs::rename(repo.join("old name.txt"), repo.join("renamed file.txt")).unwrap();
        run_git(repo, &["add", "-A"]).unwrap();
        fs::write(repo.join("space name.txt"), "after\n").unwrap();
        fs::write(repo.join("中文 文件.txt"), "hello new\n").unwrap();
        fs::create_dir_all(repo.join("new folder")).unwrap();
        fs::write(repo.join("new folder/item.txt"), "nested\n").unwrap();

        let statuses = read_status(repo).unwrap();
        assert!(statuses
            .iter()
            .any(|file| file.path == "renamed file.txt" && file.status == "renamed"));
        assert!(!statuses.iter().any(|file| file.path.contains(" -> ")));
        assert!(statuses
            .iter()
            .any(|file| file.path == "space name.txt" && file.unstaged));
        assert!(statuses
            .iter()
            .any(|file| file.path == "中文 文件.txt" && file.status == "untracked"));
        assert!(statuses
            .iter()
            .any(|file| file.path.replace('\\', "/") == "new folder/item.txt"));

        let diff = diff_for_path(repo, "中文 文件.txt").unwrap();
        assert!(diff.contains("hello new"));
    }

    #[test]
    fn discards_only_unaccepted_worktree_content() {
        let directory = tempfile::tempdir().unwrap();
        let repo = directory.path();
        run_git(repo, &["init"]).unwrap();
        run_git(repo, &["config", "user.email", "codeghost@test.local"]).unwrap();
        run_git(repo, &["config", "user.name", "CodeGhost Test"]).unwrap();
        let tracked = repo.join("tracked.txt");
        fs::write(&tracked, "before\n").unwrap();
        run_git(repo, &["add", "--", "tracked.txt"]).unwrap();
        run_git(repo, &["commit", "-m", "initial"]).unwrap();

        fs::write(&tracked, "accepted\n").unwrap();
        run_git(repo, &["add", "--", "tracked.txt"]).unwrap();
        fs::write(&tracked, "accepted\npending\n").unwrap();
        discard_unstaged_resolved_file(repo, &tracked, "tracked.txt").unwrap();

        assert_eq!(
            fs::read_to_string(&tracked).unwrap().replace("\r\n", "\n"),
            "accepted\n"
        );
        assert!(run_git(repo, &["diff", "--cached", "--", "tracked.txt"])
            .unwrap()
            .contains("accepted"));
        assert!(run_git(repo, &["diff", "--", "tracked.txt"])
            .unwrap()
            .is_empty());

        let untracked = repo.join("pending.txt");
        fs::write(&untracked, "pending\n").unwrap();
        discard_unstaged_resolved_file(repo, &untracked, "pending.txt").unwrap();
        assert!(!untracked.exists());
    }

    #[test]
    fn lists_complete_history_and_switches_local_and_remote_branches() {
        let directory = tempfile::tempdir().unwrap();
        let repo = directory.path();
        run_git(repo, &["init"]).unwrap();
        run_git(repo, &["config", "user.email", "codeghost@test.local"]).unwrap();
        run_git(repo, &["config", "user.name", "CodeGhost Test"]).unwrap();
        fs::write(repo.join("history.txt"), "one\n").unwrap();
        run_git(repo, &["add", "history.txt"]).unwrap();
        run_git(repo, &["commit", "-m", "first commit"]).unwrap();
        fs::write(repo.join("history.txt"), "two\n").unwrap();
        run_git(repo, &["add", "history.txt"]).unwrap();
        run_git(repo, &["commit", "-m", "second commit"]).unwrap();
        run_git(repo, &["branch", "feature/review"]).unwrap();
        run_git(repo, &["remote", "add", "origin", "."]).unwrap();
        let head = run_git(repo, &["rev-parse", "HEAD"]).unwrap();
        run_git(
            repo,
            &[
                "update-ref",
                "refs/remotes/origin/feature/remote-only",
                &head,
            ],
        )
        .unwrap();

        let commits = list_commits(repo, 200).unwrap();
        assert_eq!(commits.len(), 2);
        assert_eq!(commits[0].subject, "second commit");

        let before = list_branches(repo).unwrap();
        assert!(before.iter().any(|branch| branch.current));
        assert!(before
            .iter()
            .any(|branch| branch.name == "feature/review" && !branch.remote));
        assert!(before.iter().any(|branch| {
            branch.name == "origin/feature/remote-only"
                && branch.remote
                && branch.local_name == "feature/remote-only"
        }));
        switch_branch(repo, "feature/review", false).unwrap();
        let after = list_branches(repo).unwrap();
        assert!(after
            .iter()
            .any(|branch| branch.name == "feature/review" && branch.current));
        switch_branch(repo, "origin/feature/remote-only", true).unwrap();
        let tracked = list_branches(repo).unwrap();
        assert!(tracked.iter().any(|branch| {
            branch.name == "feature/remote-only"
                && branch.current
                && branch.upstream == "origin/feature/remote-only"
        }));
        assert!(switch_branch(repo, "missing-branch", false)
            .unwrap_err()
            .contains("不存在"));
    }

    #[test]
    fn creates_and_safely_deletes_local_branches() {
        let directory = tempfile::tempdir().unwrap();
        let repo = directory.path();
        run_git(repo, &["init"]).unwrap();
        run_git(repo, &["config", "user.email", "codeghost@test.local"]).unwrap();
        run_git(repo, &["config", "user.name", "CodeGhost Test"]).unwrap();
        fs::write(repo.join("tracked.txt"), "initial\n").unwrap();
        run_git(repo, &["add", "tracked.txt"]).unwrap();
        run_git(repo, &["commit", "-m", "initial"]).unwrap();
        let initial_branch = run_git(repo, &["branch", "--show-current"]).unwrap();

        create_branch(repo, "feature/用户界面-long-branch-name").unwrap();
        assert_eq!(
            run_git(repo, &["branch", "--show-current"]).unwrap(),
            "feature/用户界面-long-branch-name"
        );
        assert!(delete_branch(repo, "feature/用户界面-long-branch-name")
            .unwrap_err()
            .contains("当前分支"));
        switch_branch(repo, &initial_branch, false).unwrap();
        delete_branch(repo, "feature/用户界面-long-branch-name").unwrap();
        assert!(!list_branches(repo)
            .unwrap()
            .iter()
            .any(|branch| branch.name == "feature/用户界面-long-branch-name"));
        assert!(create_branch(repo, "../invalid").unwrap_err().contains("规则"));
        assert!(delete_branch(repo, "missing").unwrap_err().contains("不存在"));
    }

    #[test]
    fn review_diff_excludes_staged_content_and_reject_preserves_index() {
        let (fixture, repo, _remote) = push_fixture();
        let workspace = WorkspaceState::new(fixture.path().to_path_buf());
        let root = Some(fixture.path().to_string_lossy().into_owned());
        let repo_path = repo.to_string_lossy().into_owned();
        let relative = "tracked.txt";
        fs::write(repo.join(relative), "accepted-version").unwrap();
        let staged = git_stage_file_in_workspace(&workspace, repo_path.clone(), repo.join(relative).to_string_lossy().into_owned(), root.clone());
        assert!(staged.success, "{:?}", staged.error);
        fs::write(repo.join(relative), "new-working-version").unwrap();
        let result = git_diff_with_scope(&workspace, repo_path.clone(), Some(repo.join(relative).to_string_lossy().into_owned()), root.clone(), false, true);
        assert!(result.success, "{:?}", result.error);
        let diff = result.data.unwrap();
        assert!(diff.contains("-accepted-version"), "{diff}");
        assert!(diff.contains("+new-working-version"), "{diff}");
        assert!(!diff.contains("-fixture"), "{diff}");
        discard_unstaged_resolved_file(&repo, &repo.join(relative), relative).unwrap();
        assert_eq!(fs::read_to_string(repo.join(relative)).unwrap(), "accepted-version");
        assert!(diff_for_path_with_scope(&repo, relative, true).unwrap().is_empty());
        assert!(git_diff_scoped(&workspace, repo_path, Some(repo.join(relative).to_string_lossy().into_owned()), root, true).data.unwrap().contains("+accepted-version"));
    }

    #[test]
    fn review_diff_handles_new_unicode_deleted_and_binary_files() {
        let (fixture, repo, _remote) = push_fixture();
        let workspace = WorkspaceState::new(fixture.path().to_path_buf());
        let root = Some(fixture.path().to_string_lossy().into_owned());
        for (name, content, expected) in [("新 文件.txt", b"new-file".as_slice(), "+new-file"),
            ("binary.bin", b"before\0after".as_slice(), "Binary files")] {
            fs::write(repo.join(name), content).unwrap();
            let result = git_diff_with_scope(&workspace, repo.to_string_lossy().into_owned(), Some(repo.join(name).to_string_lossy().into_owned()), root.clone(), false, true);
            assert!(result.success, "{:?}", result.error);
            assert!(result.data.unwrap().contains(expected));
        }
        fs::write(repo.join("empty.txt"), "").unwrap();
        let empty_diff = diff_for_path_with_scope(&repo, "empty.txt", true).unwrap();
        assert!(empty_diff.contains("new file mode"));
        assert!(!empty_diff.contains("@@"));
        fs::remove_file(repo.join("tracked.txt")).unwrap();
        assert!(diff_for_path_with_scope(&repo, "tracked.txt", true).unwrap().contains("deleted file mode"));
        fs::rename(repo.join("新 文件.txt"), repo.join("renamed.txt")).unwrap();
        assert!(diff_for_path_with_scope(&repo, "renamed.txt", true).unwrap().contains("+new-file"));
    }

    #[test]
    fn review_diff_supports_unborn_index_and_rejects_outside_workspace() {
        let fixture = tempdir().unwrap();
        let repo = fixture.path().join("repo");
        fs::create_dir(&repo).unwrap();
        run_git(&repo, &["init"]).unwrap();
        fs::write(repo.join("new.txt"), "accepted").unwrap();
        run_git(&repo, &["add", "--", "new.txt"]).unwrap();
        fs::write(repo.join("new.txt"), "working").unwrap();
        assert!(diff_for_path_with_scope(&repo, "new.txt", true).unwrap().contains("-accepted"));
        let workspace = WorkspaceState::new(repo.clone());
        let outside = fixture.path().join("outside.txt");
        fs::write(&outside, "protected").unwrap();
        let result = git_diff_with_scope(&workspace, repo.to_string_lossy().into_owned(), Some(outside.to_string_lossy().into_owned()), None, false, true);
        assert!(!result.success);
        assert_eq!(fs::read_to_string(outside).unwrap(), "protected");
    }

    #[test]
    fn review_diff_native_command_keeps_legacy_and_unstaged_modes_distinct() {
        use tauri::Manager;
        let (fixture, repo, _remote) = push_fixture();
        let workspace = WorkspaceState::new(fixture.path().to_path_buf());
        fs::write(repo.join("tracked.txt"), "accepted").unwrap();
        run_git(&repo, &["add", "--", "tracked.txt"]).unwrap();
        fs::write(repo.join("tracked.txt"), "working").unwrap();
        let app = tauri::test::mock_builder().manage(workspace)
            .build(tauri::test::mock_context(tauri::test::noop_assets())).unwrap();
        for mode in [None, Some(false), Some(true)] {
            let result = git_diff(app.state(), repo.to_string_lossy().into_owned(),
                Some(repo.join("tracked.txt").to_string_lossy().into_owned()), None, None, mode, None);
            assert!(result.success, "{:?}", result.error);
            let diff = result.data.unwrap();
            assert!(diff.contains("+working"));
            assert_eq!(diff.contains("-accepted"), mode == Some(true));
        }
        for staged in [false, true] {
            let result = git_diff(app.state(), repo.to_string_lossy().into_owned(), None, None, Some(staged), None, None);
            assert!(result.success, "{:?}", result.error);
            assert!(result.data.unwrap().contains(if staged { "+accepted" } else { "+working" }));
        }
        let missing = git_diff(app.state(), repo.to_string_lossy().into_owned(),
            Some(repo.join("missing.txt").to_string_lossy().into_owned()), None, None, Some(true), None);
        assert!(!missing.success);
        let outside = fixture.path().join("outside.txt");
        fs::write(&outside, "protected").unwrap();
        let not_in_repo = git_diff(app.state(), repo.to_string_lossy().into_owned(),
            Some(outside.to_string_lossy().into_owned()), None, None, Some(true), None);
        assert!(!not_in_repo.success);
        let invalid = git_diff(app.state(), fixture.path().to_string_lossy().into_owned(), None, None, None, Some(true), None);
        assert!(!invalid.success);
        fs::write(repo.join(".git/sharedindex.fixture"), "guard").unwrap();
        let blocked = git_diff(app.state(), repo.to_string_lossy().into_owned(), None, None, None, Some(true), None);
        assert!(!blocked.success);
    }

    #[test]
    fn accepts_and_rejects_independent_hunks() {
        let directory = tempfile::tempdir().unwrap();
        let repo = directory.path();
        run_git(repo, &["init"]).unwrap();
        run_git(repo, &["config", "user.email", "codeghost@test.local"]).unwrap();
        run_git(repo, &["config", "user.name", "CodeGhost Test"]).unwrap();
        let file = repo.join("hunks.txt");
        let before = (1..=30)
            .map(|line| format!("line {line}\n"))
            .collect::<String>();
        fs::write(&file, &before).unwrap();
        run_git(repo, &["add", "--", "hunks.txt"]).unwrap();
        run_git(repo, &["commit", "-m", "initial"]).unwrap();
        let after = before
            .replace("line 2\n", "line two\n")
            .replace("line 29\n", "line twenty-nine\n");
        fs::write(&file, after).unwrap();
        let hunks = split_patch_hunks(&unstaged_patch(repo, "hunks.txt").unwrap());
        assert_eq!(hunks.len(), 2);
        let changed = fs::read_to_string(&file).unwrap().replace("line two", "line TWO");
        fs::write(&file, &changed).unwrap();
        let fresh = split_patch_hunks(&unstaged_patch(repo, "hunks.txt").unwrap());
        assert_eq!(hunks[0].0.header, fresh[0].0.header);
        for accept in [true, false] {
            assert!(apply_selected_hunk(repo, "hunks.txt", 0, &hunks[0].0.fingerprint, accept).is_err());
            assert_eq!(fs::read_to_string(&file).unwrap(), changed);
            assert!(run_git(repo, &["diff", "--cached"]).unwrap().is_empty());
        }
        fs::write(&file, changed.replace("line TWO", "line two")).unwrap();
        apply_selected_hunk(repo, "hunks.txt", 0, &hunks[0].0.fingerprint, true).unwrap();
        let staged = run_git(repo, &["diff", "--cached", "--", "hunks.txt"]).unwrap();
        assert!(staged.contains("line two"));
        assert!(!staged.contains("line twenty-nine"));
        let remaining = split_patch_hunks(&unstaged_patch(repo, "hunks.txt").unwrap());
        apply_selected_hunk(repo, "hunks.txt", 0, &remaining[0].0.fingerprint, false).unwrap();
        let worktree = fs::read_to_string(&file).unwrap();
        assert!(worktree.lines().any(|line| line == "line two"));
        assert!(worktree.lines().any(|line| line == "line 29"));
        assert!(unstaged_patch(repo, "hunks.txt").unwrap().is_empty());
    }
}

fn validate_git_commit_metadata(workspace: &WorkspaceState, repo: &std::path::Path, root: Option<&str>) -> Result<(), String> {
    validate_git_metadata(workspace, repo, root)?;
    let mut destinations = vec!["HEAD".to_owned(), "index".to_owned(), "COMMIT_EDITMSG".to_owned(),
        "objects".to_owned(), "refs".to_owned(), "logs".to_owned(), "logs/HEAD".to_owned()];
    let head = readonly_git_command(repo).args(["symbolic-ref", "-q", "HEAD"]).output()
        .map_err(|error| format!("无法检查 Git HEAD：{error}"))?;
    if head.status.success() {
        let reference = String::from_utf8(head.stdout).map_err(|_| "Git HEAD 不是有效 UTF-8".to_string())?;
        let reference = reference.trim_end_matches(['\r', '\n']);
        if !reference.starts_with("refs/") { return Err("Git HEAD 引用无效".into()); }
        destinations.push(reference.to_owned());
        destinations.push(format!("logs/{reference}"));
    } else if head.status.code() != Some(1) {
        return Err(String::from_utf8_lossy(&head.stderr).into_owned());
    }
    for destination in destinations {
        let output = readonly_git_command(repo).args(["rev-parse", "--git-path", &destination]).output()
            .map_err(|error| format!("无法检查 Git 提交路径：{error}"))?;
        if !output.status.success() { return Err(String::from_utf8_lossy(&output.stderr).into_owned()); }
        let text = String::from_utf8(output.stdout).map_err(|_| "Git 提交路径不是有效 UTF-8".to_string())?;
        let metadata = std::path::Path::new(text.trim_end_matches(['\r', '\n']));
        let metadata = if metadata.is_absolute() { metadata.to_path_buf() } else { repo.join(metadata) };
        let validate_destination = |target: &std::path::Path| -> Result<(), String> {
            // dangling symlink 的 exists() 为 false；先用 symlink_metadata 识别，拒绝未能解析的链接。
            if std::fs::symlink_metadata(target).is_ok() {
                workspace.resolve_existing_for(root, &target.to_string_lossy())?;
            }
            workspace.resolve_for_write_for(root, &target.to_string_lossy())?;
            Ok(())
        };
        validate_destination(&metadata)?;
        if destination == "objects" {
            // 不为每个散列目录启动 Git；只检查已有目录或最近父目录，拒绝 junction/链接逃逸。
            for prefix in 0..=255 {
                validate_destination(&metadata.join(format!("{prefix:02x}")))?;
            }
        }
    }
    Ok(())
}

/// Git commit：桌面与原生运行共享同一工作区和暂存区边界。
#[tauri::command]
pub fn git_commit(
    workspace: State<'_, WorkspaceState>,
    repo_path: String,
    message: String,
    workspace_path: Option<String>,
    execution_mode: Option<crate::execution_mode::ExecutionMode>,
) -> GitResult<String> {
    let workspace = workspace.for_execution(execution_mode);
    git_commit_in_workspace(&workspace, repo_path, message, workspace_path)
}

pub fn git_commit_in_workspace(
    workspace: &WorkspaceState,
    repo_path: String,
    message: String,
    workspace_path: Option<String>,
) -> GitResult<String> {
    if message.trim().is_empty() || message.contains('\0') {
        return GitResult::err("提交说明必须是非空且不含 NUL 的字符串".into());
    }
    let path = match resolve_repo(workspace, &repo_path, workspace_path.as_deref()) {
        Ok(path) => path,
        Err(error) => return GitResult::err(error),
    };

    if let Err(error) = validate_git_commit_metadata(workspace, &path, workspace_path.as_deref()) {
        return GitResult::err(error);
    }
    // 不自动 add、amend 或 push；正常执行仓库 hooks 与签名配置并传播失败。
    // 与只读查询共用隔离的 Git 环境，不能继承 GIT_DIR/GIT_INDEX_FILE 等提权目标。
    let commit_output = readonly_git_command(&path)
        .args(["commit", "-m", &message])
        .output();

    match commit_output {
        Ok(output) if output.status.success() => {
            let result = String::from_utf8_lossy(&output.stdout).to_string();
            GitResult::ok(result)
        }
        Ok(output) => {
            // 暂存区为空等 Git 拒绝原因写在 stdout；保留两路，避免只返回空的 Commit failed。
            let stderr = String::from_utf8_lossy(&output.stderr);
            let stdout = String::from_utf8_lossy(&output.stdout);
            let error = [stderr.trim(), stdout.trim()].into_iter().filter(|text| !text.is_empty())
                .collect::<Vec<_>>().join("\n");
            GitResult::err(format!("Commit failed: {}", error))
        }
        Err(e) => GitResult::err(format!("Failed to execute git commit: {}", e)),
    }
}

/// Git push
#[tauri::command]
pub fn git_push(
    workspace: State<'_, WorkspaceState>,
    repo_path: String,
    workspace_path: Option<String>,
    execution_mode: Option<crate::execution_mode::ExecutionMode>,
) -> GitResult<String> {
    let workspace = workspace.for_execution(execution_mode);
    git_push_in_workspace(&workspace, repo_path, workspace_path)
}

pub fn git_push_in_workspace(
    workspace: &WorkspaceState,
    repo_path: String,
    workspace_path: Option<String>,
) -> GitResult<String> {
    let path = match resolve_repo(workspace, &repo_path, workspace_path.as_deref()) {
        Ok(path) => path,
        Err(error) => return GitResult::err(error),
    };
    if let Err(error) = validate_git_commit_metadata(workspace, &path, workspace_path.as_deref()) {
        return GitResult::err(error);
    }

    let push_output = readonly_git_command(&path)
        .arg("push")
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GCM_INTERACTIVE", "Never")
        .stdin(Stdio::null())
        .output();

    match push_output {
        Ok(output) => {
            let stdout = String::from_utf8_lossy(&output.stdout);
            let stderr = String::from_utf8_lossy(&output.stderr);
            let detail = [stdout.trim(), stderr.trim()].into_iter().filter(|text| !text.is_empty())
                .collect::<Vec<_>>().join("\n");
            if output.status.success() {
                GitResult::ok(if detail.is_empty() { "Git 已报告推送成功；未额外复核远端引用。".into() } else { detail })
            } else {
                GitResult::err(format!("Push failed (exit {:?}): {}", output.status.code(), detail))
            }
        }
        Err(e) => GitResult::err(format!("Failed to execute git push: {}", e)),
    }
}

/// Git init
#[tauri::command]
pub fn git_init(
    workspace: State<'_, WorkspaceState>,
    repo_path: String,
    workspace_path: Option<String>,
    execution_mode: Option<crate::execution_mode::ExecutionMode>,
) -> GitResult<String> {
    let workspace = workspace.for_execution(execution_mode);
    git_init_in_workspace(&workspace, repo_path, workspace_path)
}

pub fn git_init_in_workspace(
    workspace: &WorkspaceState,
    repo_path: String,
    workspace_path: Option<String>,
) -> GitResult<String> {
    let path = match workspace.resolve_existing_for(workspace_path.as_deref(), &repo_path) {
        Ok(path) => path,
        Err(error) => return GitResult::err(error),
    };
    if !path.is_dir() {
        return GitResult::err("建仓目标必须是已存在的目录".to_string());
    }
    // 包括失效链接和 worktree 的 .git 文件，避免 git init 重写已有元数据或沿链接写出工作区。
    match std::fs::symlink_metadata(path.join(".git")) {
        Ok(_) => return GitResult::err("Already a git repository".to_string()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => return GitResult::err(format!("无法检查 Git 元数据：{error}")),
    }

    let mut command = background_command("git");
    // CLI 可能从 Git hook/CI 启动；继承的 GIT_DIR、对象目录或配置可将元数据写出授权目录。
    for (key, _) in std::env::vars_os() {
        if key.to_string_lossy().to_ascii_uppercase().starts_with("GIT_") {
            command.env_remove(key);
        }
    }
    let init_output = command
        .args(["-c", "core.bare=false", "init", "--template=", "."])
        .current_dir(path)
        .output();

    match init_output {
        Ok(output) if output.status.success() => {
            GitResult::ok("Repository initialized".to_string())
        }
        Ok(output) => {
            let error = String::from_utf8_lossy(&output.stderr).to_string();
            GitResult::err(format!("Init failed: {}", error))
        }
        Err(e) => GitResult::err(format!("Failed to execute git init: {}", e)),
    }
}

/// 获取 Git diff
#[tauri::command]
pub fn git_diff(
    workspace: State<'_, WorkspaceState>,
    repo_path: String,
    file_path: Option<String>,
    workspace_path: Option<String>,
    staged: Option<bool>,
    unstaged_only: Option<bool>,
    execution_mode: Option<crate::execution_mode::ExecutionMode>,
) -> GitResult<String> {
    let workspace = workspace.for_execution(execution_mode);
    git_diff_with_scope(&workspace, repo_path, file_path, workspace_path, staged.unwrap_or(false), unstaged_only.unwrap_or(false))
}

pub fn git_diff_in_workspace(workspace: &WorkspaceState, repo_path: String, file_path: Option<String>, workspace_path: Option<String>) -> GitResult<String> {
    git_diff_scoped(workspace, repo_path, file_path, workspace_path, false)
}

pub fn git_diff_scoped(workspace: &WorkspaceState, repo_path: String, file_path: Option<String>, workspace_path: Option<String>, staged: bool) -> GitResult<String> {
    git_diff_with_scope(workspace, repo_path, file_path, workspace_path, staged, false)
}

fn git_diff_with_scope(workspace: &WorkspaceState, repo_path: String, file_path: Option<String>, workspace_path: Option<String>, staged: bool, unstaged_only: bool) -> GitResult<String> {
    let path = match resolve_repo(&workspace, &repo_path, workspace_path.as_deref()) {
        Ok(path) => path,
        Err(error) => return GitResult::err(error),
    };

    if let Err(error) = validate_git_metadata(workspace, &path, workspace_path.as_deref()) {
        return GitResult::err(error);
    }
    if let Some(file) = file_path {
        let file = match workspace.resolve_for_write_for(workspace_path.as_deref(), &file) {
            Ok(file) => file,
            Err(error) => return GitResult::err(error),
        };
        let relative = match file.strip_prefix(&path) {
            Ok(relative) => relative.to_string_lossy().to_string(),
            Err(_) => return GitResult::err("文件不属于当前 Git 仓库".to_string()),
        };
        return match if staged { run_scoped_git(&path, &["diff", "--cached", "--", &relative]) } else { diff_for_path_with_scope(&path, &relative, unstaged_only) } {
            Ok(diff) => GitResult::ok(diff),
            Err(error) => GitResult::err(format!("读取 Diff 失败: {error}")),
        };
    }

    match if staged { run_scoped_git(&path, &["diff", "--cached", "--"]) } else { diff_for_repository(&path) } {
        Ok(diff) => GitResult::ok(diff),
        Err(error) => GitResult::err(format!("读取 Diff 失败: {error}")),
    }
}

fn diff_for_repository(repo: &std::path::Path) -> Result<String, String> {
    // 先读取状态，确保仓库错误不会被当作“尚无提交”吞掉。
    let files = read_status(repo)?;
    let head = readonly_git_command(repo)
        .args(["rev-parse", "--verify", "HEAD"])
        .current_dir(repo)
        .output()
        .map_err(|error| format!("无法检查 Git HEAD: {error}"))?;
    let mut parts = if head.status.success() {
        vec![run_scoped_git(repo, &["diff", "HEAD", "--"])?]
    } else {
        // 首次提交前没有 HEAD，分别保留已暂存及暂存后的修改。
        vec![run_scoped_git(repo, &["diff", "--cached", "--"])?, run_scoped_git(repo, &["diff", "--"])?]
    };
    for file in files.iter().filter(|file| file.status == "untracked") {
        parts.push(diff_for_path(repo, &file.path)?);
    }
    Ok(parts.into_iter().filter(|part| !part.is_empty()).collect::<Vec<_>>().join("\n"))
}

fn diff_for_path(repo: &std::path::Path, relative: &str) -> Result<String, String> {
    diff_for_path_with_scope(repo, relative, false)
}

fn diff_for_path_with_scope(repo: &std::path::Path, relative: &str, unstaged_only: bool) -> Result<String, String> {
    let tracked = readonly_git_command(repo)
        .args(["ls-files", "--error-unmatch", "--", relative])
        .current_dir(repo)
        .output()
        .map_err(|error| format!("无法检查文件状态: {error}"))?
        .status
        .success();
    if !tracked {
        let output = readonly_git_command(repo)
            .args(["diff", "--no-ext-diff", "--no-textconv", "--no-index", "--", "/dev/null", relative])
            .current_dir(repo)
            .output()
            .map_err(|error| format!("无法读取未跟踪文件 Diff: {error}"))?;
        if output.status.success() || (output.status.code() == Some(1) && !output.stdout.is_empty()) {
            return Ok(String::from_utf8_lossy(&output.stdout).to_string());
        }
        return Err(String::from_utf8_lossy(&output.stderr).trim().to_string());
    }

    if unstaged_only {
        return run_scoped_git(repo, &["diff", "--", relative]);
    }
    let has_head = readonly_git_command(repo)
        .args(["rev-parse", "--verify", "HEAD"])
        .current_dir(repo)
        .output()
        .map_err(|error| format!("无法检查 Git HEAD: {error}"))?
        .status
        .success();
    if has_head {
        return run_scoped_git(repo, &["diff", "HEAD", "--", relative]);
    }
    let staged = run_scoped_git(repo, &["diff", "--cached", "--", relative])?;
    let unstaged = run_scoped_git(repo, &["diff", "--", relative])?;
    Ok([staged, unstaged]
        .into_iter()
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join("\n"))
}
