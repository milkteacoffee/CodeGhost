use super::{
    checked_open, copy_verified, ensure_directory, hash_file, lock_ancestors, valid_hash,
    valid_version, verify_file, MAX_UPDATE_BYTES,
};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

type RecoveryResult<T> = Result<T, String>;
const MAX_POINTS: usize = 2;
const MAX_SCAN: usize = 32;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RestorePoint {
    pub schema_version: u32,
    pub version: String,
    pub sha256: String,
    pub bytes: u64,
    pub created_at: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Catalog {
    pub points: Vec<RestorePoint>,
    pub unavailable: usize,
    pub retention: usize,
}

fn point_path(root: &Path, id: &str) -> RecoveryResult<PathBuf> {
    if !root.is_absolute() || !valid_hash(id) {
        return Err("恢复点标识或目录无效".into());
    }
    Ok(root.join(id))
}

/// 恢复点只包含可执行文件和固定清单；任何链接、额外文件或校验不符均拒绝使用。
pub fn read(root: &Path, id: &str) -> RecoveryResult<RestorePoint> {
    let directory = point_path(root, id)?;
    let _parents = lock_ancestors(&directory)?;
    let names: Vec<_> = fs::read_dir(&directory)
        .map_err(|_| "恢复点目录不可读")?
        .take(3)
        .collect::<Result<Vec<_>, _>>()
        .map_err(|_| "恢复点目录不可读")?;
    if names.len() != 2
        || names.iter().any(|item| {
            !matches!(
                item.file_name().to_str(),
                Some("point.json" | "package.exe")
            )
        })
    {
        return Err("恢复点包含未知文件，未使用或清理".into());
    }
    let mut raw = Vec::new();
    checked_open(&directory.join("point.json"), false)?
        .take(4097)
        .read_to_end(&mut raw)
        .map_err(|_| "恢复点清单不可读")?;
    if raw.len() > 4096 {
        return Err("恢复点清单过大".into());
    }
    let point: RestorePoint = serde_json::from_slice(&raw).map_err(|_| "恢复点清单无效")?;
    if point.schema_version != 1
        || !valid_version(&point.version)
        || point.sha256 != id
        || point.created_at == 0
        || !(2..=MAX_UPDATE_BYTES).contains(&point.bytes)
    {
        return Err("恢复点版本或身份无效".into());
    }
    let package = checked_open(&directory.join("package.exe"), false)?;
    if package.metadata().map_err(|_| "恢复点文件不可读")?.len() != point.bytes {
        return Err("恢复点大小不符".into());
    }
    verify_file(&directory.join("package.exe"), &point.sha256)?;
    Ok(point)
}

/// 只扫描固定的应用恢复目录，损坏项单独计数，不掩盖为“没有备份”。
pub fn list(root: &Path) -> RecoveryResult<Catalog> {
    if !root.is_absolute() {
        return Err("恢复目录必须为绝对路径".into());
    }
    if !root.exists() {
        return Ok(Catalog {
            points: Vec::new(),
            unavailable: 0,
            retention: MAX_POINTS,
        });
    }
    let _parents = lock_ancestors(root)?;
    let entries: Vec<_> = fs::read_dir(root)
        .map_err(|_| "恢复目录不可读")?
        .take(MAX_SCAN + 1)
        .collect::<Result<Vec<_>, _>>()
        .map_err(|_| "恢复目录不可读")?;
    if entries.len() > MAX_SCAN {
        return Err("恢复目录条目过多，已停止扫描；请导出诊断联系支持".into());
    }
    let mut catalog = Catalog {
        points: Vec::new(),
        unavailable: 0,
        retention: MAX_POINTS,
    };
    for entry in entries {
        let id = entry.file_name().to_string_lossy().to_string();
        if !valid_hash(&id) {
            continue;
        }
        match read(root, &id) {
            Ok(point) => catalog.points.push(point),
            Err(_) => catalog.unavailable += 1,
        }
    }
    catalog.points.sort_by(|a, b| {
        b.created_at
            .cmp(&a.created_at)
            .then_with(|| a.sha256.cmp(&b.sha256))
    });
    Ok(catalog)
}

/// 创建当前安装包的独立恢复点，先完成全文件校验再发布；同散列重复操作不重复占空间。
pub fn create(root: &Path, source: &Path, version: &str) -> RecoveryResult<RestorePoint> {
    create_impl(root, source, version, true)
}

/// 回退准备保留已有目标点；助手失败后仍能离线重试，正常更新再执行两点保留策略。
pub fn create_for_rollback(
    root: &Path,
    source: &Path,
    version: &str,
) -> RecoveryResult<RestorePoint> {
    create_impl(root, source, version, false)
}

fn create_impl(
    root: &Path,
    source: &Path,
    version: &str,
    prune_old: bool,
) -> RecoveryResult<RestorePoint> {
    if !root.is_absolute() {
        return Err("恢复目录必须为绝对路径".into());
    }
    if !valid_version(version) {
        return Err("当前产品版本无效，未创建恢复点".into());
    }
    let _parents = ensure_directory(root)?;
    let sha256 = hash_file(source)?;
    let destination = point_path(root, &sha256)?;
    if destination.exists() {
        let saved = read(root, &sha256)?;
        if saved.version != version {
            return Err("相同程序散列对应的版本标签不一致，未覆盖恢复点".into());
        }
        if prune_old {
            prune(root, &saved.sha256);
        }
        return Ok(saved);
    }
    let staging = tempfile::Builder::new()
        .prefix(".restore-point-")
        .tempdir_in(root)
        .map_err(|_| "无法创建恢复点暂存目录")?;
    copy_verified(source, &staging.path().join("package.exe"), &sha256)?;
    let bytes = fs::metadata(staging.path().join("package.exe"))
        .map_err(|_| "无法读取恢复点大小")?
        .len();
    let created_at = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| "系统时间无效")?
        .as_millis() as u64;
    let point = RestorePoint {
        schema_version: 1,
        version: version.into(),
        sha256,
        bytes,
        created_at,
    };
    let raw = serde_json::to_vec(&point).map_err(|_| "无法生成恢复点清单")?;
    use std::io::Write;
    let mut file = fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(staging.path().join("point.json"))
        .map_err(|_| "无法保存恢复点清单")?;
    file.write_all(&raw)
        .and_then(|_| file.sync_all())
        .map_err(|_| "恢复点尚未保存到磁盘")?;
    drop(file);
    fs::rename(staging.path(), &destination).map_err(|_| "恢复点发布失败，原程序未改变")?;
    let saved = read(root, &point.sha256)?;
    if prune_old {
        prune(root, &saved.sha256);
    }
    Ok(saved)
}

