use ignore::WalkBuilder;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::fs::{self, File};
use std::io::Read;
use std::path::{Component, Path};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

#[derive(Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum WorkspaceChangeKind { File, Removed, Other, Unknown }

#[derive(Debug, Serialize, Deserialize)]
pub struct WorkspaceChangeEntry {
    pub path: String,
    pub kind: WorkspaceChangeKind,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct WorkspaceChanges {
    #[serde(default)]
    pub verification_invalidated: bool,
    pub paths: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub entries: Option<Vec<WorkspaceChangeEntry>>,
    pub total: usize,
    pub complete: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub code_version: Option<WorkspaceCodeVersion>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

pub struct WorkspaceSnapshot {
    mutation_revision: Option<String>,
    environment_fingerprint: String,
    files: BTreeMap<String, String>,
    reason: Option<String>,
    workspace: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceCodeVersion {
    #[serde(default)]
    pub branch_unverified: bool,
    pub mutation_revision: String,
    pub runtime_id: String,
    pub environment_fingerprint: String,
    pub fingerprint: String,
    pub files: usize,
    pub scope: String,
    pub captured_at: u64,
}

struct Limits {
    files: usize,
    bytes: u64,
    time: Duration,
}

impl WorkspaceSnapshot {
    pub fn capture(root: &Path) -> Self {
        Self::capture_cancellable(root, &AtomicBool::new(false))
    }

    pub fn capture_cancellable(root: &Path, cancelled: &AtomicBool) -> Self {
        Self::capture_with_options(root, Limits {
            files: 20_000, bytes: 256 * 1024 * 1024, time: Duration::from_secs(10),
        }, cancelled)
    }

    #[cfg(test)]
    fn capture_with_limits(root: &Path, limits: Limits) -> Self {
        Self::capture_with_options(root, limits, &AtomicBool::new(false))
    }

    fn capture_with_options(root: &Path, limits: Limits, cancelled: &AtomicBool) -> Self {
        let mut snapshot = Self { mutation_revision:crate::verification_watch::stamp(root).ok(), environment_fingerprint: crate::verification_environment::fingerprint(),
            files: BTreeMap::new(), reason: None, workspace: root.to_string_lossy().into_owned() };
        let started = Instant::now();
        let mut remaining = limits.bytes;
        let mut builder = WalkBuilder::new(root);
        builder.hidden(false).follow_links(false).parents(false)
            .git_ignore(true).git_global(false).git_exclude(true).require_git(false)
            .filter_entry(|entry| entry.depth() == 0 || !entry.file_type().is_some_and(|kind| kind.is_dir())
                || !matches!(entry.file_name().to_str(),
                Some(".git" | "node_modules" | "target" | "dist" | "build" | "coverage"
                    | ".next" | ".cache" | "__pycache__" | "venv" | ".venv" | ".dgb-local")));
        let outcome = (|| -> Result<(), String> {
            for entry in builder.build() {
                if cancelled.load(Ordering::Acquire) { return Err("工作区文件检测已取消".into()); }
                if started.elapsed() >= limits.time { return Err("工作区文件检测达到时间上限".into()); }
                let entry = entry.map_err(|_| "无法完整遍历工作区".to_string())?;
                if entry.depth() == 0 || entry.file_type().is_some_and(|kind| kind.is_dir()) { continue; }
                if snapshot.files.len() >= limits.files { return Err("工作区文件检测达到文件数上限".into()); }
                let path = entry.path();
                let relative = path.strip_prefix(root).map_err(|_| "文件不属于任务工作区")?
                    .to_str().ok_or("文件名无法表示为 UTF-8")?.replace('\\', "/");
                let metadata = fs::symlink_metadata(path).map_err(|_| "无法读取工作区文件信息")?;
                let fingerprint = if metadata.file_type().is_symlink() {
                    // Record the link itself without reading a target outside the workspace.
                    format!("link:{}", fs::read_link(path).map_err(|_| "无法读取符号链接")?.display())
                } else if metadata.is_file() {
                    if metadata.len() > remaining { return Err("工作区文件检测达到读取量上限".into()); }
                    let resolved = path.canonicalize().map_err(|_| "工作区文件在检测期间发生变化")?;
                    if !resolved.starts_with(root) { return Err("检测文件指向工作区外".into()); }
                    let mut file = File::open(path).map_err(|_| "无法读取工作区文件")?;
                    let mut hash = Sha256::new();
                    let mut buffer = [0_u8; 64 * 1024];
                    let mut size = 0;
                    loop {
                        if cancelled.load(Ordering::Acquire) { return Err("工作区文件检测已取消".into()); }
                        if started.elapsed() >= limits.time { return Err("工作区文件检测达到时间上限".into()); }
                        let count = file.read(&mut buffer).map_err(|_| "无法完整读取工作区文件")?;
                        if count == 0 { break; }
                        if count as u64 > remaining { return Err("工作区文件检测达到读取量上限".into()); }
                        remaining -= count as u64;
                        size += count as u64;
                        hash.update(&buffer[..count]);
                    }
                    let after = fs::symlink_metadata(path).map_err(|_| "工作区文件在检测期间发生变化")?;
                    if !after.is_file() || size != metadata.len() || after.len() != metadata.len()
                        || after.modified().ok() != metadata.modified().ok() {
                        return Err("工作区文件在检测期间发生变化".into());
                    }
                    format!("sha256:{:x}", hash.finalize())
                } else {
                    return Err("工作区包含无法检测的特殊文件".into());
                };
                snapshot.files.insert(relative, fingerprint);
            }
            Ok(())
        })();
        snapshot.reason = outcome.err();
        snapshot
    }

    pub fn changes(self, root: &Path) -> WorkspaceChanges {
        let after = Self::capture(root);
        let mut result = self.compare(after);
        if result.complete {
            result.entries = Some(result.paths.iter().map(|path| WorkspaceChangeEntry {
                path: path.clone(), kind: observed_kind(root, path),
            }).collect());
        }
        result
    }

    pub fn code_version(&self) -> Option<WorkspaceCodeVersion> {
        if self.reason.is_some() || self.mutation_revision.is_none()
            || crate::verification_watch::stamp(Path::new(&self.workspace)).ok()!=self.mutation_revision { return None; }
        let mut hash = Sha256::new();
        for value in std::iter::once(self.workspace.as_str()).chain(self.files.iter().flat_map(|(path, digest)| [path.as_str(), digest.as_str()])) {
            hash.update((value.len() as u64).to_le_bytes());
            hash.update(value.as_bytes());
        }
        Some(WorkspaceCodeVersion { mutation_revision:self.mutation_revision.clone()?,runtime_id: crate::verification_environment::runtime_id().into(),
            branch_unverified: self.files.contains_key(".git") || Path::new(&self.workspace).join(".git").is_file(),
            environment_fingerprint: self.environment_fingerprint.clone(),
            fingerprint: format!("{:x}", hash.finalize()), files: self.files.len(),
            scope: "non-ignored-workspace".into(), captured_at: std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis() as u64 })
    }

    fn compare(self, after: Self) -> WorkspaceChanges {
        let mutation_observed=self.mutation_revision.is_none() || self.mutation_revision!=after.mutation_revision;
        // An absent entry in a partial scan is unknown, not an added/deleted file.
        let mut paths: Vec<_> = self.files.keys().chain(after.files.keys())
            .filter(|path| match (self.files.get(*path), after.files.get(*path)) {
                (Some(before), Some(current)) => before != current,
                (Some(_), None) => after.reason.is_none(),
                (None, Some(_)) => self.reason.is_none(),
                _ => false,
            }).cloned().collect();
        paths.sort();
        paths.dedup();
        let total = paths.len();
        paths.truncate(64);
        let environment_changed = self.environment_fingerprint != after.environment_fingerprint;
        let code_version = if paths.is_empty() && self.reason.is_none() && !environment_changed && !mutation_observed { after.code_version() } else { None };
        let verification_invalidated=environment_changed||mutation_observed;
        let reason = self.reason.map(|reason| format!("命令前：{reason}"))
            .or_else(|| after.reason.map(|reason| format!("命令后：{reason}")));
        WorkspaceChanges { paths, entries: None, total, complete: reason.is_none(), reason, code_version,verification_invalidated }
    }
}

fn observed_kind(root: &Path, relative: &str) -> WorkspaceChangeKind {
    let mut current = root.to_path_buf();
    let mut components = Path::new(relative).components().peekable();
    while let Some(component) = components.next() {
        let Component::Normal(part) = component else { return WorkspaceChangeKind::Unknown };
        current.push(part);
        match fs::symlink_metadata(&current) {
            Ok(metadata) => {
                #[cfg(windows)]
                {
                    use std::os::windows::fs::MetadataExt;
                    if metadata.file_attributes() & 0x400 != 0 { return WorkspaceChangeKind::Other; }
                }
                if metadata.file_type().is_symlink() { return WorkspaceChangeKind::Other; }
                if components.peek().is_some() {
                    if !metadata.is_dir() { return WorkspaceChangeKind::Other; }
                } else {
                    return if metadata.is_file() { WorkspaceChangeKind::File } else { WorkspaceChangeKind::Other };
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return WorkspaceChangeKind::Removed,
            Err(_) => return WorkspaceChangeKind::Unknown,
        }
    }
    WorkspaceChangeKind::Unknown
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn evidence_output_does_not_use_scan_budget_without_a_gitignore() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        fs::create_dir(root.join(".dgb-local")).unwrap();
        fs::write(root.join(".dgb-local/report.json"), "evidence").unwrap();
        fs::write(root.join("source.ts"), "source").unwrap();
        let snapshot = WorkspaceSnapshot::capture_with_limits(&root,
            Limits { files: 1, bytes: 6, time: Duration::from_secs(2) });
        assert!(snapshot.reason.is_none(), "{:?}", snapshot.reason);
        assert_eq!(snapshot.files.len(), 1);
        assert!(snapshot.files.contains_key("source.ts"));
    }

    #[test]
    fn cancelled_initial_scan_is_incomplete_and_does_not_claim_new_files() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        fs::write(root.join("file.txt"), "before").unwrap();
        let before = WorkspaceSnapshot::capture_cancellable(&root, &AtomicBool::new(true));
        assert!(before.reason.as_ref().unwrap().contains("已取消"));
        let changes = before.changes(&root);
        assert!(!changes.complete);
        assert!(changes.paths.is_empty());
    }

    #[test]
    fn detects_same_size_edits_creation_deletion_and_rename() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        fs::write(root.join("edit.js"), "old").unwrap();
        fs::write(root.join("remove.js"), "delete").unwrap();
        fs::write(root.join("rename.js"), "rename").unwrap();
        let before = WorkspaceSnapshot::capture(&root);
        fs::write(root.join("edit.js"), "new").unwrap();
        fs::remove_file(root.join("remove.js")).unwrap();
        fs::rename(root.join("rename.js"), root.join("renamed.js")).unwrap();
        fs::write(root.join("new.js"), "new").unwrap();
        let changes = before.changes(&root);
        assert!(changes.complete, "{:?}", changes.reason);
        assert_eq!(changes.paths, ["edit.js", "new.js", "remove.js", "rename.js", "renamed.js"]);
        assert_eq!(changes.total, 5);
        let entries = changes.entries.unwrap();
        assert_eq!(entries.iter().map(|entry| (entry.path.as_str(), &entry.kind)).collect::<Vec<_>>(), vec![
            ("edit.js", &WorkspaceChangeKind::File), ("new.js", &WorkspaceChangeKind::File),
            ("remove.js", &WorkspaceChangeKind::Removed), ("rename.js", &WorkspaceChangeKind::Removed),
            ("renamed.js", &WorkspaceChangeKind::File),
        ]);
    }

    #[test]
    fn ignores_generated_files_but_observes_hidden_config_and_identical_rewrites() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        fs::write(root.join(".gitignore"), "generated/\n").unwrap();
        fs::write(root.join(".config.json"), "{}").unwrap();
        fs::write(root.join("build"), "script").unwrap();
        fs::write(root.join("source.js"), "same").unwrap();
        let before = WorkspaceSnapshot::capture(&root);
        for name in ["node_modules", "dist", "generated"] {
            fs::create_dir(root.join(name)).unwrap();
            fs::write(root.join(name).join("output.js"), "output").unwrap();
        }
        fs::write(root.join("source.js"), "same").unwrap();
        let unchanged = before.changes(&root);
        assert!(unchanged.complete);
        assert_eq!(unchanged.total, 0);
        let before = WorkspaceSnapshot::capture(&root);
        fs::write(root.join(".config.json"), "[]").unwrap();
        fs::write(root.join("build"), "update").unwrap();
        assert_eq!(before.changes(&root).paths, [".config.json", "build"]);
    }

    #[test]
    fn scan_limits_and_missing_root_never_claim_a_complete_comparison() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        fs::write(root.join("large.txt"), "12345678").unwrap();
        for (files, bytes, time) in [(0, 100, Duration::from_secs(2)), (2, 4, Duration::from_secs(2)), (2, 100, Duration::ZERO)] {
            let partial = WorkspaceSnapshot::capture_with_limits(&root, Limits { files, bytes, time });
            let changes = partial.changes(&root);
            assert!(!changes.complete);
            assert!(changes.reason.is_some());
        }
        assert!(!WorkspaceSnapshot::capture(&root).changes(&root.join("missing")).complete);
    }

