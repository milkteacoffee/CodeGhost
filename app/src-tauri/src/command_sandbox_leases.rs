use super::{SandboxedCommand, workspace_labels::LabelEntry};
use std::{collections::{HashMap, HashSet}, fs::{File, OpenOptions}, path::PathBuf,
    sync::{Mutex, OnceLock, atomic::Ordering}, time::{Duration, Instant}};

const MAX_COMMANDS: usize = 8;
const MAX_ENTRIES: usize = 100_000;
const PREPARATION_LIMIT: Duration = Duration::from_secs(30);
const POLL_INTERVAL: Duration = Duration::from_millis(10);
static ACTIVE_WORKSPACE: OnceLock<Mutex<Option<WorkspaceGroup>>> = OnceLock::new();

struct WorkspaceGroup {
    package: super::appcontainer::Profile,
    root: PathBuf,
    labels: Vec<LabelEntry>,
    untouched: HashSet<(u32, u32, u32)>,
    active: usize,
    skipped: usize,
    writable: bool,
    cleanup_failed: bool,
    quarantined: Vec<TemporaryWorkspace>,
    recovery_safe: bool,
    grant_complete: bool,
    _cross_process: File,
}

pub(super) struct WorkspaceLease {
    pub package: super::appcontainer::Package,
    pub root: PathBuf,
    pub writable: bool,
    pub skipped: usize,
    released: bool,
}

fn registry() -> &'static Mutex<Option<WorkspaceGroup>> {
    ACTIVE_WORKSPACE.get_or_init(|| Mutex::new(None))
}

fn check_request(request: &SandboxedCommand, deadline: Instant, stage: &str) -> Result<(), String> {
    if request.cancelled.is_some_and(|flag| flag.load(Ordering::Acquire)) {
        return Err("命令已取消，尚未启动受限进程".into());
    }
    if Instant::now() >= deadline {
        return Err(format!("SANDBOX_PREPARATION_TIMEOUT: {stage}超时，命令未启动"));
    }
    Ok(())
}

fn cross_process_lock_path() -> Result<PathBuf, String> {
    use windows_sys::Win32::{System::Com::CoTaskMemFree, UI::Shell::{SHGetKnownFolderPath, FOLDERID_LocalAppData}};
    let mut pointer = std::ptr::null_mut();
    let result = unsafe { SHGetKnownFolderPath(&FOLDERID_LocalAppData, 0, std::ptr::null_mut(), &mut pointer) };
    if result < 0 || pointer.is_null() { return Err(format!("无法定位项目授权锁目录：{result:#x}")); }
    let length = (0..32768).find(|index| unsafe { *pointer.add(*index) } == 0);
    let directory = length.map(|length| PathBuf::from(String::from_utf16_lossy(unsafe {
        std::slice::from_raw_parts(pointer, length)
    })));
    unsafe { CoTaskMemFree(pointer as _); }
    let directory = directory.ok_or("项目授权锁目录长度无效")?.join("CodeGhost").join("sandbox");
    std::fs::create_dir_all(&directory).map_err(|error| format!("无法创建项目授权锁目录：{error}"))?;
    Ok(directory.join("workspace-label-v2.lock"))
}

fn cross_process_lock() -> Result<Option<File>, String> {
    let path = cross_process_lock_path()?;
    let file = OpenOptions::new().read(true).write(true).create(true).truncate(false).open(path)
        .map_err(|error| format!("无法打开项目授权锁：{error}"))?;
    match fs2::FileExt::try_lock_exclusive(&file) {
        Ok(()) => Ok(Some(file)),
        Err(error) if error.kind() == std::io::ErrorKind::WouldBlock
            || error.raw_os_error() == fs2::lock_contended_error().raw_os_error() => Ok(None),
        Err(error) => Err(format!("无法锁定项目授权：{error}")),
    }
}