fn prune(root: &Path, keep: &str) {
    let Ok(catalog) = list(root) else {
        return;
    };
    let mut retained = 1;
    for point in catalog.points {
        if point.sha256 == keep {
            continue;
        }
        if retained < MAX_POINTS {
            retained += 1;
            continue;
        }
        if read(root, &point.sha256).is_err() {
            continue;
        }
        let Ok(directory) = point_path(root, &point.sha256) else {
            continue;
        };
        // 固定两文件白名单，不递归删除；占用或身份变化时保留原点。
        if fs::remove_file(directory.join("package.exe")).is_ok()
            && fs::remove_file(directory.join("point.json")).is_ok()
        {
            let _ = fs::remove_dir(directory);
        }
    }
}

/// 把已核验的本地版本放入既有更新事务，不接受外部路径或URL。
pub fn stage(root: &Path, id: &str, destination: &Path) -> RecoveryResult<RestorePoint> {
    let point = read(root, id)?;
    copy_verified(
        &point_path(root, id)?.join("package.exe"),
        destination,
        &point.sha256,
    )?;
    Ok(point)
}

/// 用户另存只能创建普通EXE新文件，拒绝父目录跳转、设备流语法及链接目录。
fn invalid_export_component(value: &std::ffi::OsStr) -> bool {
    let Some(text) = value.to_str() else {
        return true;
    };
    let base = text.split('.').next().unwrap_or("").to_ascii_uppercase();
    text.contains(':')
        || text.chars().any(char::is_control)
        || text.ends_with('.')
        || text.ends_with(' ')
        || matches!(
            base.as_str(),
            "CON"
                | "PRN"
                | "AUX"
                | "NUL"
                | "COM1"
                | "COM2"
                | "COM3"
                | "COM4"
                | "COM5"
                | "COM6"
                | "COM7"
                | "COM8"
                | "COM9"
                | "LPT1"
                | "LPT2"
                | "LPT3"
                | "LPT4"
                | "LPT5"
                | "LPT6"
                | "LPT7"
                | "LPT8"
                | "LPT9"
        )
}

pub fn export_package(root: &Path, id: &str, destination: &Path) -> RecoveryResult<RestorePoint> {
    use std::path::Component;
    if !destination.is_absolute()
        || !destination
            .extension()
            .and_then(|value| value.to_str())
            .is_some_and(|value| value.eq_ignore_ascii_case("exe"))
        || destination.components().any(|part| match part {
            Component::ParentDir => true,
            Component::Normal(value) => invalid_export_component(value),
            _ => false,
        })
    {
        return Err("恢复包必须另存为普通EXE新文件，不能使用路径跳转或设备流".into());
    }
    let _parents = lock_ancestors(destination.parent().ok_or("另存目录无效")?)?;
    stage(root, id, destination)
}

#[cfg(test)]
#[path = "recovery_tests.rs"]
mod tests;
