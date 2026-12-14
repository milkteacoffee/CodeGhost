use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    path::{Component, Path, PathBuf},
};

pub const MAX_UPDATE_BYTES: u64 = 80_000_000;
pub const CONFIG_URL: &str = "https://modelghost.cn/api/public/client-config/codeghost";
pub const DOWNLOAD_URL: &str = "https://modelghost.cn/downloads/CodeGhost.exe";
#[path = "update_signature.rs"]
pub mod signature;
#[path = "recovery.rs"]
pub mod recovery;
#[path = "update_cleanup.rs"]
mod cleanup;
pub use cleanup::cleanup_staging;
type UpdateResult<Value> = std::result::Result<Value, String>;

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Release {
    pub version: String,
    pub sha256: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub manifest_signature: Option<signature::ManifestSignature>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Ticket {
    pub release: Release,
    pub target: PathBuf,
    pub previous_sha256: String,
    pub launcher_pid: u32,
    pub launcher_created: u64,
}

pub fn valid_version(value: &str) -> bool {
    let parts: Vec<_> = value
        .strip_prefix('v')
        .unwrap_or(value)
        .split('.')
        .collect();
    (3..=4).contains(&parts.len())
        && parts.iter().all(|part| {
            !part.is_empty()
                && part.bytes().all(|byte| byte.is_ascii_digit())
                && part.parse::<u32>().is_ok()
        })
}

pub fn valid_hash(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())
}

pub fn newer_version(candidate: &str, current: &str) -> bool {
    if !valid_version(candidate) || !valid_version(current) { return false; }
    let numbers = |value: &str| { let mut parts: Vec<u32> = value.trim_start_matches('v').split('.').map(|part| part.parse().unwrap_or(0)).collect(); parts.resize(4, 0); parts };
    numbers(candidate) > numbers(current)
}

pub fn published_release(value: &serde_json::Value) -> UpdateResult<Release> {
    let data = &value["data"];
    let release = &data["release"];
    let version = release["version"].as_str().unwrap_or("");
    let sha256 = release["sha256"]
        .as_str()
        .unwrap_or("")
        .to_ascii_lowercase();
    if value["code"] != 0
        || data["product"] != "codeghost"
        || release["published"] != true
        || release["channel"] != "preview"
        || release["format"] != "portable-exe"
        || release["signed"] != false
        || release["download_url"] != DOWNLOAD_URL
        || !valid_version(version)
        || !valid_hash(&sha256)
    {
        return Err("官网发布清单无效或尚未开放下载，请稍后重新检查".into());
    }
    let candidate = Release {
        version: version.to_owned(),
        sha256,
        manifest_signature: release.get("manifest_signature")
            .map(|raw| serde_json::from_value(raw.clone()).map_err(|_| "发布清单签名格式无效"))
            .transpose()?,
    };
    signature::verify(&candidate)?;
    Ok(candidate)
}

fn ordinary(metadata: &fs::Metadata, directory: bool) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if metadata.file_attributes() & 0x400 != 0 {
            return false;
        }
    }
    !metadata.file_type().is_symlink()
        && metadata.is_dir() == directory
        && (metadata.is_file() || metadata.is_dir())
}

pub fn checked_open(path: &Path, directory: bool) -> UpdateResult<File> {
    let metadata = fs::symlink_metadata(path).map_err(|_| "更新文件不可读，请检查权限")?;
    if !ordinary(&metadata, directory) {
        return Err("更新路径不能是链接或特殊文件".into());
    }
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options
            .share_mode(if directory { 3 } else { 1 })
            .custom_flags(0x00200000 | if directory { 0x02000000 } else { 0 });
    }
    let file = options
        .open(path)
        .map_err(|_| "更新文件正在使用或已变化，请稍后重试")?;
    if !ordinary(
        &file.metadata().map_err(|_| "无法核实更新文件身份")?,
        directory,
    ) {
        return Err("更新路径在读取期间发生变化".into());
    }
    Ok(file)
}

