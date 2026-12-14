use super::{
    checked_open, hash_file, lock_ancestors, ordinary, valid_hash, verify_file, Ticket,
    UpdateResult,
};
use serde::{Deserialize, Serialize};
use std::{
    cell::OnceCell,
    fs::{self, OpenOptions},
    io::{Read, Write},
    path::{Path, PathBuf},
};

const STAGING_PREFIX: &str = ".codeghost-update-";
const RECEIPT: &str = "completed.json";
const PREVIOUS: &str = "previous.exe";
const MAX_RECEIPT_BYTES: u64 = 4096;
const MAX_SCAN_ENTRIES: usize = 256;

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CompletedStage {
    target: PathBuf,
    previous_sha256: String,
    sha256: String,
}

/** 只在替换校验和启动成功后登记；旧式无凭证目录保留，避免误删回滚文件。 */
pub(super) fn complete_staging(staging: tempfile::TempDir, ticket: &Ticket) {
    let directory = staging.keep();
    let receipt = CompletedStage {
        target: ticket.target.clone(),
        previous_sha256: ticket.previous_sha256.clone(),
        sha256: ticket.release.sha256.clone(),
    };
    if write_receipt(&directory, &receipt).is_ok() {
        clean_directory(&directory, &ticket.target, &OnceCell::new());
    }
}

fn write_receipt(directory: &Path, receipt: &CompletedStage) -> UpdateResult<()> {
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(directory.join(RECEIPT))
        .map_err(|_| "更新成功，清理凭证暂未保存")?;
    let bytes = serde_json::to_vec(receipt).map_err(|_| "无法生成更新清理凭证")?;
    file.write_all(&bytes)
        .and_then(|_| file.sync_all())
        .map_err(|_| "更新清理凭证写入失败".into())
}

fn read_receipt(directory: &Path) -> UpdateResult<CompletedStage> {
    let mut bytes = Vec::new();
    checked_open(&directory.join(RECEIPT), false)?
        .take(MAX_RECEIPT_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "无法读取更新清理凭证")?;
    if bytes.len() as u64 > MAX_RECEIPT_BYTES {
        return Err("更新清理凭证过大".into());
    }
    let receipt: CompletedStage = serde_json::from_slice(&bytes).map_err(|_| "更新清理凭证无效")?;
    if !valid_hash(&receipt.previous_sha256) || !valid_hash(&receipt.sha256) {
        return Err("更新清理凭证缺少校验信息".into());
    }
    Ok(receipt)
}

fn clean_directory(directory: &Path, target: &Path, current: &OnceCell<UpdateResult<String>>) {
    let Ok(guards) = lock_ancestors(directory) else {
        return;
    };
    let Ok(receipt) = read_receipt(directory) else {
        return;
    };
    if receipt.target != target {
        return;
    }
    let Ok(_target) = checked_open(target, false) else {
        return;
    };
    let Ok(files) =
        fs::read_dir(directory).and_then(|entries| entries.collect::<std::io::Result<Vec<_>>>())
    else {
        return;
    };
    if files.len() > 2
        || files.iter().any(|entry| {
            !matches!(entry.file_name().to_str(), Some(RECEIPT | PREVIOUS))
                || !fs::symlink_metadata(entry.path())
                    .is_ok_and(|metadata| ordinary(&metadata, false))
        })
    {
        return;
    }
    if !current
        .get_or_init(|| hash_file(target))
        .as_ref()
        .is_ok_and(|hash| hash == &receipt.sha256)
    {
        return;
    }
    let previous = directory.join(PREVIOUS);
    if previous.exists()
        && (verify_file(&previous, &receipt.previous_sha256).is_err()
            || fs::remove_file(&previous).is_err())
    {
        return;
    }
    // 先删除已验证的旧映像，失败则保留凭证；下次桌面启动只重试这一小批目录。
    if fs::remove_file(directory.join(RECEIPT)).is_err() {
        return;
    }
    drop(guards);
    let _ = fs::remove_dir(directory);
}

/** 桌面启动时有限清理同目录的已完成更新；不递归、不跟随链接、不停止占用进程。 */
pub fn cleanup_staging(target: &Path) {
    let Some(parent) = target.parent() else {
        return;
    };
    let Ok(_parents) = lock_ancestors(parent) else {
        return;
    };
    let Ok(_target) = checked_open(target, false) else {
        return;
    };
    let Ok(entries) = fs::read_dir(parent) else {
        return;
    };
    let current = OnceCell::new();
    for entry in entries.take(MAX_SCAN_ENTRIES).flatten() {
        if entry
            .file_name()
            .to_string_lossy()
            .starts_with(STAGING_PREFIX)
            && entry
                .file_type()
                .is_ok_and(|kind| kind.is_dir() && !kind.is_symlink())
        {
            clean_directory(&entry.path(), target, &current);
        }
    }
}

#[cfg(test)]
#[path = "update_cleanup_tests.rs"]
mod tests;
