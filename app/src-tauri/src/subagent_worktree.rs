// 行数例外：隔离身份、候选保留、Git 引用 CAS 与索引锁共享同一恢复状态机，集中核对其原子边界。
use crate::{batch_transaction::{self, BatchPlan, BatchReport, FileChange}, refactor_fs::{self, RefactorResult},
    refactor_git, refactor_store};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{collections::{BTreeMap, HashSet}, path::{Path, PathBuf}};
use std::fs;

const MAX_WORKTREE_FILES: usize = 50_000;
const MAX_WORKTREE_BYTES: usize = 512 * 1024 * 1024;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Isolation {
    pub id: String,
    pub task_id: String,
    pub root_identity: String,
    pub path: String,
    pub path_identity: String,
    pub paths: Vec<String>,
    pub baseline: BTreeMap<String, String>,
    pub baseline_tree: String,
    pub status: String,
    pub error: Option<String>,
    #[serde(default)] pub retained_patch: bool,
    #[serde(default)] pub baseline_head: String,
    #[serde(default)] pub created_at_ms: u64,
    #[serde(default)] pub retained_branch: Option<String>,
    #[serde(default)] pub branch_mode: bool,
    #[serde(default)] pub parent_branch: String,
    #[serde(default)] pub integration_commit: Option<String>,
    #[serde(default)] pub integration_parent: Option<String>,
    #[serde(default)] pub integration_tree: Option<String>,
    #[serde(default)] pub reviewed_digest: Option<String>,
    #[serde(default)] pub candidate_commit: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IsolationReport {
    pub id: String,
    pub status: String,
    pub batch: Option<BatchReport>,
    pub patch: Option<String>,
    pub error: Option<String>,
    pub cleaned: bool,
    #[serde(skip_serializing_if = "Option::is_none")] pub integration_kind: Option<String>,
}

fn sibling_path(root: &Path, id: &str) -> RefactorResult<PathBuf> {
    refactor_store::validate_id(id)?;
    let parent = root.parent().ok_or("不能在磁盘根目录创建子任务Worktree")?;
    let digest = format!("{:x}", Sha256::digest(root.to_string_lossy().as_bytes()));
    Ok(parent.join(format!("codeghost-sub-{}-{id}", &digest[..8])))
}

fn relative_files(root: &Path) -> RefactorResult<Vec<String>> {
    let output = refactor_git::checked(root, &["ls-files", "--cached", "--others", "--exclude-standard", "-z"], None)?;
    let mut paths = Vec::new();
    let mut names = HashSet::new();
    for bytes in output.split(|byte| *byte == 0).filter(|bytes| !bytes.is_empty()) {
        let path = String::from_utf8(bytes.to_vec()).map_err(|_| "Git路径不是UTF-8")?;
        if path.split('/').any(|part| matches!(part, ".codeghost" | ".agents" | ".claude" | ".codex" | ".codebuddy")) { continue; }
        refactor_fs::validate_relative(&path)?;
        if names.insert(path.to_lowercase()) { paths.push(path); }
        if paths.len() > MAX_WORKTREE_FILES { return Err("隔离工作区超过50000文件".into()); }
    }
    Ok(paths)
}

fn save(root: &Path, isolation: &Isolation) -> RefactorResult<()> {
    refactor_store::save(root, "isolations", &isolation.id, isolation)
}

pub fn begin(root: &Path, task_id: &str, paths: Vec<String>) -> RefactorResult<Isolation> {
    begin_with_mode(root, task_id, paths, false)
}

pub fn begin_branched(root: &Path, task_id: &str, paths: Vec<String>) -> RefactorResult<Isolation> {
    begin_with_mode(root, task_id, paths, true)
}