impl WorkspaceLease {
    pub fn acquire(request: &SandboxedCommand, deadline: Instant) -> Result<Self, String> {
        let root = std::fs::canonicalize(request.workspace.unwrap_or(request.cwd))
            .map_err(|error| format!("无法核验工作区：{error}"))?;
        let cwd = std::fs::canonicalize(request.cwd).map_err(|error| format!("无法核验命令目录：{error}"))?;
        if !root.is_dir() || !cwd.starts_with(&root) { return Err("命令目录必须位于已授权项目内".into()); }
        loop {
            check_request(request, deadline, "等待其他命令释放工作区授权")?;
            let mut state = match registry().try_lock() {
                Ok(state) => state,
                Err(std::sync::TryLockError::WouldBlock) => { std::thread::sleep(POLL_INTERVAL); continue; }
                Err(_) => return Err("项目授权状态不可用".into()),
            };
            if let Some(group) = state.as_mut() {
                if group.cleanup_failed {
                    if group.active != 0 || !group.quarantined.is_empty() || !group.recovery_safe {
                        return Err("SANDBOX_WORKSPACE_RESTORE_FAILED: 上次清理未确认安全，已暂停后续命令；不会关闭沙箱或重放命令".into());
                    }
                    group.restore()?;
                    *state = None;
                    drop(state);
                    continue;
                }
                if group.root == root && group.active < MAX_COMMANDS {
                    group.active += 1;
                    return Ok(Self { package: group.package.sid, root, writable: group.writable, skipped: group.skipped, released: false });
                }
            } else if let Some(lock) = cross_process_lock()? {
                let mut group = WorkspaceGroup { package: super::appcontainer::package()?, root: root.clone(), labels: Vec::new(), untouched: HashSet::new(), active: 1,
                    skipped: 0, writable: false, cleanup_failed: false, quarantined: Vec::new(), recovery_safe: false,
                    grant_complete: false, _cross_process: lock };
                let granted = group.grant(request, deadline.min(Instant::now() + PREPARATION_LIMIT));
                if let Err(error) = granted {
                    let restored = group.restore();
                    if restored.is_err() || error.contains("SANDBOX_WORKSPACE_RESTORE_FAILED") {
                        group.active = 0;
                        group.recovery_safe = !error.contains("SANDBOX_WORKSPACE_RESTORE_FAILED");
                        group.cleanup_failed = true;
                        *state = Some(group);
                    }
                    return Err(match restored { Ok(()) => error, Err(cleanup) => format!("{error}；{cleanup}") });
                }
                group.grant_complete = true;
                let lease = Self { package: group.package.sid, root, writable: group.writable, skipped: group.skipped, released: false };
                *state = Some(group);
                return Ok(lease);
            }
            drop(state);
            std::thread::sleep(POLL_INTERVAL);
        }
    }

    pub fn release(&mut self) -> Result<(), String> {
        if self.released { return Ok(()); }
        let mut state = registry().lock().map_err(|_| "项目授权状态不可用")?;
        let group = state.as_mut().ok_or("项目授权租约已丢失")?;
        if group.root != self.root { return Err("项目授权租约不匹配".into()); }
        if group.cleanup_failed {
            group.active = group.active.saturating_sub(1);
            self.released = true;
            return Err("SANDBOX_WORKSPACE_RESTORE_FAILED: 项目清理未完成，已保留授权现场并暂停后续命令".into());
        }
        if group.active > 1 {
            group.active -= 1;
            self.released = true;
            return Ok(());
        }
        let mut restored = group.restore();
        for delay in [20, 80] {
            if restored.is_ok() { break; }
            std::thread::sleep(Duration::from_millis(delay));
            restored = group.restore();
        }
        if let Err(error) = restored {
            group.recovery_safe = true;
            group.cleanup_failed = true;
            group.active = 0;
            self.released = true;
            return Err(error);
        }
        *state = None;
        self.released = true;
        Ok(())
    }

    pub fn quarantine(&mut self, temporary: TemporaryWorkspace) -> Result<(), String> {
        let mut state = registry().lock().map_err(|_| "项目授权状态不可用")?;
        let group = state.as_mut().ok_or("项目授权租约已丢失")?;
        if group.root != self.root { return Err("项目授权租约不匹配".into()); }
        group.cleanup_failed = true;
        group.active = group.active.saturating_sub(1);
        group.quarantined.push(temporary);
        self.released = true;
        Ok(())
    }

    pub fn permission_note(&self) -> Option<String> {
        if !self.writable {
            return Some("目录未授予标签调整权限（WRITE_OWNER/WRITE_DAC），未新增项目写权限；仍以低完整性受限进程执行。请使用自己拥有的本地项目，不会提权或关闭沙箱。".into());
        }
        (self.skipped > 0).then(|| format!("{} 个链接、多硬链接或无权限对象未增加写权限；项目内普通文件与子进程可写，原有只读属性不变。", self.skipped))
    }
}

impl Drop for WorkspaceLease {
    fn drop(&mut self) {
        if let Err(error) = self.release() { eprintln!("CodeGhost 项目授权清理失败：{error}"); }
    }
}

impl WorkspaceGroup {
    fn grant(&mut self, request: &SandboxedCommand, deadline: Instant) -> Result<(), String> {
        match LabelEntry::grant(&self.root, &self.root) {
            Ok(label) => {
                self.labels.push(label);
                self.writable = true;
                self.labels[0].package_access(&self.package.sid, true)?;
            }
            Err(error) if error.contains("SANDBOX_WORKSPACE_RESTORE_FAILED") => return Err(error),
            Err(error) if error.contains("错误码 5") || error.contains("os error 5")
                || error.starts_with("SANDBOX_PROTECTED_LABEL_SKIPPED") => return Ok(()),
            Err(error) => return Err(error),
        }
        // Git 的 index、refs 与对象目录也属于已授权项目；跳过整个 .git 会让 add/commit 无法创建锁。
        // 与其他项目对象一样逐项保留原标签，链接、多硬链接和无权限对象仍按原规则跳过。
        for (index, entry) in walkdir::WalkDir::new(&self.root).follow_links(false).min_depth(1).into_iter().enumerate() {
            check_request(request, deadline, "准备工作区写入权限")?;
            if index >= MAX_ENTRIES { return Err("项目授权对象超过上限，命令未启动".into()); }
            let Ok(entry) = entry else { self.skipped += 1; continue; };
            match LabelEntry::grant(entry.path(), &self.root) {
                Ok(label) => {
                    self.labels.push(label);
                    self.labels.last().unwrap().package_access(&self.package.sid, true)?;
                },
                Err(error) if error.contains("SANDBOX_WORKSPACE_RESTORE_FAILED") => return Err(error),
                Err(error) if error.starts_with("SANDBOX_LINK_SKIPPED") || error.contains("错误码 5")
                    || error.starts_with("SANDBOX_PROTECTED_LABEL_SKIPPED")
                    || error.contains("os error 5") => {
                        self.skipped += 1;
                        if let Ok(identity) = LabelEntry::identity_at(entry.path(), &self.root) { self.untouched.insert(identity); }
                    },
                Err(error) => return Err(error),
            }
        }
        Ok(())
    }