pub fn lock_ancestors(path: &Path) -> UpdateResult<Vec<File>> {
    if !path.is_absolute()
        || path
            .components()
            .any(|part| matches!(part, Component::ParentDir | Component::CurDir))
    {
        return Err("更新仅支持绝对本地路径".into());
    }
    #[cfg(windows)]
    if path.components().any(|part| matches!(part, Component::Prefix(prefix)
        if !matches!(prefix.kind(), std::path::Prefix::Disk(_) | std::path::Prefix::VerbatimDisk(_)))) {
        return Err("更新不支持网络或设备路径".into());
    }
    path.ancestors()
        .map(|ancestor| checked_open(ancestor, true))
        .collect()
}

pub fn hash_file(path: &Path) -> UpdateResult<String> {
    hash_file_progress(path, &mut |_| Ok(()))
}

fn hash_file_progress(
    path: &Path,
    progress: &mut impl FnMut(u64) -> UpdateResult<()>,
) -> UpdateResult<String> {
    let _parents = lock_ancestors(path.parent().ok_or("更新文件缺少目录")?)?;
    let mut file = checked_open(path, false)?;
    let size = file.metadata().map_err(|_| "更新文件不可读")?.len();
    if !(2..=MAX_UPDATE_BYTES).contains(&size) {
        return Err("更新包大小异常".into());
    }
    let mut hash = Sha256::new();
    let mut buffer = [0u8; 65536];
    let mut read_bytes = 0u64;
    loop {
        let count = file.read(&mut buffer).map_err(|_| "读取更新文件失败")?;
        if count == 0 {
            break;
        }
        if read_bytes == 0 && (count < 2 || &buffer[..2] != b"MZ") {
            return Err("更新包不是有效的 Windows EXE".into());
        }
        read_bytes += count as u64;
        if read_bytes > MAX_UPDATE_BYTES {
            return Err("更新包超过大小限制".into());
        }
        hash.update(&buffer[..count]);
        progress(read_bytes)?;
    }
    if read_bytes != size {
        return Err("更新文件在校验期间发生变化".into());
    }
    Ok(format!("{:x}", hash.finalize()))
}

pub fn verify_file(path: &Path, expected: &str) -> UpdateResult<()> {
    if !valid_hash(expected) || hash_file(path)? != expected {
        return Err("更新文件 SHA-256 校验失败，原版本未被替换".into());
    }
    Ok(())
}

fn write_readiness(file: &mut File, value: &str) -> UpdateResult<()> {
    use std::io::{Seek, SeekFrom};
    file.rewind()
        .and_then(|_| file.write_all(value.as_bytes()))
        .and_then(|_| file.set_len(value.len() as u64))
        .and_then(|_| file.seek(SeekFrom::Start(0)))
        .map(|_| ())
        .map_err(|_| "无法写入更新助手进度".into())
}

fn verify_helper_inputs(
    ticket: &Ticket,
    executable: &Path,
    directory: &Path,
    readiness: &mut File,
) -> UpdateResult<()> {
    let mut verified = 0_u64;
    let mut reported = 0_u64;
    for (path, expected) in [
        (executable.to_path_buf(), &ticket.previous_sha256),
        (ticket.target.clone(), &ticket.previous_sha256),
        (directory.join("package.exe"), &ticket.release.sha256),
    ] {
        let mut file_bytes = 0;
        let checksum = hash_file_progress(&path, &mut |bytes| {
            file_bytes = bytes;
            if directory.join("cancel").exists() {
                return Err("更新已取消，原版本未被替换".into());
            }
            let total = verified + bytes;
            if reported == 0 || total.saturating_sub(reported) >= 1024 * 1024 {
                write_readiness(
                    readiness,
                    &format!("checking:{}:{}", ticket.release.sha256, total),
                )?;
                reported = total;
            }
            Ok(())
        })?;
        if !valid_hash(expected) || checksum != *expected {
            return Err("更新文件 SHA-256 校验失败，原版本未被替换".into());
        }
        verified += file_bytes;
    }
    Ok(())
}

