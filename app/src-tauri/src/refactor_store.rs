use crate::refactor_fs::{self, RefactorResult};
use serde::{de::DeserializeOwned, Serialize};
use std::{fs::{self, File, OpenOptions}, io::{Read, Write}, path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering}, time::{SystemTime, UNIX_EPOCH}};

const MAX_MANIFEST_BYTES: u64 = 96 * 1024 * 1024;
const MAX_RECORDS: usize = 1000;
static NEXT_ID: AtomicU64 = AtomicU64::new(1);

pub fn new_id(prefix: &str) -> String {
    let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_nanos();
    format!("{prefix}-{now:x}-{}-{}", std::process::id(), NEXT_ID.fetch_add(1, Ordering::Relaxed))
}

pub fn validate_id(value: &str) -> RefactorResult<()> {
    if value.is_empty() || value.len() > 96
        || !value.chars().all(|character| character.is_ascii_alphanumeric() || character == '-') {
        return Err("无效的本地操作标识".into());
    }
    Ok(())
}

pub fn directory(root: &Path, kind: &str) -> RefactorResult<PathBuf> {
    refactor_fs::workspace_identity(root)?;
    if !matches!(kind, "batches" | "isolations" | "previews") { return Err("无效的本地记录类型".into()); }
    let mut directory = root.to_path_buf();
    for part in [".codeghost", "refactor", kind] {
        directory.push(part);
        match fs::create_dir(&directory) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(error) => return Err(error.to_string()),
        }
        refactor_fs::open_checked(&directory, true)?;
    }
    let ignore = root.join(".codeghost/refactor/.gitignore");
    match OpenOptions::new().write(true).create_new(true).open(&ignore) {
        Ok(mut file) => file.write_all(b"*\n").map_err(|error| error.to_string())?,
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => { refactor_fs::open_checked(&ignore, false)?; }
        Err(error) => return Err(error.to_string()),
    }
    Ok(directory)
}

pub fn record_path(root: &Path, kind: &str, id: &str) -> RefactorResult<PathBuf> {
    validate_id(id)?;
    let path = directory(root, kind)?.join(format!("{id}.json"));
    if path.try_exists().map_err(|error| error.to_string())? { refactor_fs::open_checked(&path, false)?; }
    Ok(path)
}

pub fn save<Value: Serialize>(root: &Path, kind: &str, id: &str, value: &Value) -> RefactorResult<()> {
    let path = record_path(root, kind, id)?;
    if !path.try_exists().map_err(|error| error.to_string())? && list_ids(root, kind)?.len() >= MAX_RECORDS {
        return Err("本地操作记录已达1000项，拒绝创建新记录".into());
    }
    let bytes = serde_json::to_vec(value).map_err(|error| error.to_string())?;
    if bytes.len() as u64 > MAX_MANIFEST_BYTES { return Err("操作记录超过96MiB，停止写入".into()); }
    let mut temporary = tempfile::NamedTempFile::new_in(path.parent().ok_or("记录缺少父目录")?)
        .map_err(|error| error.to_string())?;
    temporary.write_all(&bytes).map_err(|error| error.to_string())?;
    temporary.as_file().sync_all().map_err(|error| error.to_string())?;
    record_path(root, kind, id)?;
    temporary.persist(path).map_err(|error| error.to_string())?;
    Ok(())
}

pub fn load<Value: DeserializeOwned>(root: &Path, kind: &str, id: &str) -> RefactorResult<Value> {
    let path = record_path(root, kind, id)?;
    let mut bytes = Vec::new();
    refactor_fs::open_checked(&path, false)?.take(MAX_MANIFEST_BYTES + 1)
        .read_to_end(&mut bytes).map_err(|error| error.to_string())?;
    if bytes.len() as u64 > MAX_MANIFEST_BYTES { return Err("操作记录过大".into()); }
    serde_json::from_slice(&bytes).map_err(|error| format!("操作记录损坏：{error}"))
}

pub fn list_ids(root: &Path, kind: &str) -> RefactorResult<Vec<String>> {
    let mut records = Vec::new();
    for entry in fs::read_dir(directory(root, kind)?).map_err(|error| error.to_string())? {
        let entry = entry.map_err(|error| error.to_string())?;
        if entry.path().extension().is_some_and(|extension| extension == "json") {
            refactor_fs::open_checked(&entry.path(), false)?;
            let id = entry.path().file_stem().and_then(|value| value.to_str()).ok_or("记录名无效")?.to_string();
            validate_id(&id)?;
            records.push(id);
        }
        if records.len() > MAX_RECORDS { return Err("本地操作记录超过1000项，请先处理旧记录".into()); }
    }
    Ok(records)
}

pub fn lock(root: &Path) -> RefactorResult<File> {
    let path = directory(root, "batches")?.join("operations.lock");
    if path.exists() { refactor_fs::open_checked(&path, false)?; }
    let mut options = OpenOptions::new();
    options.read(true).write(true).create(true).truncate(false);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.share_mode(0).custom_flags(0x00200000);
    }
    let file = options.open(path).map_err(|_| "工作区正在执行另一个批次，请稍后重试")?;
    if refactor_fs::is_link(&file.metadata().map_err(|error| error.to_string())?) { return Err("批次锁不能是链接".into()); }
    #[cfg(unix)]
    {
        use std::os::fd::AsRawFd;
        unsafe extern "C" { fn flock(descriptor: i32, operation: i32) -> i32; }
        if unsafe { flock(file.as_raw_fd(), 2 | 4) } != 0 { return Err("工作区正在执行另一个批次".into()); }
    }
    Ok(file)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn full_store_rejects_new_records_but_allows_recovery_updates() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().canonicalize().unwrap();
        let records = super::directory(&root, "batches").unwrap();
        for position in 0..MAX_RECORDS {
            fs::write(records.join(format!("batch-{position}.json")), b"0").unwrap();
        }
        assert!(save(&root, "batches", "overflow", &1).is_err());
        assert!(!records.join("overflow.json").exists());
        save(&root, "batches", "batch-0", &2).unwrap();
        assert_eq!(load::<u32>(&root, "batches", "batch-0").unwrap(), 2);
        assert_eq!(list_ids(&root, "batches").unwrap().len(), MAX_RECORDS);
        fs::write(records.join("external-overflow.json"), b"3").unwrap();
        assert!(list_ids(&root, "batches").unwrap_err().contains("1000"));
    }
}

#[cfg(test)]
#[path = "refactor_store_tests.rs"]
mod boundary_tests;