fn begin_with_mode(root: &Path, task_id: &str, paths: Vec<String>, branch_mode: bool) -> RefactorResult<Isolation> {
    let parent_branch = if branch_mode {
        if !refactor_git::text(root, &["status", "--porcelain", "--untracked-files=all"])?.is_empty() {
            return Err("自动 Worktree 合并需要干净的父工作区；未暂存、提交或覆盖已有改动，请由主任务直接处理".into());
        }
        refactor_git::text(root, &["symbolic-ref", "--quiet", "HEAD"])?
    } else { String::new() };
    if task_id.is_empty() || task_id.len() > 64 || paths.is_empty() || paths.len() > 32 {
        return Err("隔离任务需要标识和1–32个声明文件".into());
    }
    let mut unique = HashSet::new();
    for path in &paths {
        refactor_fs::checked_path(root, path)?;
        if !unique.insert(path.to_lowercase()) { return Err("隔离任务路径重复".into()); }
    }
    let git_root = PathBuf::from(refactor_git::text(root, &["rev-parse", "--show-toplevel"])?);
    if git_root.canonicalize().map_err(|error| error.to_string())? != root {
        return Err("写子任务工作区必须是Git仓库或Worktree根目录".into());
    }
    refactor_git::checked(root, &["rev-parse", "--verify", "HEAD"], None)?;
    let id = refactor_store::new_id("sub");
    let path = sibling_path(root, &id)?;
    let branch = branch_mode.then(|| format!("codeghost-task-{id}"));
    if path.exists() { return Err("候选Worktree路径已被占用".into()); }
    let mut isolation = Isolation { id, task_id: task_id.into(), root_identity: refactor_fs::workspace_identity(root)?,
        path: path.to_string_lossy().into_owned(), path_identity: String::new(), paths,
        baseline: BTreeMap::new(), baseline_tree: String::new(), status: "creating".into(), error: None, retained_patch: false,
        baseline_head: refactor_git::text(root, &["rev-parse", "HEAD"])? , created_at_ms: now_ms(), retained_branch: branch, branch_mode,
        parent_branch, integration_commit: None, integration_parent: None, integration_tree: None, reviewed_digest: None, candidate_commit: None };
    save(root, &isolation)?;
    let result = prepare_worktree(root, &path, &mut isolation);
    if let Err(error) = result {
        isolation.status = "failed".into();
        isolation.error = Some(error.clone());
        if path.exists() && !isolation.path_identity.is_empty() {
            if let Err(cleanup) = cleanup(root, &mut isolation) { isolation.error = Some(format!("{error}；清理失败：{cleanup}")); }
        }
        save(root, &isolation)?;
        return Err(isolation.error.unwrap_or(error));
    }
    isolation.status = "running".into();
    save(root, &isolation)?;
    crate::verification_worktree::register(root, &path, &isolation);
    Ok(isolation)
}

fn prepare_worktree(root: &Path, path: &Path, isolation: &mut Isolation) -> RefactorResult<()> {
    if let Some(branch) = &isolation.retained_branch {
        // 平坦、唯一分支避免名称层级冲突，不复用或覆盖用户分支。
        refactor_git::checked(root, &["worktree", "add", "-b", branch, "--no-checkout", &refactor_git::argument_path(path), "HEAD"], None)?;
    } else {
        refactor_git::checked(root, &["worktree", "add", "--detach", "--no-checkout", &refactor_git::argument_path(path), "HEAD"], None)?;
    }
    isolation.path_identity = refactor_fs::workspace_identity(path)?;
    save(root, isolation)?;
    let mut total = 0usize;
    let mut existing = Vec::new();
    let mut sources = relative_files(root)?;
    for relative in &isolation.paths {
        if !sources.contains(relative) { sources.push(relative.clone()); }
    }
    if sources.len() > MAX_WORKTREE_FILES { return Err("隔离工作区超过50000文件".into()); }
    for relative in sources {
        let Some(bytes) = refactor_fs::read_file(root, &relative)? else { continue; };
        total += bytes.len();
        if total > MAX_WORKTREE_BYTES { return Err("隔离工作区源码超过512MiB".into()); }
        refactor_fs::write_checked(path, &relative, Some(&bytes), "missing")?;
        isolation.baseline.insert(relative.clone(), refactor_fs::fingerprint(Some(&bytes)));
        existing.push(relative);
    }
    for relative in &isolation.paths {
        isolation.baseline.entry(relative.clone()).or_insert_with(|| "missing".into());
    }
    isolation.baseline_tree = refactor_git::stage_raw_files(path, &existing)?;
    if isolation.retained_branch.is_some() {
        let original_tree = refactor_git::text(root, &["rev-parse", "HEAD^{tree}"])?;
        if isolation.baseline_tree != original_tree { return Err("隔离快照不能完整保留父提交的文件和模式，未启动自动合并任务".into()); }
        isolation.baseline_head = commit_tree_snapshot(path, &isolation.baseline_tree, &isolation.baseline_head, &isolation.baseline_head, "保存子任务隔离基线")?;
        save(root, isolation)?;
    }
    Ok(())
}