pub fn read_readiness(path: &Path) -> UpdateResult<Vec<u8>> {
    if !ordinary(
        &fs::symlink_metadata(path).map_err(|_| "更新进度尚未就绪")?,
        false,
    ) {
        return Err("更新进度文件类型无效".into());
    }
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.share_mode(3).custom_flags(0x00200000);
    }
    let file = options.open(path).map_err(|_| "无法读取更新进度")?;
    if !ordinary(&file.metadata().map_err(|_| "无法核实更新进度")?, false) {
        return Err("更新进度文件类型无效".into());
    }
    let mut value = Vec::new();
    file.take(256)
        .read_to_end(&mut value)
        .map_err(|_| "无法读取更新进度")?;
    Ok(value)
}

pub fn readiness_progress(value: &[u8], expected: &str) -> Option<u64> {
    let text = std::str::from_utf8(value).ok()?;
    let prefix = format!("checking:{expected}:");
    let counter = text.strip_prefix(&prefix)?.parse::<u64>().ok()?;
    (valid_hash(expected) && counter > 0 && counter <= MAX_UPDATE_BYTES * 3).then_some(counter)
}

pub fn write_ticket(directory: &Path, ticket: &Ticket) -> UpdateResult<()> {
    let mut output = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(directory.join("request.json"))
        .map_err(|_| "无法创建更新请求")?;
    let bytes = serde_json::to_vec(ticket).map_err(|_| "无法生成更新请求")?;
    output
        .write_all(&bytes)
        .and_then(|_| output.sync_all())
        .map_err(|_| "保存更新请求失败".into())
}

fn read_ticket(path: &Path) -> UpdateResult<Ticket> {
    let file = checked_open(path, false)?;
    let mut bytes = Vec::new();
    file.take(16385)
        .read_to_end(&mut bytes)
        .map_err(|_| "读取更新请求失败")?;
    if bytes.len() > 16384 {
        return Err("更新请求大小异常".into());
    }
    let ticket: Ticket = serde_json::from_slice(&bytes).map_err(|_| "更新请求格式无效")?;
    if !valid_version(&ticket.release.version)
        || !valid_hash(&ticket.release.sha256)
        || !valid_hash(&ticket.previous_sha256)
        || ticket.launcher_pid == 0
        || ticket.launcher_created == 0
    {
        return Err("更新请求缺少有效版本或进程身份".into());
    }
    Ok(ticket)
}

// 回退只能使用已登记的本机恢复点，不接受清单或请求自行声明的回退标志。
fn verify_source(directory: &Path, release: &Release) -> UpdateResult<()> {
    if directory.file_name().and_then(|name| name.to_str()).is_some_and(|name| name.starts_with("update-rollback-")) {
        let updates = directory.parent().filter(|p| p.ends_with("updates")).ok_or("回退目录无效")?;
        let root = updates.parent().ok_or("回退目录无效")?.join("recovery-versions");
        let point = recovery::read(&root, &release.sha256)?;
        if point.version != release.version || release.manifest_signature.is_some() {
            return Err("本地恢复点与已选版本不符".into());
        }
        return Ok(());
    }
    signature::verify(release)
}

// Windows 句柄在助手握手前一直拒绝写入和删除，绑定内存中已核对的原始请求。
pub fn lock_helper_inputs(directory: &Path, ticket: &Ticket) -> UpdateResult<Vec<File>> {
    let mut locks = lock_ancestors(directory)?;
    let helper = directory.join("helper.exe");
    let request = directory.join("request.json");
    locks.push(checked_open(&helper, false)?);
    verify_file(&helper, &ticket.previous_sha256)?;
    locks.push(checked_open(&request, false)?);
    if read_ticket(&request)? != *ticket {
        return Err("更新请求已变化，请重新下载".into());
    }
    verify_source(directory, &ticket.release)?;
    Ok(locks)
}

pub fn copy_verified(source: &Path, target: &Path, expected: &str) -> UpdateResult<()> {
    let mut input = checked_open(source, false)?;
    let mut output = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(target)
        .map_err(|_| "无法暂存新版文件，请检查原包目录写入权限")?;
    std::io::copy(
        &mut Read::by_ref(&mut input).take(MAX_UPDATE_BYTES + 1),
        &mut output,
    )
    .map_err(|_| "暂存更新包失败，请检查磁盘空间")?;
    output.sync_all().map_err(|_| "无法写入更新包")?;
    drop(output);
    verify_file(target, expected)
}

