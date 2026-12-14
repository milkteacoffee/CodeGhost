//! Only a host-created or re-inspected isolation may bind sibling Git metadata.
use crate::{refactor_fs::{open_checked, workspace_identity}, refactor_git::argument_path};
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, io::Read, path::{Path, PathBuf}, sync::{Mutex, OnceLock}};

#[derive(Clone)]
struct Binding {
    parent: PathBuf,
    parent_id: String,
    child_id: String,
    admin: PathBuf,
    admin_id: String,
    branch: Option<String>,
}

static ACTIVE: OnceLock<Mutex<BTreeMap<PathBuf, Binding>>> = OnceLock::new();

fn line(file: &Path) -> Option<String> {
    let meta = std::fs::symlink_metadata(file).ok()?;
    if !meta.is_file() || meta.len() > 4096 { return None; }
    let mut raw = String::new();
    open_checked(file, false).ok()?.take(4097).read_to_string(&mut raw).ok()?;
    if raw.len() as u64 != meta.len() { return None; }
    Some(raw.trim_end_matches(['\r','\n']).to_owned())
}

fn matches_path(text: &str, expected: &Path) -> bool {
    Path::new(text) == Path::new(&argument_path(expected))
}

fn observe(child: &Path, pointer: &[u8], binding: &Binding) -> Option<[u8; 32]> {
    let target = std::str::from_utf8(pointer).ok()?.trim_end_matches(['\r','\n']).strip_prefix("gitdir: ")?;
    if !matches_path(target, &binding.admin)
        || workspace_identity(child).ok()? != binding.child_id
        || workspace_identity(&binding.parent).ok()? != binding.parent_id
        || workspace_identity(&binding.admin).ok()? != binding.admin_id
        || !matches_path(&line(&binding.admin.join("gitdir"))?, &child.join(".git"))
        || line(&binding.admin.join("commondir"))? != "../.." { return None; }
    let head_file = binding.admin.join("HEAD");
    let head = line(&head_file)?;
    let revision = if let Some(name) = &binding.branch {
        if head != format!("ref: refs/heads/{name}") { return None; }
        let heads = binding.parent.join(".git/refs/heads");
        workspace_identity(&heads).ok()?;
        line(&heads.join(name))?
    } else { head.clone() };
    if !matches!(revision.len(), 40 | 64) || !revision.bytes().all(|b| b.is_ascii_hexdigit()) { return None; }
    let mut hash = Sha256::new();
    let head_handle = open_checked(&head_file, false).ok()?;
    hash.update(crate::refactor_fs::identity(&head_handle).ok()?.0.as_bytes());
    hash.update(head_handle.metadata().ok()?.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?.as_nanos().to_le_bytes());
    for field in [&binding.parent_id, &binding.child_id, &binding.admin_id, &head, &revision] {
        hash.update(field.as_bytes());
        hash.update([0]);
    }
    Some(hash.finalize().into())
}

pub(crate) fn register(parent: &Path, child: &Path, isolation: &crate::subagent_worktree::Isolation) {
    // Derive both filenames from the host-assigned ID. Never use a gitfile as a read grant.
    let Some(name) = child.file_name() else { return };
    let admin = parent.join(".git/worktrees").join(name);
    let Ok(admin_id) = workspace_identity(&admin) else { return };
    let binding = Binding {
        parent: parent.to_owned(), parent_id: isolation.root_identity.clone(),
        child_id: isolation.path_identity.clone(), admin, admin_id,
        branch: isolation.branch_mode.then(|| format!("codeghost-task-{}", isolation.id)),
    };
    let Some(pointer) = line(&child.join(".git")) else { return };
    if observe(child, pointer.as_bytes(), &binding).is_none() { return; }
    if let Ok(mut active) = ACTIVE.get_or_init(Default::default).lock() {
        if active.len() < 128 || active.contains_key(child) { active.insert(child.to_owned(), binding); }
    }
}

pub(crate) fn unregister(child: &Path) {
    if let Some(mut active) = ACTIVE.get().and_then(|a| a.lock().ok()) { active.remove(child); }
}

pub(crate) fn stamp(child: &Path, pointer: &[u8]) -> Option<[u8; 32]> {
    let binding = ACTIVE.get()?.lock().ok()?.get(child)?.clone();
    observe(child, pointer, &binding)
}