fn commit_tree_snapshot(path: &Path, tree: &str, parent: &str, expected: &str, message: &str) -> RefactorResult<String> {
    let commit = refactor_git::text(path, &["-c", "user.name=CodeGhost", "-c", "user.email=agent@codeghost.invalid",
        "-c", "commit.gpgSign=false", "commit-tree", tree, "-p", parent, "-m", message])?;
    refactor_git::checked(path, &["update-ref", "HEAD", &commit, expected], None)?;
    Ok(commit)
}

/// 审查材料来自已核对写集的完整候选，不让模型自选或省略 Diff。
pub fn review_material(root: &Path, id: &str) -> RefactorResult<serde_json::Value> {
    let isolation: Isolation = refactor_store::load(root, "isolations", id)?;
    let (plan, patch, _) = candidate(root, &isolation)?;
    if patch.len() > 120_000 { return Err("候选超过独立审查容量；保留工作树，不能省略后合并".into()); }
    refactor_store::save(root, "isolations", &format!("{id}-patch"), &patch)?;
    let files: Vec<_> = plan.changes.iter().map(|change| serde_json::json!({ "path": change.path,
        "status": if change.content.is_none() && change.content_base64.is_none() { "deleted" } else if change.expected_hash == "missing" { "untracked" } else { "modified" },
        "staged": false, "unstaged": true })).collect();
    let (additions,deletions)=patch.counts();
    let digest = format!("{:x}", Sha256::digest(patch.content.as_bytes()));
    Ok(serde_json::json!({ "files": files, "skipped": [], "content": patch.content, "candidateDigest": digest, "additions": additions, "deletions": deletions }))
}

/// 集成后的实际父文件仍与候选一致才清理；未通过宿主复验时此入口不会调用。
pub fn complete_integration(root: &Path, id: &str) -> RefactorResult<IsolationReport> {
    let mut isolation: Isolation = refactor_store::load(root, "isolations", id)?;
    if isolation.status != "integrated" { return Err("候选尚未集成或已经收尾".into()); }
    let (plan, patch, _) = candidate(root, &isolation)?;
    if isolation.reviewed_digest.as_deref().is_some_and(|expected| expected != format!("{:x}", Sha256::digest(patch.content.as_bytes()))) {
        return Err("审查后的候选已变化，拒绝提交其他内容".into());
    }
    for change in &plan.changes {
        let actual = refactor_fs::read_file(root, &change.path)?;
        if refactor_fs::fingerprint(actual.as_deref()) != refactor_fs::fingerprint(change.after_bytes()?.as_deref()) {
            return Err("集成文件在验证后发生变化；保留候选和工作树".into());
        }
    }
    let integration_kind = if isolation.branch_mode && !plan.changes.is_empty() {
        merge_verified_candidate(root, &mut isolation, &plan)?;
        return Ok(IsolationReport { id: id.into(), status: "committed".into(), batch: None, patch: None, error: None,
            cleaned: false, integration_kind: Some("git-merge".into()) });
    } else { Some("patch".into()) };
    isolation.retained_patch = false;
    cleanup(root, &mut isolation)?;
    Ok(IsolationReport { id: id.into(), status: "merged".into(), batch: None, patch: None, error: None, cleaned: true, integration_kind })
}