pub fn ensure_directory(path: &Path) -> UpdateResult<Vec<File>> {
    if path.exists() {
        return lock_ancestors(path);
    }
    let mut parents = ensure_directory(path.parent().ok_or("更新目录无效")?)?;
    match fs::create_dir(path) {
        Ok(()) => (),
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => (),
        Err(_) => return Err("无法创建更新目录，请检查磁盘空间和权限".into()),
    }
    parents.push(checked_open(path, true)?);
    Ok(parents)
}

pub fn cleanup_completed(root: &Path, keep: &Path) {
    let Ok(entries) = fs::read_dir(root) else {
        return;
    };
    for entry in entries.take(32).flatten() {
        let directory = entry.path();
        if directory == keep
            || !entry.file_name().to_string_lossy().starts_with("update-")
            || !entry
                .file_type()
                .is_ok_and(|kind| kind.is_dir() && !kind.is_symlink())
        {
            continue;
        }
        let Ok(_parents) = lock_ancestors(&directory) else {
            continue;
        };
        let Ok(result) = checked_open(&directory.join("result.json"), false) else {
            continue;
        };
        let mut bytes = Vec::new();
        if result.take(4097).read_to_end(&mut bytes).is_err() || bytes.len() > 4096 {
            continue;
        }
        let Ok(result) = serde_json::from_slice::<serde_json::Value>(&bytes) else {
            continue;
        };
        if result["outcome"] != "updated" {
            continue;
        }
        let Ok(files) =
            fs::read_dir(&directory).and_then(|items| items.collect::<std::io::Result<Vec<_>>>())
        else {
            continue;
        };
        if files.len() > 6
            || files.iter().any(|file| {
                !matches!(
                    file.file_name().to_str(),
                    Some(
                        "helper.exe"
                            | "package.exe"
                            | "request.json"
                            | "ready"
                            | "cancel"
                            | "result.json"
                    )
                ) || !fs::symlink_metadata(file.path())
                    .is_ok_and(|metadata| ordinary(&metadata, false))
            })
        {
            continue;
        }
        let ticket_path = directory.join("request.json");
        let Ok(ticket) = read_ticket(&ticket_path) else {
            continue;
        };
        if verify_file(&directory.join("helper.exe"), &ticket.previous_sha256).is_err() {
            continue;
        }
        if verify_file(&ticket.target, &ticket.release.sha256).is_err() {
            continue;
        }
        drop(_parents);
        if files
            .into_iter()
            .all(|file| fs::remove_file(file.path()).is_ok())
        {
            let _ = fs::remove_dir(directory);
        }
    }
}

#[cfg(windows)]
fn replace(target: &Path, replacement: &Path, backup: &Path) -> UpdateResult<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::ReplaceFileW;
    let target: Vec<_> = target.as_os_str().encode_wide().chain(Some(0)).collect();
    let replacement: Vec<_> = replacement
        .as_os_str()
        .encode_wide()
        .chain(Some(0))
        .collect();
    let backup: Vec<_> = backup.as_os_str().encode_wide().chain(Some(0)).collect();
    if unsafe {
        ReplaceFileW(
            target.as_ptr(),
            replacement.as_ptr(),
            backup.as_ptr(),
            0,
            std::ptr::null(),
            std::ptr::null(),
        )
    } == 0
    {
        return Err("无法替换原免安装包，可能仍在运行或被安全软件占用".into());
    }
    Ok(())
}

#[cfg(not(windows))]
fn replace(_target: &Path, _replacement: &Path, _backup: &Path) -> UpdateResult<()> {
    Err("自动更新仅支持 Windows 免安装版".into())
}