    fn restore(&mut self) -> Result<(), String> {
        if !self.writable { return Ok(()); }
        let known = self.labels.iter().map(|label| (label.relative.clone(), label)).collect::<HashMap<_, _>>();
        let identities = self.labels.iter().map(|label| (label.identity, label)).collect::<HashMap<_, _>>();
        let mut failures = Vec::new();
        let deadline = Instant::now() + PREPARATION_LIMIT;
        // 准备尚未完成时进程不可能启动，且标签不继承；只撤销本次已改动的对象。
        // 已完成授权的租约仍扫描新对象，不能把命令执行后的恢复当成准备失败跳过。
        let entries = walkdir::WalkDir::new(&self.root).follow_links(false).into_iter();
        for (index, entry) in entries.take(if self.grant_complete { usize::MAX } else { 0 }).enumerate() {
            if index >= MAX_ENTRIES || Instant::now() >= deadline {
                failures.push("新文件标签恢复超过数量或时间上限".into()); break;
            }
            let entry = match entry {
                Ok(entry) => entry,
                Err(error) => { failures.push(format!("无法枚举待恢复项目对象：{error}")); continue; }
            };
            let Ok(relative) = entry.path().strip_prefix(&self.root) else { continue; };
            if known.get(relative).is_some_and(|label| label.matches(entry.path(), &self.root)) { continue; }
            let current_identity = LabelEntry::identity_at(entry.path(), &self.root).ok();
            if current_identity.is_some_and(|identity| self.untouched.contains(&identity)) { continue; }
            if let Some(original) = current_identity.and_then(|identity| identities.get(&identity)) {
                if let Err(error) = LabelEntry::revoke_at(entry.path(), &self.root, &self.package.sid) { failures.push(error); }
                if let Err(error) = original.restore_at(entry.path(), &self.root) { failures.push(error); }
                continue;
            }
            let parent = relative.ancestors().skip(1).find_map(|ancestor| known.get(ancestor).copied());
            if let Some(parent) = parent {
                if let Err(error) = LabelEntry::revoke_at(entry.path(), &self.root, &self.package.sid) {
                    if !error.starts_with("SANDBOX_LINK_SKIPPED") { failures.push(error); }
                }
                if let Err(error) = LabelEntry::restore_new(entry.path(), &self.root, parent) {
                    if !error.starts_with("SANDBOX_LINK_SKIPPED") { failures.push(error); }
                }
            }
        }
        for label in self.labels.iter().rev() {
            let path = self.root.join(&label.relative);
            if label.matches(&path, &self.root) {
                if let Err(error) = label.package_access(&self.package.sid, false) { failures.push(error); }
            }
            if let Err(error) = label.restore() { failures.push(error); }
        }
        if !failures.is_empty() {
            return Err(format!("SANDBOX_WORKSPACE_RESTORE_FAILED: 工作区标签恢复失败：{}。命令可能已执行，文件未自动回滚。",
                failures.into_iter().take(3).collect::<Vec<_>>().join("；")));
        }
        Ok(())
    }
}

pub(super) struct TemporaryWorkspace {
    pub directory: tempfile::TempDir,
    label: LabelEntry,
}

impl TemporaryWorkspace {
    pub fn new() -> Result<Self, String> {
        let directory = tempfile::Builder::new().prefix("codeghost-command-").tempdir()
            .map_err(|error| format!("无法创建命令临时目录：{error}"))?;
        let root = std::fs::canonicalize(directory.path()).map_err(|error| format!("无法解析命令临时目录：{error}"))?;
        let label = LabelEntry::grant(&root, &root)?;
        Ok(Self { directory, label })
    }

    pub fn grant(&self, sid: &[u32]) -> Result<(), String> { self.label.package_access(sid, true) }

    pub fn environment(&self, supplied: &[(String, String)]) -> Vec<(String, String)> {
        let mut result = supplied.to_vec();
        let temporary = self.directory.path().to_string_lossy().into_owned();
        for key in ["TEMP", "TMP", "TMPDIR"] {
            result.retain(|(name, _)| !name.eq_ignore_ascii_case(key));
            result.push((key.into(), temporary.clone()));
        }
        result
    }
}

impl Drop for TemporaryWorkspace {
    fn drop(&mut self) {
        if let Err(error) = self.label.restore() { eprintln!("CodeGhost 临时目录标签恢复失败：{error}"); }
    }
}