fn merge_verified_candidate(root: &Path, isolation: &mut Isolation, plan: &BatchPlan) -> RefactorResult<()> {
    let branch = refactor_git::text(root, &["symbolic-ref", "--quiet", "HEAD"])?;
    if branch != isolation.parent_branch { return Err("父分支已变化，保留候选，拒绝更新其他分支".into()); }
    let parent = refactor_git::text(root, &["rev-parse", "HEAD"])?;
    let parent_tree = refactor_git::text(root, &["rev-parse", "HEAD^{tree}"])?;
    if refactor_git::text(root, &["write-tree"])? != parent_tree { return Err("父暂存区已变化，未覆盖已有暂存内容".into()); }
    let changed: HashSet<_> = plan.changes.iter().map(|change| change.path.as_str()).collect();
    let status = refactor_git::checked(root, &["-c", "status.renames=false", "status", "--porcelain", "-z", "--untracked-files=all"], None)?;
    for entry in status.split(|byte| *byte == 0).filter(|entry| !entry.is_empty()) {
        let path = std::str::from_utf8(entry.get(3..).ok_or("Git状态格式无效")?).map_err(|_| "Git路径不是UTF-8")?;
        if !changed.contains(path) { return Err("集成验证后还有声明范围外的文件变化，未提交用户内容".into()); }
    }
    let path = validate(root, isolation)?;
    let candidate_head = isolation.candidate_commit.clone().ok_or("候选缺少已固定的提交身份")?;
    if refactor_git::text(&path, &["rev-parse", "HEAD"])? != candidate_head { return Err("候选分支已被其他操作更新".into()); }
    let (_temporary, prepared_index, tree) = snapshot_tree(&path, &parent, &plan.changes)?;
    let commit = refactor_git::text(&path, &["-c", "user.name=CodeGhost", "-c", "user.email=agent@codeghost.invalid",
        "-c", "commit.gpgSign=false", "commit-tree", &tree, "-p", &parent, "-p", &candidate_head, "-m", "合并已审查并完成集成验证的子任务"])?;
    isolation.integration_commit = Some(commit.clone()); isolation.integration_parent = Some(parent.clone()); isolation.integration_tree = Some(tree.clone());
    isolation.status = "integration_commit_pending".into(); save(root, isolation)?;
    // 先耐久保存准确的新旧引用与树；进程中断后可只读核对，不能盲目再次合并。
    let index = checked_index_path(root, root)?;
    let source = prepared_index;
    if fs::metadata(&source).map_err(|error| error.to_string())?.len() > 32 * 1024 * 1024 { return Err("集成索引超过32MiB，未修改父索引".into()); }
    let prepared = fs::read(source).map_err(|error| error.to_string())?;
    let mut lock = IntegrationIndexLock::acquire(&index, &prepared)?;
    // 持有 Git 标准 index.lock 再复查，不能把检查和覆盖之间用户新暂存的内容写丢。
    refactor_git::checked(root, &["diff", "--cached", "--quiet", "--no-ext-diff", "--no-textconv", &parent, "--"], None)?;
    refactor_git::checked(root, &["update-ref", &branch, &commit, &parent], None)?;
    lock.install(&index)?;
    isolation.status = "integration_committed".into(); save(root, isolation)
}

fn checked_index_path(worktree: &Path, root: &Path) -> RefactorResult<PathBuf> {
    let text = refactor_git::text(worktree, &["rev-parse", "--git-path", "index"])?;
    let path = if Path::new(&text).is_absolute() { PathBuf::from(text) } else { worktree.join(text) };
    let path = path.canonicalize().map_err(|error| error.to_string())?;
    if !path.starts_with(root) { return Err("自动合并的 Git 索引必须位于已授权父仓库内".into()); }
    refactor_fs::workspace_identity(path.parent().ok_or("索引缺少目录")?)?;
    refactor_fs::open_checked(&path, false)?;
    Ok(path)
}

struct IntegrationIndexLock { path: PathBuf, file: Option<fs::File>, identity: String, installed: bool }
impl IntegrationIndexLock {
    fn acquire(index: &Path, bytes: &[u8]) -> RefactorResult<Self> {
        use std::io::Write;
        let path = index.with_file_name("index.lock");
        let file = fs::OpenOptions::new().write(true).create_new(true).open(&path).map_err(|_| "Git 索引正在被其他操作使用；未覆盖暂存区")?;
        let identity = refactor_fs::identity(&file)?.0;
        let mut lock = Self { path, file: Some(file), identity, installed: false };
        let file = lock.file.as_mut().ok_or("索引锁不可用")?;
        file.write_all(bytes).and_then(|_| file.sync_all()).map_err(|error| error.to_string())?;
        Ok(lock)
    }
    fn install(&mut self, index: &Path) -> RefactorResult<()> {
        drop(self.file.take());
        if refactor_fs::identity(&refactor_fs::open_checked(&self.path, false)?)?.0 != self.identity { return Err("集成索引锁身份变化".into()); }
        fs::rename(&self.path, index).map_err(|error| error.to_string())?;
        self.installed = true; Ok(())
    }
}
impl Drop for IntegrationIndexLock {
    fn drop(&mut self) {
        drop(self.file.take());
        if !self.installed && refactor_fs::open_checked(&self.path, false).and_then(|file| refactor_fs::identity(&file)).is_ok_and(|value| value.0 == self.identity) {
            let _ = fs::remove_file(&self.path);
        }
    }
}