#[cfg(windows)]
fn move_new(source: &Path, target: &Path) -> UpdateResult<()> {
    use std::os::windows::ffi::OsStrExt;
    let source: Vec<_> = source.as_os_str().encode_wide().chain(Some(0)).collect();
    let target: Vec<_> = target.as_os_str().encode_wide().chain(Some(0)).collect();
    if unsafe {
        windows_sys::Win32::Storage::FileSystem::MoveFileW(source.as_ptr(), target.as_ptr())
    } == 0
    {
        return Err("无法恢复原免安装包路径".into());
    }
    Ok(())
}

#[cfg(not(windows))]
fn move_new(source: &Path, target: &Path) -> UpdateResult<()> {
    fs::hard_link(source, target).map_err(|_| "无法恢复原免安装包路径".into())
}

fn restore_original(ticket: &Ticket, directory: &Path, staging: &Path) -> UpdateResult<()> {
    if verify_file(&ticket.target, &ticket.previous_sha256).is_ok() {
        return Ok(());
    }
    if ticket.target.exists() {
        verify_file(&ticket.target, &ticket.release.sha256)?;
    }
    let restore = staging.join("restore.exe");
    copy_verified(
        &directory.join("helper.exe"),
        &restore,
        &ticket.previous_sha256,
    )?;
    if ticket.target.exists() {
        replace(&ticket.target, &restore, &staging.join("failed-new.exe"))?;
    } else {
        move_new(&restore, &ticket.target)?;
    }
    verify_file(&ticket.target, &ticket.previous_sha256)
}

fn recovery_error(ticket: &Ticket, directory: &Path, staging: &Path, reason: &str) -> String {
    if verify_file(&ticket.target, &ticket.previous_sha256).is_ok() {
        return format!("{reason}；原免安装包未改变，请关闭占用程序后重试");
    }
    if restore_original(ticket, directory, staging).is_ok() {
        return format!("{reason}；已恢复原免安装包，请重新打开原程序");
    }
    format!(
        "{reason}且自动恢复未完成，请从 {} 恢复原免安装包",
        directory.join("helper.exe").display()
    )
}

fn apply_files(
    ticket: &Ticket,
    directory: &Path,
    launch: impl FnOnce(&Path) -> UpdateResult<()>,
) -> UpdateResult<()> {
    let parent = ticket.target.parent().ok_or("原免安装包位置无效")?;
    let _parents = lock_ancestors(parent)?;
    verify_file(&ticket.target, &ticket.previous_sha256)?;
    verify_file(&directory.join("helper.exe"), &ticket.previous_sha256)?;
    let staging = tempfile::Builder::new()
        .prefix(".codeghost-update-")
        .tempdir_in(parent)
        .map_err(|_| "原免安装包目录不可写，请移动到可写的本地目录后重试")?;
    let staged = staging.path().join("new.exe");
    copy_verified(
        &directory.join("package.exe"),
        &staged,
        &ticket.release.sha256,
    )?;
    verify_file(&ticket.target, &ticket.previous_sha256)?;
    if let Err(error) = replace(
        &ticket.target,
        &staged,
        &staging.path().join("previous.exe"),
    ) {
        return Err(recovery_error(ticket, directory, staging.path(), &error));
    }
    if verify_file(&ticket.target, &ticket.release.sha256).is_ok() && launch(&ticket.target).is_ok()
    {
        cleanup::complete_staging(staging, ticket);
        return Ok(());
    }
    Err(recovery_error(
        ticket,
        directory,
        staging.path(),
        "新版启动失败",
    ))
}

#[cfg(windows)]
pub struct LauncherProcess(windows_sys::Win32::Foundation::HANDLE);

#[cfg(windows)]
impl LauncherProcess {
    pub fn open(pid: u32) -> UpdateResult<Self> {
        use windows_sys::Win32::System::Threading::{
            OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE,
        };
        let handle = unsafe {
            OpenProcess(
                PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE,
                0,
                pid,
            )
        };
        if handle.is_null() {
            return Err("无法确认原免安装启动器，请重新打开原程序后重试".into());
        }
        Ok(Self(handle))
    }

