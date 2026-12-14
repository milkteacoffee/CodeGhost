//! 验证观察只订阅内容、大小与名称；沙箱权限标签的恢复由独立执行回执校验。
//! Windows 的通用 notify 后端把安全标签也映射为 Modify(Any)，不能用于区分源码写入。
use std::{path::{Path, PathBuf}, sync::{Arc, atomic::{AtomicBool, AtomicU64, Ordering}}, thread::JoinHandle};
use windows_sys::Win32::{
    Foundation::{CloseHandle, GetLastError, HANDLE, INVALID_HANDLE_VALUE, ERROR_IO_PENDING, WAIT_OBJECT_0, WAIT_TIMEOUT},
    Storage::FileSystem::{CreateFileW, ReadDirectoryChangesW, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OVERLAPPED,
        FILE_LIST_DIRECTORY, FILE_NOTIFY_CHANGE_DIR_NAME, FILE_NOTIFY_CHANGE_FILE_NAME, FILE_NOTIFY_CHANGE_LAST_WRITE,
        FILE_NOTIFY_CHANGE_SIZE, FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING},
    System::{IO::{CancelIoEx, GetOverlappedResult, OVERLAPPED}, Threading::{CreateEventW, ResetEvent, WaitForSingleObject}},
};

struct Handle(HANDLE);
// 句柄由 Arc 唯一关闭，另一个线程只使用 CancelIoEx 取消同一目录上的挂起读取。
unsafe impl Send for Handle {}
unsafe impl Sync for Handle {}
impl Drop for Handle { fn drop(&mut self) { unsafe { CloseHandle(self.0); } } }

pub(super) struct ContentWatcher {
    directory: Arc<Handle>,
    stopped: Arc<AtomicBool>,
    worker: Option<JoinHandle<()>>,
}

impl ContentWatcher {
    /// 建立递归内容监听；首次异步读取已提交后才返回，错误一律使验证失效。
    pub fn new(root: &Path, revision: Arc<AtomicU64>, failed: Arc<AtomicBool>) -> Result<Self, String> {
        use std::os::windows::ffi::OsStrExt;
        let name: Vec<u16> = root.as_os_str().encode_wide().chain(Some(0)).collect();
        let directory = unsafe { CreateFileW(name.as_ptr(), FILE_LIST_DIRECTORY,
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, std::ptr::null(), OPEN_EXISTING,
            FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OVERLAPPED, std::ptr::null_mut()) };
        if directory == INVALID_HANDLE_VALUE { return Err("无法建立验证内容监听".into()); }
        let directory = Arc::new(Handle(directory));
        let stopped = Arc::new(AtomicBool::new(false));
        let (ready, started) = std::sync::mpsc::sync_channel(1);
        let handle = directory.clone(); let stop = stopped.clone(); let root = root.to_path_buf();
        let worker = std::thread::Builder::new().name("codeghost-verification-watch".into()).spawn(move || {
            observe(root, handle, stop, revision, failed, ready);
        }).map_err(|_| "无法启动验证内容监听")?;
        let mut watcher = Self { directory, stopped, worker: Some(worker) };
        if !matches!(started.recv_timeout(std::time::Duration::from_secs(5)), Ok(true)) {
            watcher.close(); return Err("验证内容监听未就绪".into());
        }
        Ok(watcher)
    }

    fn close(&mut self) {
        self.stopped.store(true, Ordering::Release);
        unsafe { CancelIoEx(self.directory.0, std::ptr::null()); }
        if let Some(worker) = self.worker.take() { let _ = worker.join(); }
    }
}
impl Drop for ContentWatcher { fn drop(&mut self) { self.close(); } }

fn observe(root: PathBuf, directory: Arc<Handle>, stopped: Arc<AtomicBool>, revision: Arc<AtomicU64>,
    failed: Arc<AtomicBool>, ready: std::sync::mpsc::SyncSender<bool>) {
    let event = unsafe { CreateEventW(std::ptr::null(), 1, 0, std::ptr::null()) };
    if event.is_null() { failed.store(true, Ordering::SeqCst); let _ = ready.send(false); return; }
    let event = Handle(event);
    let mut buffer = vec![0_u32; 16_384];
    let mut first = true;
    while !stopped.load(Ordering::Acquire) {
        let mut operation = OVERLAPPED::default(); operation.hEvent = event.0;
        unsafe { ResetEvent(event.0); }
        let queued = unsafe { ReadDirectoryChangesW(directory.0, buffer.as_mut_ptr() as _,
            (buffer.len() * 4) as u32, 1, FILE_NOTIFY_CHANGE_FILE_NAME | FILE_NOTIFY_CHANGE_DIR_NAME
                | FILE_NOTIFY_CHANGE_SIZE | FILE_NOTIFY_CHANGE_LAST_WRITE,
            std::ptr::null_mut(), &mut operation, None) };
        if queued == 0 && unsafe { GetLastError() } != ERROR_IO_PENDING {
            failed.store(true, Ordering::SeqCst); if first { let _ = ready.send(false); } return;
        }
        if first { let _ = ready.send(true); first = false; }
        let mut wait;
        loop {
            wait = unsafe { WaitForSingleObject(event.0, 100) };
            if wait != WAIT_TIMEOUT || stopped.load(Ordering::Acquire) { break; }
        }
        if stopped.load(Ordering::Acquire) || wait != WAIT_OBJECT_0 {
            unsafe {
                CancelIoEx(directory.0, &operation);
                let mut transferred = 0; GetOverlappedResult(directory.0, &operation, &mut transferred, 1);
            }
            if !stopped.load(Ordering::Acquire) { failed.store(true, Ordering::SeqCst); }
            return;
        }
        let mut bytes = 0;
        let completed = unsafe { GetOverlappedResult(directory.0, &operation, &mut bytes, 0) };
        if completed == 0 || bytes == 0 || bytes as usize > buffer.len() * 4 {
            failed.store(true, Ordering::SeqCst); return;
        }
        let raw = unsafe { std::slice::from_raw_parts(buffer.as_ptr() as *const u8, bytes as usize) };
        match changed(&root, raw) {
            Some(true) => { revision.fetch_add(1, Ordering::SeqCst); }
            Some(false) => (),
            None => { failed.store(true, Ordering::SeqCst); return; }
        }
    }
}