/// 提交后的版本也通过宿主复验后，才允许删除候选工作树。
pub fn cleanup_integration(root: &Path, id: &str) -> RefactorResult<IsolationReport> {
    let mut isolation: Isolation = refactor_store::load(root, "isolations", id)?;
    if isolation.status != "integration_committed" { return Err("集成提交尚未确认，不能清理候选".into()); }
    if refactor_git::text(root, &["symbolic-ref", "--quiet", "HEAD"])? != isolation.parent_branch
        || Some(refactor_git::text(root, &["rev-parse", "HEAD"])?) != isolation.integration_commit
        || !refactor_git::text(root, &["status", "--porcelain", "--untracked-files=all"])?.is_empty() {
        return Err("提交后工作区或分支发生变化，保留候选等待核对".into());
    }
    isolation.retained_patch = false; cleanup(root, &mut isolation)?;
    Ok(IsolationReport { id: id.into(), status: "merged".into(), batch: None, patch: None, error: None, cleaned: true,
        integration_kind: Some("git-merge".into()) })
}

/// 仅回退本操作精确的新旧引用，不删除或重置文件；失败改动仍以未验证状态保留。
pub fn rollback_integration(root: &Path, id: &str) -> RefactorResult<serde_json::Value> {
    let mut isolation: Isolation = refactor_store::load(root, "isolations", id)?;
    let Some(new) = isolation.integration_commit.as_deref() else { return Ok(serde_json::json!({ "id": id, "status": "not_started", "filesPreserved": true })); };
    let old = isolation.integration_parent.as_deref().ok_or("集成提交缺少原始引用")?;
    if refactor_git::text(root, &["symbolic-ref", "--quiet", "HEAD"])? != isolation.parent_branch { return Err("当前分支不同，未回退其他分支".into()); }
    let current = refactor_git::text(root, &["rev-parse", "HEAD"])?;
    if current == new { refactor_git::checked(root, &["update-ref", &isolation.parent_branch, old, new], None)?; }
    else if current != old { return Err("分支已有其他提交，未覆盖并行结果".into()); }
    isolation.status = "integration_rolled_back".into(); save(root, &isolation)?;
    Ok(serde_json::json!({ "id": id, "status": "rolled_back", "filesPreserved": true }))
}

fn stage_integration_change(path: &Path, parent: &str, change: &FileChange, index: &Path) -> RefactorResult<()> {
    let Some(content) = change.after_bytes()? else {
        refactor_git::checked_index(path, &["update-index", "--force-remove", "--", &change.path], None, index)?;
        return Ok(());
    };
    let hash = String::from_utf8(refactor_git::checked(path, &["hash-object", "-w", "--no-filters", "--stdin"], Some(&content))?)
        .map_err(|_| "Git对象散列无效")?;
    let existing = refactor_git::text(path, &["ls-tree", parent, "--", &change.path])?;
    let mode = existing.split_whitespace().next().filter(|mode| matches!(*mode, "100644" | "100755")).unwrap_or("100644");
    let record = format!("{mode} {}\t{}\0", hash.trim(), change.path);
    refactor_git::checked_index(path, &["update-index", "-z", "--index-info"], Some(record.as_bytes()), index)?;
    Ok(())
}

