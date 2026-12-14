use crate::{
    archive::{self, Progress},
    guard::{self, Directory},
    model::Payload,
    Result,
};
use fs2::FileExt;
use std::{
    fs,
    path::PathBuf,
    thread,
    time::{Duration, Instant},
};

const LOCK_TIMEOUT: Duration = Duration::from_secs(30);
const LOCK_POLL: Duration = Duration::from_millis(50);

pub struct Prepared {
    pub directory: PathBuf,
    pub archive_sha256: String,
    pub reused: bool,
    pub recovered: bool,
    pub handles: Vec<fs::File>,
}

pub fn wait_lock(file: &fs::File, timeout: Duration, progress: &mut Progress<'_>) -> Result<()> {
    let started = Instant::now();
    loop {
        match file.try_lock_exclusive() {
            Ok(()) => return Ok(()),
            Err(error) if error.raw_os_error() == fs2::lock_contended_error().raw_os_error() => {}
            Err(_) => return Err("无法取得便携缓存准备锁".into()),
        }
        progress("正在等待另一个准备进程", 0, 0)?;
        if started.elapsed() >= timeout {
            return Err("便携缓存准备等待超时，请稍后重试".into());
        }
        thread::sleep(LOCK_POLL);
    }
}

fn reusable(
    root: &std::path::Path,
    payload: &Payload<'_>,
    progress: &mut Progress<'_>,
) -> Result<Option<Vec<fs::File>>> {
    let mut stopped = None;
    let result = archive::verify(root, &payload.manifest, &mut |phase, done, total| {
        let result = progress(phase, done, total);
        if let Err(error) = &result {
            stopped = Some(error.clone());
        }
        result
    });
    if let Some(error) = stopped {
        return Err(error);
    }
    Ok(result.ok())
}

pub fn prepare(
    payload: &Payload<'_>,
    mut base: Directory,
    progress: &mut Progress<'_>,
) -> Result<Prepared> {
    let lock = guard::transaction_lock(&base.path)?;
    wait_lock(&lock, LOCK_TIMEOUT, progress)?;
    let destination = base.path.join(&payload.manifest.archive_sha256);
    if destination
        .try_exists()
        .map_err(|_| "无法检查当前便携缓存")?
    {
        if let Some(mut handles) = reusable(&destination, payload, progress)? {
            handles.append(&mut base.handles);
            return Ok(Prepared {
                directory: destination,
                archive_sha256: payload.manifest.archive_sha256.clone(),
                reused: true,
                recovered: false,
                handles,
            });
        }
        progress("缓存异常，正在从内置载荷恢复", 0, 0)?;
    }
    progress("正在准备独立运行目录", 0, 0)?;
    let staging = tempfile::Builder::new()
        .prefix(".prepare-")
        .tempdir_in(&base.path)
        .map_err(|_| "无法创建临时运行目录，请检查磁盘余量及权限")?
        .keep();
    let staging_guard = guard::open(&staging, true)?;
    archive::extract(payload, &staging, progress)?;
    drop(archive::verify(&staging, &payload.manifest, progress)?);
    drop(staging_guard);
    let recovered = destination
        .try_exists()
        .map_err(|_| "无法检查待恢复的缓存")?;
    if recovered {
        drop(guard::open(&destination, true)?);
        let suffix = staging
            .file_name()
            .and_then(|name| name.to_str())
            .ok_or("准备目录名称无效")?;
        let quarantine = base.path.join(format!(
            "{}.quarantine{suffix}",
            payload.manifest.archive_sha256
        ));
        fs::rename(&destination, quarantine)
            .map_err(|_| "原缓存正在使用或无法隔离；已保留旧文件和新候选，请退出应用后重试")?;
    }
    fs::rename(&staging, &destination)
        .map_err(|_| "无法激活便携运行目录，旧文件及临时证据均保留")?;
    let mut handles = archive::verify(&destination, &payload.manifest, progress)?;
    handles.append(&mut base.handles);
    Ok(Prepared {
        directory: destination,
        archive_sha256: payload.manifest.archive_sha256.clone(),
        reused: false,
        recovered,
        handles,
    })
}

#[cfg(test)]
#[path = "cache_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "cache_inventory_tests.rs"]
mod inventory_tests;