fn changed(root: &Path, raw: &[u8]) -> Option<bool> {
    let mut offset = 0;
    let mut relevant_change = false;
    loop {
        let record = raw.get(offset..)?;
        let next = u32::from_le_bytes(record.get(..4)?.try_into().ok()?) as usize;
        let action = u32::from_le_bytes(record.get(4..8)?.try_into().ok()?);
        let length = u32::from_le_bytes(record.get(8..12)?.try_into().ok()?) as usize;
        if !(1..=5).contains(&action) || length == 0 || length % 2 != 0 { return None; }
        let name: Vec<u16> = record.get(12..12_usize.checked_add(length)?)?.chunks_exact(2)
            .map(|pair| u16::from_le_bytes([pair[0], pair[1]])).collect();
        use std::os::windows::ffi::OsStringExt;
        if name.contains(&0) { return None; }
        let relative = PathBuf::from(std::ffi::OsString::from_wide(&name));
        if relative.components().any(|part| !matches!(part, std::path::Component::Normal(_))) { return None; }
        let path = root.join(relative);
        // A directory's delayed LastWrite notification is metadata, not a content edit.
        // Recursive file notifications still cover writes (including reverted dependency
        // writes). Keep all name changes and unknown/deleted/reparse paths conservative.
        let directory_metadata = action == 3 && std::fs::symlink_metadata(&path).is_ok_and(|metadata| {
            use std::os::windows::fs::MetadataExt;
            metadata.is_dir() && metadata.file_attributes() & 0x400 == 0
        });
        relevant_change |= !directory_metadata && super::relevant(root, &path);
        // Validate the whole frame, even after a relevant event; malformed trailing
        // records must fail closed, and ignored directory records must not hide files.
        if next == 0 { return Some(relevant_change); }
        if next < 12 + length { return None; }
        offset = offset.checked_add(next)?;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, time::{Duration, Instant}};

    fn record(name: &str) -> Vec<u8> {
        let name: Vec<u16> = name.encode_utf16().collect();
        let mut raw = Vec::new();
        raw.extend(0_u32.to_le_bytes()); raw.extend(3_u32.to_le_bytes());
        raw.extend((name.len() as u32 * 2).to_le_bytes());
        for unit in name { raw.extend(unit.to_le_bytes()); }
        raw
    }

    #[test]
    fn notification_parser_keeps_source_dependencies_and_unicode_but_rejects_bad_frames() {
        let root = Path::new("D:/fixture");
        assert_eq!(changed(root, &record("src/中文.ts")), Some(true));
        assert_eq!(changed(root, &record("node_modules/library.js")), Some(true));
        assert_eq!(changed(root, &record(".dgb-local/report.json")), Some(false));
        assert_eq!(changed(root, &record(".git/index")), Some(false));
        let mut combined = record(".git/index");
        let length = combined.len() as u32; combined[..4].copy_from_slice(&length.to_le_bytes());
        combined.extend(record("src/real.ts")); assert_eq!(changed(root, &combined), Some(true));
        assert_eq!(changed(root, &[0; 5]), None);
        let mut invalid = record("a"); invalid[8..12].copy_from_slice(&3_u32.to_le_bytes());
        assert_eq!(changed(root, &invalid), None);
        let mut invalid = record(".git/index"); invalid[..4].copy_from_slice(&1_u32.to_le_bytes());
        assert_eq!(changed(root, &invalid), None);
    }

    #[test]
    fn directory_metadata_does_not_hide_file_events_or_malformed_records() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path();
        fs::create_dir(root.join("ordinary")).unwrap();
        fs::write(root.join("ordinary/file.ts"), "source").unwrap();
        assert_eq!(changed(root, &record("ordinary")), Some(false));
        assert_eq!(changed(root, &record("ordinary/file.ts")), Some(true));
        assert_eq!(changed(root, &record("missing")), Some(true), "metadata errors remain conservative");
        for action in [1_u32, 2, 4, 5] {
            let mut raw = record("ordinary"); raw[4..8].copy_from_slice(&action.to_le_bytes());
            assert_eq!(changed(root, &raw), Some(true), "directory names action={action}");
        }
        let mut combined = record("ordinary");
        let length = combined.len() as u32; combined[..4].copy_from_slice(&length.to_le_bytes());
        combined.extend(record("ordinary/file.ts"));
        assert_eq!(changed(root, &combined), Some(true));
        let mut malformed = record("ordinary/file.ts");
        let length = malformed.len() as u32; malformed[..4].copy_from_slice(&length.to_le_bytes());
        malformed.extend([0; 5]);
        assert_eq!(changed(root, &malformed), None, "relevant first record must not mask a bad tail");
        for name in ["../outside", "D:/outside", "a\0b", ""] {
            assert_eq!(changed(root, &record(name)), None);
        }
        let mut invalid = record("ordinary"); invalid[4..8].copy_from_slice(&6_u32.to_le_bytes());
        assert_eq!(changed(root, &invalid), None);
    }

    #[test]
    fn junction_directory_modified_remains_a_relevant_change() {
        let directory = tempfile::tempdir().unwrap(); let outside = tempfile::tempdir().unwrap();
        let junction = directory.path().join("junction");
        let output = std::process::Command::new("cmd").args(["/d", "/c", "mklink", "/J"])
            .arg(&junction).arg(outside.path()).output().unwrap();
        assert!(output.status.success(), "cannot create test junction");
        assert_eq!(changed(directory.path(), &record("junction")), Some(true));
        fs::remove_dir(junction).unwrap();
    }

    #[test]
    fn watcher_rejects_missing_directory_and_closes_pending_io() {
        let directory = tempfile::tempdir().unwrap();
        let failed = Arc::new(AtomicBool::new(false));
        assert!(ContentWatcher::new(&directory.path().join("missing"), Arc::new(AtomicU64::new(1)), failed.clone()).is_err());
        let watch = ContentWatcher::new(directory.path(), Arc::new(AtomicU64::new(1)), failed.clone()).unwrap();
        let started = Instant::now(); drop(watch);
        assert!(started.elapsed() < Duration::from_secs(2));
        assert!(!failed.load(Ordering::SeqCst));
    }

    #[test]
    fn actual_content_watch_keeps_directory_create_rename_and_remove_relevant() {
        let directory = tempfile::tempdir().unwrap(); let root = directory.path().canonicalize().unwrap();
        let revision = Arc::new(AtomicU64::new(1)); let failed = Arc::new(AtomicBool::new(false));
        let _watch = ContentWatcher::new(&root, revision.clone(), failed.clone()).unwrap();
        for action in 0..3 {
            let baseline = revision.load(Ordering::SeqCst);
            match action {
                0 => fs::create_dir(root.join("ordinary")).unwrap(),
                1 => fs::rename(root.join("ordinary"), root.join("renamed")).unwrap(),
                _ => fs::remove_dir(root.join("renamed")).unwrap(),
            }
            let started = Instant::now();
            while revision.load(Ordering::SeqCst) == baseline {
                assert!(!failed.load(Ordering::SeqCst));
                assert!(started.elapsed() < Duration::from_secs(3), "directory action={action}");
                std::thread::sleep(Duration::from_millis(10));
            }
        }
    }

    #[test]
    fn actual_content_watch_detects_reverted_dependency_writes_and_keeps_read_only_checks_stable() {
        let directory = tempfile::tempdir().unwrap(); let root = directory.path().canonicalize().unwrap();
        fs::create_dir(root.join("node_modules")).unwrap();
        let source = root.join("source.ts"); fs::write(&source, "before").unwrap();
        let dependency = root.join("node_modules/library.js"); fs::write(&dependency, "old").unwrap();
        let baseline = super::super::stamp(&root).unwrap();
        assert_eq!(fs::read_to_string(&source).unwrap(), "before");
        let mut permissions = fs::metadata(&source).unwrap().permissions(); permissions.set_readonly(true);
        fs::set_permissions(&source, permissions.clone()).unwrap();
        std::thread::sleep(Duration::from_millis(100));
        assert_eq!(super::super::stamp(&root).unwrap(), baseline, "属性变化不是源码写入");
        permissions.set_readonly(false); fs::set_permissions(&source, permissions).unwrap();
        fs::write(&dependency, "new").unwrap(); fs::write(&dependency, "old").unwrap();
        let started = Instant::now();
        while super::super::stamp(&root).unwrap() == baseline {
            assert!(started.elapsed() < Duration::from_secs(3)); std::thread::sleep(Duration::from_millis(10));
        }
        let baseline = super::super::stamp(&root).unwrap();
        fs::rename(&source, root.join("renamed.ts")).unwrap();
        let started = Instant::now();
        while super::super::stamp(&root).unwrap() == baseline {
            assert!(started.elapsed() < Duration::from_secs(3)); std::thread::sleep(Duration::from_millis(10));
        }
    }
}