fn snapshot_tree(path: &Path, baseline: &str, changes: &[FileChange]) -> RefactorResult<(tempfile::TempDir, PathBuf, String)> {
    let temporary = tempfile::tempdir().map_err(|error| error.to_string())?;
    let index = temporary.path().join("candidate-index");
    refactor_git::checked_index(path, &["read-tree", baseline], None, &index)?;
    for change in changes { stage_integration_change(path, baseline, change, &index)?; }
    let tree = String::from_utf8(refactor_git::checked_index(path, &["write-tree"], None, &index)?)
        .map_err(|_| "Git树身份不是UTF-8")?.trim().to_string();
    Ok((temporary, index, tree))
}

fn validate(root: &Path, isolation: &Isolation) -> RefactorResult<PathBuf> {
    if isolation.root_identity != refactor_fs::workspace_identity(root)? { return Err("父工作区身份变化".into()); }
    let path = sibling_path(root, &isolation.id)?;
    if path.to_string_lossy() != isolation.path || refactor_fs::workspace_identity(&path)? != isolation.path_identity {
        return Err("隔离工作区路径或身份不匹配，拒绝接管".into());
    }
    let registered = refactor_git::checked(root, &["worktree", "list", "--porcelain", "-z"], None)?;
    let expected = path.canonicalize().map_err(|error| error.to_string())?;
    let found = registered.split(|byte| *byte == 0).filter_map(|bytes| std::str::from_utf8(bytes).ok())
        .filter_map(|value| value.strip_prefix("worktree "))
        .any(|value| Path::new(value).canonicalize().is_ok_and(|candidate| candidate == expected));
    if !found { return Err("隔离目录不是本仓库登记的Worktree".into()); }
    if isolation.branch_mode {
        let expected = isolation.retained_branch.as_ref().ok_or("隔离分支身份缺失")?;
        let current = refactor_git::text(&path, &["symbolic-ref", "--quiet", "HEAD"])?;
        if current != format!("refs/heads/{expected}") { return Err("隔离分支身份变化，拒绝提交、集成或清理".into()); }
    }
    Ok(path)
}

fn cleanup(root: &Path, isolation: &mut Isolation) -> RefactorResult<()> {
    let path = validate(root, isolation)?;
    refactor_git::checked(root, &["worktree", "remove", "--force", &refactor_git::argument_path(&path)], None)?;
    if path.exists() { return Err("Git返回成功但Worktree目录仍存在".into()); }
    crate::verification_worktree::unregister(&path);
    isolation.status = "cleaned".into();
    save(root, isolation)
}

fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis() as u64
}

/// 预算依据来自实际 Git 历史与持久创建时间，不接受模型自报提交数。
pub fn inspect(root: &Path, id: &str) -> RefactorResult<serde_json::Value> {
    let isolation: Isolation = refactor_store::load(root, "isolations", id)?;
    let path = validate(root, &isolation)?;
    if isolation.baseline_head.is_empty() || isolation.created_at_ms == 0 { return Err("旧候选缺少预算基线，不能自动续跑".into()); }
    refactor_git::checked(&path, &["merge-base", "--is-ancestor", &isolation.baseline_head, "HEAD"], None)?;
    let range = format!("{}..HEAD", isolation.baseline_head);
    let commits = refactor_git::text(&path, &["rev-list", "--count", &range])?.parse::<usize>().map_err(|_| "提交计数无效")?;
    if isolation.status == "running" { crate::verification_worktree::register(root, &path, &isolation); }
    Ok(serde_json::json!({ "id": id, "commits": commits, "elapsedMs": now_ms().saturating_sub(isolation.created_at_ms) }))
}

/// 失败和超限保留完整候选；创建平坦分支便于从 Git 找回，不删除唯一工作成果。
pub fn retain(root: &Path, id: &str) -> RefactorResult<Isolation> {
    let mut isolation: Isolation = refactor_store::load(root, "isolations", id)?;
    let path = validate(root, &isolation)?;
    if isolation.status == "cleaned" { return Err("已清理候选不能重新保留".into()); }
    if isolation.retained_branch.is_none() {
        let branch = format!("codeghost-candidate-{}", isolation.id);
        refactor_git::checked(&path, &["branch", "--", &branch, "HEAD"], None)?;
        isolation.retained_branch = Some(branch);
    }
    if let Ok((_, patch, _)) = candidate(root, &isolation) {
        refactor_store::save(root, "isolations", &format!("{id}-patch"), &patch)?;
        isolation.retained_patch = !patch.is_empty();
    }
    isolation.status = "retained".into();
    save(root, &isolation)?;
    Ok(isolation)
}

