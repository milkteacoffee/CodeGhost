//! Shared observation stamps include dependency edits even when content scans omit them.
#[cfg(not(windows))]
use notify::{RecommendedWatcher,RecursiveMode,Watcher};
use std::{collections::BTreeMap,path::{Component,Path,PathBuf},sync::{Arc,Mutex,OnceLock,atomic::{AtomicBool,AtomicU64,Ordering}}};
use sha2::{Digest,Sha256};
#[cfg(windows)]
#[path = "verification_watch_windows.rs"]
mod windows;
#[cfg(windows)]
type VerificationWatcher = windows::ContentWatcher;
#[cfg(not(windows))]
type VerificationWatcher = RecommendedWatcher;
struct Observation { _watcher:VerificationWatcher, identity:[u8;32], revision:Arc<AtomicU64>, failed:Arc<AtomicBool> }
static WATCHES:OnceLock<Mutex<BTreeMap<PathBuf,Observation>>>=OnceLock::new();
fn relevant(root:&Path,path:&Path)->bool{
    let Ok(relative)=path.strip_prefix(root) else{return true};
    let mut parts = relative.components().peekable();
    while let Some(part) = parts.next() {
        let Component::Normal(name) = part else { continue };
        if name.eq_ignore_ascii_case(".git") {
            let Some(entry) = parts.next() else { return true };
            let entry = entry.as_os_str();
            return entry.eq_ignore_ascii_case("HEAD") || entry.eq_ignore_ascii_case("packed-refs")
                || entry.eq_ignore_ascii_case("refs") && parts.next().is_none_or(|kind|
                    kind.as_os_str().eq_ignore_ascii_case("heads"));
        }
        if matches!(name.to_str(), Some("target"|"dist"|"build"|"coverage"|".cache"|".next"|"__pycache__")) {
            return false;
        }
        // 仅排除证据目录；同名普通文件、删除后类型未知的路径继续保守失效。
        if name == ".dgb-local" && (parts.peek().is_some() || path.is_dir()) { return false; }
    }
    true
}

// Notifications can arrive after a version request. Bind HEAD synchronously
// even when two branches point to the same commit.
fn branch_stamp(root: &Path) -> Result<([u8; 32], bool), String> {
    use crate::refactor_fs::{is_link, open_checked};
    use std::{fs, io::{ErrorKind, Read}};
    let git = root.join(".git");
    let meta = match fs::symlink_metadata(&git) {
        Err(err) if err.kind() == ErrorKind::NotFound => return Ok(([0; 32], false)),
        Err(_) => return Err("无法核对 Git 目录".into()),
        Ok(meta) => meta,
    };
    if is_link(&meta) { return Err("无法核对链接的 Git 目录".into()); }
    // A gitfile may point outside the grant. Bind only its own bytes.
    let path = if meta.is_dir() { git.join("HEAD") } else { git };
    let file_meta = fs::symlink_metadata(&path).map_err(|_| "无法核对 Git 分支")?;
    if !file_meta.is_file() || is_link(&file_meta) || file_meta.len() > 4096 {
        return Err("Git 分支记录无效".into());
    }
    let mut data = Vec::new();
    open_checked(&path, false)?.take(4097).read_to_end(&mut data).map_err(|_| "无法读取 Git 分支记录")?;
    if data.is_empty() || data.len() as u64 != file_meta.len() { return Err("Git 分支记录不完整".into()); }
    let mut hash = Sha256::new();
    hash.update([meta.is_dir() as u8]);
    hash.update(&data);
    let mut unverified = !meta.is_dir();
    if unverified {
        if let Some(binding) = crate::verification_worktree::stamp(root, &data) {
            hash.update(binding);
            unverified = false;
        }
    }
    Ok((hash.finalize().into(), unverified))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn equal_tree_branch_switch_expires_snapshot_without_waiting_for_events() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let git = |args: &[&str]| {
            let output = std::process::Command::new("git").current_dir(&root)
                .args(["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
                    "-c", "commit.gpgSign=false", "-c", "core.hooksPath=.no-hooks"])
                .args(args).output().unwrap();
            assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
            output.stdout
        };
        git(&["init", "-b", "first"]);
        git(&["commit", "--allow-empty", "-m", "fixture"]);
        git(&["branch", "second"]);
        let before = branch_stamp(&root).unwrap();
        let snapshot = crate::workspace_changes::WorkspaceSnapshot::capture(&root);
        assert!(snapshot.code_version().is_some());
        let head = git(&["rev-parse", "HEAD"]);
        git(&["switch", "second"]);
        assert_ne!(branch_stamp(&root).unwrap(), before);
        assert_eq!(git(&["rev-parse", "HEAD"]), head);
        assert!(snapshot.code_version().is_none());
        let result = snapshot.changes(&root);
        assert!(result.verification_invalidated && result.code_version.is_none());
        assert_eq!(result.total, 0);
    }

    #[test]
    fn gitfile_does_not_authorize_external_metadata_and_oversize_head_is_rejected() {
        use std::fs;
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let git = root.join(".git");
        fs::write(&git, "gitdir: ../outside\n").unwrap();
        let snapshot = crate::workspace_changes::WorkspaceSnapshot::capture(&root);
        assert!(snapshot.code_version().unwrap().branch_unverified);
        fs::write(&git, "gitdir: ../another\n").unwrap();
        assert!(snapshot.code_version().is_none());
        fs::remove_file(&git).unwrap();
        fs::create_dir(&git).unwrap();
        fs::write(git.join("HEAD"), vec![b'a'; 4097]).unwrap();
        assert!(stamp(&root).is_err());
    }

    #[test]
    fn branch_events_invalidate_checks_but_index_refreshes_do_not() {
        let root = Path::new("workspace");
        for path in [".git/HEAD", ".git/refs/heads/main", ".git/packed-refs", ".git", "nested/.git/HEAD"] {
            assert!(relevant(root, &root.join(path)), "{path}");
        }
        for path in [".git/index", ".git/index.lock", ".git/objects/ab/cd", ".git/HEAD.lock"] {
            assert!(!relevant(root, &root.join(path)), "{path}");
        }
    }

    #[test]
    fn local_test_evidence_does_not_invalidate_source_but_dependencies_do() {
        let root = Path::new("workspace");
        assert!(!relevant(root, &root.join(".dgb-local/check/report.json")));
        assert!(!relevant(root, &root.join("app/.dgb-local/check/report.json")));
        assert!(relevant(root, &root.join("src/main.ts")));
        assert!(relevant(root, &root.join("node_modules/dependency/index.js")));
        assert!(relevant(root, &root.join("package-lock.json")));
        assert!(relevant(root, &root.join(".codeghost/rules.md")));
        assert!(relevant(root, &root.join(".dgb-local.ts")));
        assert!(relevant(root, &root.join(".dgb-local")));
    }
}
pub fn stamp(root:&Path)->Result<String,String>{
    stamp_with_branch(root).map(|(stamp, _)| stamp)
}