    #[test]
    fn reports_total_changes_when_path_list_is_bounded() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let before = WorkspaceSnapshot::capture(&root);
        for index in 0..70 { fs::write(root.join(format!("{index}.js")), "new").unwrap(); }
        let changes = before.changes(&root);
        assert!(changes.complete);
        assert_eq!(changes.total, 70);
        assert_eq!(changes.paths.len(), 64);
        assert_eq!(changes.entries.as_ref().unwrap().len(), 64);
        assert!(changes.entries.unwrap().iter().all(|entry| entry.kind == WorkspaceChangeKind::File));
    }

    #[test]
    fn file_replaced_by_directory_is_not_an_openable_file() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        fs::write(root.join("result.js"), "old").unwrap();
        let before = WorkspaceSnapshot::capture(&root);
        fs::remove_file(root.join("result.js")).unwrap();
        fs::create_dir(root.join("result.js")).unwrap();
        let changes = before.changes(&root);
        assert!(changes.complete);
        assert_eq!(changes.entries.unwrap()[0].kind, WorkspaceChangeKind::Other);
        assert_eq!(observed_kind(&root, "../outside.js"), WorkspaceChangeKind::Unknown);
    }

    #[cfg(windows)]
    #[test]
    fn junctions_and_paths_under_replaced_parents_are_not_openable_files() {
        let dir = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        fs::create_dir(root.join("parent")).unwrap();
        fs::write(root.join("parent/result.js"), "old").unwrap();
        fs::write(outside.path().join("result.js"), "outside").unwrap();
        let before = WorkspaceSnapshot::capture(&root);
        fs::remove_dir_all(root.join("parent")).unwrap();
        let link = dir.path().join("parent");
        let status = std::process::Command::new("cmd").args(["/d", "/c", "mklink", "/J"])
            .arg(&link).arg(outside.path()).output().unwrap();
        assert!(status.status.success(), "无法创建测试目录联接");
        let changes = before.changes(&root);
        assert!(changes.entries.unwrap().iter().all(|entry| entry.kind != WorkspaceChangeKind::File));
        assert_eq!(observed_kind(&root, "parent/result.js"), WorkspaceChangeKind::Other);
        fs::remove_dir(link).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn symlinks_and_paths_under_replaced_parents_are_not_openable_files() {
        use std::os::unix::fs::symlink;
        let dir = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        fs::write(outside.path().join("result.js"), "outside").unwrap();
        fs::create_dir(root.join("parent")).unwrap();
        fs::write(root.join("parent/result.js"), "old").unwrap();
        let before = WorkspaceSnapshot::capture(&root);
        fs::remove_dir_all(root.join("parent")).unwrap();
        symlink(outside.path(), root.join("parent")).unwrap();
        symlink(outside.path().join("result.js"), root.join("link.js")).unwrap();
        let changes = before.changes(&root);
        assert!(changes.complete);
        assert!(changes.entries.unwrap().iter().all(|entry| entry.kind != WorkspaceChangeKind::File));
        assert_eq!(observed_kind(&root, "parent/result.js"), WorkspaceChangeKind::Other);
    }

    #[test]
    fn typed_entries_are_optional_for_old_reports_and_incomplete_scans() {
        let old: WorkspaceChanges = serde_json::from_str(r#"{"paths":["old.js"],"total":1,"complete":true}"#).unwrap();
        assert!(old.entries.is_none());
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        fs::write(root.join("file.js"), "old").unwrap();
        let before = WorkspaceSnapshot::capture_with_limits(&root, Limits { files: 0, bytes: 100, time: Duration::from_secs(2) });
        assert!(before.changes(&root).entries.is_none());
    }

    #[test]
    fn partial_scans_report_only_observed_changes() {
        let snapshot = |entries: &[(&str, &str)], partial| WorkspaceSnapshot {
            mutation_revision:Some("fixture-revision".into()),environment_fingerprint:"fixture-environment".into(),
            workspace: "fixture".into(),
            files: entries.iter().map(|(name, value)| (name.to_string(), value.to_string())).collect(),
            reason: if partial { Some("limit".into()) } else { None },
        };
        let changes = snapshot(&[("a", "before"), ("unknown", "x")], true)
            .compare(snapshot(&[("a", "after"), ("other", "y")], true));
        assert_eq!(changes.paths, ["a"]);
        assert!(!changes.complete);
        let changes = snapshot(&[("a", "before"), ("deleted", "x")], true)
            .compare(snapshot(&[("a", "before")], false));
        assert_eq!(changes.paths, ["deleted"]);
    }
}