#[path="candidate_patch.rs"] mod candidate_patch;
use candidate_patch::CandidatePatch;

fn candidate(root: &Path, isolation: &Isolation) -> RefactorResult<(BatchPlan, CandidatePatch, String)> {
    let path = validate(root, isolation)?;
    let mut observed = isolation.baseline.clone();
    for relative in relative_files(&path)? { observed.entry(relative).or_insert_with(|| "missing".into()); }
    let mut changes = Vec::new();
    for (relative, expected) in observed {
        let bytes = refactor_fs::read_file(&path, &relative)?;
        if refactor_fs::fingerprint(bytes.as_deref()) == expected { continue; }
        if !isolation.paths.contains(&relative) { return Err(format!("子任务修改了未授权文件：{relative}")); }
        changes.push(FileChange::from_bytes(relative,bytes,expected));
    }
    let (_temporary, _index, final_tree) = snapshot_tree(&path, &isolation.baseline_tree, &changes)?;
    let patch = refactor_git::checked(&path, &["diff", "--binary", "--no-ext-diff", "--no-textconv",
        &isolation.baseline_tree, &final_tree, "--"], None)?;
    let patch=candidate_patch::create(&path,root,&isolation.baseline_tree,&changes,patch)?;
    Ok((BatchPlan { id: refactor_store::new_id("subpatch"), label: format!("子任务 {} 的patch", isolation.task_id), changes }, patch, final_tree))
}

#[cfg(test)]
pub fn finish(root: &Path, id: &str, commit: bool) -> RefactorResult<IsolationReport> {
    finish_observed(root, id, commit, &mut |_| Ok(()))
}

pub fn finish_observed(root: &Path, id: &str, commit: bool,
    observer: &mut dyn FnMut(&batch_transaction::BatchProgress) -> RefactorResult<()>) -> RefactorResult<IsolationReport> {
    finish_with_policy(root, id, commit, false, None, observer)
}

#[cfg(test)]
pub fn finish_retaining_observed(root: &Path, id: &str,
    observer: &mut dyn FnMut(&batch_transaction::BatchProgress) -> RefactorResult<()>) -> RefactorResult<IsolationReport> {
    finish_with_policy(root, id, true, true, None, observer)
}

pub fn finish_reviewed_observed(root: &Path, id: &str, digest: &str,
    observer: &mut dyn FnMut(&batch_transaction::BatchProgress) -> RefactorResult<()>) -> RefactorResult<IsolationReport> {
    if digest.len() != 64 || !digest.bytes().all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase()) { return Err("缺少原生候选审查摘要".into()); }
    finish_with_policy(root, id, true, true, Some(digest), observer)
}