pub fn stamp_with_branch(root:&Path)->Result<(String, bool),String>{
    let mut watches=WATCHES.get_or_init(||Mutex::new(BTreeMap::new())).lock().map_err(|_|"验证监听不可用")?;
    if watches.get(root).is_some_and(|v|v.failed.load(Ordering::SeqCst)){watches.remove(root);return Err("验证监听失效，不能沿用证据".into());}
    if !watches.contains_key(root){
        if watches.len()>=32{if let Some(key)=watches.keys().next().cloned(){watches.remove(&key);}}
        let revision=Arc::new(AtomicU64::new(1));let changed=revision.clone();
        let failed=Arc::new(AtomicBool::new(false));let errors=failed.clone();let path=root.to_owned();
        #[cfg(windows)]
        let watcher = windows::ContentWatcher::new(&path, changed, errors)?;
        #[cfg(not(windows))]
        let watcher = {
        let mut watcher=notify::recommended_watcher(move|event:notify::Result<notify::Event>|{
            match event{Ok(e)=>{if !e.kind.is_access()&&e.paths.iter().any(|p|relevant(&path,p)){changed.fetch_add(1,Ordering::SeqCst);}},Err(_)=>{errors.store(true,Ordering::SeqCst);}}
        }).map_err(|_|"无法监听验证文件活动")?;
        watcher.watch(root,RecursiveMode::Recursive).map_err(|_|"无法建立验证监听")?;
        watcher
        };
        let mut identity=[0;32];getrandom::fill(&mut identity).map_err(|_|"无法生成验证监听身份")?;
        watches.insert(root.to_owned(),Observation{_watcher:watcher,identity,revision,failed});
    }
    let current=watches.get(root).ok_or("验证监听不可用")?;
    let identity = current.identity;
    let revision = current.revision.clone();
    let failed = current.failed.clone();
    drop(watches);
    let mut hash = Sha256::new();
    hash.update(identity);
    let (branch, unverified) = branch_stamp(root)?;
    hash.update(branch);
    if failed.load(Ordering::SeqCst) { return Err("验证监听失效，不能沿用证据".into()); }
    hash.update(revision.load(Ordering::SeqCst).to_le_bytes());
    Ok((format!("{:x}",hash.finalize()), unverified))
}