    pub fn identity(&self, target: &Path) -> UpdateResult<u64> {
        use windows_sys::Win32::{
            Foundation::FILETIME,
            System::Threading::{GetProcessTimes, QueryFullProcessImageNameW},
        };
        let mut times: [FILETIME; 4] = unsafe { std::mem::zeroed() };
        let pointer = times.as_mut_ptr();
        if unsafe {
            GetProcessTimes(
                self.0,
                pointer,
                pointer.add(1),
                pointer.add(2),
                pointer.add(3),
            )
        } == 0
        {
            return Err("无法确认原启动器创建时间".into());
        }
        let mut name = [0u16; 32768];
        let mut length = name.len() as u32;
        if unsafe { QueryFullProcessImageNameW(self.0, 0, name.as_mut_ptr(), &mut length) } == 0 {
            return Err("无法确认原启动器路径".into());
        }
        let path = PathBuf::from(
            String::from_utf16(&name[..length as usize]).map_err(|_| "原启动器路径无效")?,
        );
        if fs::canonicalize(path).ok()
            != Some(fs::canonicalize(target).map_err(|_| "原免安装包不存在")?)
        {
            return Err("原启动器进程与免安装包不一致".into());
        }
        Ok((u64::from(times[0].dwHighDateTime) << 32) | u64::from(times[0].dwLowDateTime))
    }

    fn wait(&self, milliseconds: u32) -> UpdateResult<()> {
        if unsafe {
            windows_sys::Win32::System::Threading::WaitForSingleObject(self.0, milliseconds)
        } != 0
        {
            return Err("等待旧程序退出超时，原版本未替换；请关闭程序后重试".into());
        }
        Ok(())
    }
}

#[cfg(windows)]
impl Drop for LauncherProcess {
    fn drop(&mut self) {
        unsafe {
            windows_sys::Win32::Foundation::CloseHandle(self.0);
        }
    }
}

#[cfg(windows)]
pub fn apply_request(request: &Path) -> UpdateResult<()> {
    let executable = std::env::current_exe().map_err(|_| "无法定位更新助手")?;
    let directory = executable.parent().ok_or("更新助手目录无效")?;
    let _parents = lock_ancestors(directory)?;
    if executable.file_name().and_then(|value| value.to_str()) != Some("helper.exe")
        || request != directory.join("request.json")
    {
        return Err("更新助手请求位置无效".into());
    }
    let ticket = read_ticket(request)?;
    verify_source(directory, &ticket.release)?;
    let process = LauncherProcess::open(ticket.launcher_pid)?;
    if process.identity(&ticket.target)? != ticket.launcher_created {
        return Err("原启动器进程身份已变化".into());
    }
    let mut readiness = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(directory.join("ready"))
        .map_err(|_| "无法创建更新助手进度")?;
    verify_helper_inputs(&ticket, &executable, directory, &mut readiness)?;
    check_target_writable(&ticket.target)?;
    write_readiness(&mut readiness, &ticket.release.sha256)?;
    readiness.sync_all().map_err(|_| "无法确认更新助手已就绪")?;
    drop(readiness);
    let result = process.wait(300000).and_then(|_| {
        if directory.join("cancel").exists() {
            return Err("更新已取消，原版本未被替换".into());
        }
        verify_source(directory, &ticket.release)?;
        apply_files(&ticket, directory, |target| {
            std::process::Command::new(target)
                .current_dir(target.parent().unwrap())
                .spawn()
                .map(|_| ())
                .map_err(|_| "无法启动新版程序".into())
        })
    });
    let report = serde_json::json!({"outcome": if result.is_ok() { "updated" } else { "failed" }, "version": ticket.release.version});
    let _ = fs::write(directory.join("result.json"), report.to_string());
    if result.is_ok() {
        let _ = fs::remove_file(directory.join("package.exe"));
    }
    result
}

fn check_target_writable(target: &Path) -> UpdateResult<()> {
    let parent = target.parent().ok_or("原免安装包位置无效")?;
    let _parents = lock_ancestors(parent)?;
    let _probe = tempfile::Builder::new()
        .prefix(".codeghost-update-check-")
        .tempdir_in(parent)
        .map_err(|_| "原免安装包目录不可写，请移动到可写的本地目录后重试")?;
    Ok(())
}

#[cfg(test)]
#[path = "update_tests.rs"]
mod tests;