fn finish_with_policy(root: &Path, id: &str, commit: bool, retain_failed: bool, expected_digest: Option<&str>,
    observer: &mut dyn FnMut(&batch_transaction::BatchProgress) -> RefactorResult<()>) -> RefactorResult<IsolationReport> {
    let mut isolation: Isolation = refactor_store::load(root, "isolations", id)?;
    if isolation.id != id || !matches!(isolation.status.as_str(), "running" | "failed" | "creating") {
        return Err("隔离任务状态不可重复执行".into());
    }
    let mut report = IsolationReport { id: id.into(), status: "discarded".into(), batch: None, patch: None, error: None, cleaned: false, integration_kind: None };
    if !commit {
        match candidate(root, &isolation) {
            Ok((_, patch, _)) => {
                if !patch.is_empty() {
                    refactor_store::save(root, "isolations", &format!("{id}-patch"), &patch)?;
                    isolation.retained_patch = true; report.patch = Some(patch.content);
                }
            }
            Err(error) => {
                isolation.status = "failed".into(); isolation.error = Some(error.clone()); save(root, &isolation)?;
                return Ok(IsolationReport { status: "failed".into(), error: Some(format!("候选归档或清理未完成，保留Worktree供恢复：{error}")), ..report });
            }
        }
    }
    if commit {
        if isolation.branch_mode && refactor_git::text(root, &["symbolic-ref", "--quiet", "HEAD"])? != isolation.parent_branch {
            return Err("父分支已变化，未应用候选".into());
        }
        match candidate(root, &isolation).and_then(|(plan, patch, tree)| {
            let digest = format!("{:x}", Sha256::digest(patch.content.as_bytes()));
            if expected_digest.is_some_and(|expected| expected != digest) { return Err("审查后的候选已变化，未回带其他内容".into()); }
            if retain_failed { isolation.reviewed_digest = Some(digest); }
            refactor_store::save(root, "isolations", &format!("{id}-patch"), &patch)?;
            isolation.retained_patch = !patch.is_empty();
            if retain_failed && isolation.retained_branch.is_some() {
                let path = validate(root, &isolation)?;
                let parent = refactor_git::text(&path, &["rev-parse", "HEAD"])?;
                // 只合并最终审查的树，中间试验提交留在本地 reflog，不能随主分支发布隐藏历史。
                isolation.candidate_commit = Some(commit_tree_snapshot(&path, &tree, &isolation.baseline_head, &parent, "保存已审查子任务候选")?);
            }
            if !patch.is_empty() { refactor_git::checked(root, &["apply", "--check", "--whitespace=nowarn", "-"], Some(patch.as_bytes()))?; }
            let batch = if plan.changes.is_empty() { None } else { Some(batch_transaction::execute(root, plan, observer)?) };
            Ok((batch, patch))
        }) {
            Ok((batch, patch)) => {
                report.status = if batch.as_ref().is_none_or(|result| result.status == "committed") { "merged" } else { "failed" }.into();
                report.batch = batch;
                report.patch = Some(patch.content);
            }
            Err(error) => {
                report.status = if error.contains("冲突") || error.contains("过期") || error.contains("patch") { "conflict" } else { "failed" }.into();
                report.error = Some(error);
            }
        }
    }
    if report.status == "merged" { isolation.retained_patch = false; }
    if retain_failed && report.status == "merged" {
        isolation.status = "integrated".into(); isolation.retained_patch = report.patch.as_ref().is_some_and(|patch| !patch.is_empty());
        save(root, &isolation)?;
        report.status = "integrated".into();
        return Ok(report);
    }
    if retain_failed && report.status != "merged" {
        isolation.status = "failed".into(); isolation.error = report.error.clone(); save(root, &isolation)?;
        retain(root, id)?;
        return Ok(report);
    }
    isolation.error = report.error.clone();
    match cleanup(root, &mut isolation) {
        Ok(()) => report.cleaned = true,
        Err(error) => {
            isolation.status = "cleanup_required".into();
            report.error = Some(format!("{}；隔离清理未完成：{error}", report.error.unwrap_or_default()));
            isolation.error = report.error.clone();
            save(root, &isolation)?;
        }
    }
    Ok(report)
}

pub fn list(root: &Path) -> RefactorResult<Vec<Isolation>> {
    let mut result = Vec::new();
    for id in refactor_store::list_ids(root, "isolations")? {
        if id.ends_with("-patch") { continue; }
        let isolation: Isolation = refactor_store::load(root, "isolations", &id)?;
        if isolation.root_identity != refactor_fs::workspace_identity(root)? { return Err("遗留Worktree记录身份不匹配".into()); }
        if isolation.status != "cleaned" || isolation.retained_patch { result.push(isolation); }
    }
    Ok(result)
}

pub fn read_retained_patch(root: &Path, id: &str) -> RefactorResult<String> {
    let isolation: Isolation = refactor_store::load(root, "isolations", id)?;
    if isolation.root_identity != refactor_fs::workspace_identity(root)? || !isolation.retained_patch { return Err("此项目没有该候选的已归档补丁".into()); }
    candidate_patch::retained(refactor_store::load(root, "isolations", &format!("{id}-patch"))?)
}

pub fn cleanup_confirmed(root: &Path, id: &str, expected_identity: &str) -> RefactorResult<()> {
    let mut isolation: Isolation = refactor_store::load(root, "isolations", id)?;
    if isolation.path_identity != expected_identity { return Err("清理确认已过期".into()); }
    cleanup(root, &mut isolation)
}

#[cfg(test)]
#[path = "subagent_worktree_tests.rs"]
mod tests;
