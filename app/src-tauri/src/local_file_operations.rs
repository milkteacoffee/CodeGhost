use super::{link, resolve};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{fs, io::Write, path::{Path, PathBuf}};

const MAX_OPERATION_ENTRIES: usize = 2000;
const MAX_OPERATION_BYTES: u64 = 64 * 1024 * 1024;
const MAX_OPERATION_DEPTH: usize = 32;

#[cfg(test)]
#[path = "local_file_operations_tests.rs"]
mod tests;

fn io(error: std::io::Error) -> String { format!("文件操作未完成：{error}") }

/// 显示层去掉设备前缀后仍复用本地工具的父目录句柄固定与设备路径检查。
fn native_path(path: &Path) -> PathBuf {
    let text = path.to_string_lossy();
    PathBuf::from(text.strip_prefix(r"\\?\").unwrap_or(&text))
}

/// 允许目录内部显式写入，但禁止目录本身被替换；不放宽本地工具的只读样本句柄。
fn pin_directory(path: &Path) -> Result<Vec<fs::File>, String> {
    let path = native_path(path);
    crate::local_tools::files::validate_path(&path)?;
    let mut handles = Vec::new();
    let mut current = PathBuf::new();
    for component in path.components() {
        current.push(component.as_os_str());
        if matches!(component, std::path::Component::Prefix(_)) { continue; }
        if link(&current)? { return Err("拒绝链接目录".into()); }
        let mut options = fs::OpenOptions::new(); options.read(true);
        #[cfg(windows)] {
            use std::os::windows::fs::OpenOptionsExt;
            use windows_sys::Win32::Storage::FileSystem::*;
            options.share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
                .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS);
        }
        let handle = options.open(&current).map_err(io)?;
        crate::local_tools::files::identity(&handle, true)?; handles.push(handle);
    }
    Ok(handles)
}

fn checked_relative(value: &str) -> Result<(), String> {
    if value.is_empty() || value.split(['/', '\\']).any(|part| part.is_empty() || part == "." || part == ".."
        || part.eq_ignore_ascii_case(".git") || part.eq_ignore_ascii_case(".codeghost")
        || part.starts_with(".codeghost-file-trash")) {
        return Err("不能操作根目录、内部记录或含歧义的路径".into());
    }
    Ok(())
}

fn destination(root: &Path, value: &str) -> Result<PathBuf, String> {
    checked_relative(value)?;
    let relative = Path::new(value);
    let parent = relative.parent().ok_or("目标缺少父目录")?;
    let parent = resolve(root, &parent.to_string_lossy())?;
    let target = parent.join(relative.file_name().ok_or("目标名称无效")?);
    crate::local_tools::files::validate_path(&native_path(&target))?;
    if fs::symlink_metadata(&target).is_ok() { return Err("目标已存在，不会覆盖，请更换名称".into()); }
    Ok(target)
}

struct Scan { digest: Sha256, entries: usize, bytes: u64 }
fn scan(root: &Path, relative: &str, state: &mut Scan, depth: usize) -> Result<(), String> {
    if depth > MAX_OPERATION_DEPTH || state.entries >= MAX_OPERATION_ENTRIES { return Err("目录过大或过深，请分批操作".into()); }
    let path = resolve(root, relative)?;
    let meta = fs::metadata(&path).map_err(io)?;
    state.entries += 1;
    state.digest.update(relative.as_bytes()); state.digest.update([u8::from(meta.is_dir())]);
    if meta.is_dir() {
        let pinned = crate::local_tools::files::pin(&native_path(&path), true)?;
        state.digest.update(crate::local_tools::files::identity(&pinned.file, true)?.as_bytes());
        let mut children = Vec::new();
        for child in fs::read_dir(&path).map_err(io)?.take(MAX_OPERATION_ENTRIES + 1) {
            children.push(child.map_err(io)?.path());
        }
        if children.len() > MAX_OPERATION_ENTRIES { return Err("目录过大，请分批操作".into()); }
        children.sort();
        for child in children {
            let relative = child.strip_prefix(root).map_err(|_| "文件超出授权范围")?.to_string_lossy();
            checked_relative(&relative)?; scan(root, &relative, state, depth + 1)?;
        }
    } else {
        state.bytes = state.bytes.checked_add(meta.len()).ok_or("文件大小无效")?;
        if !meta.is_file() || state.bytes > MAX_OPERATION_BYTES { return Err("操作超过64MiB，请分批操作".into()); }
        let loaded = crate::local_tools::files::load(&native_path(&path), MAX_OPERATION_BYTES as usize)?;
        state.digest.update(loaded.source.identity.as_bytes()); state.digest.update(loaded.source.sha256.as_bytes());
    }
    Ok(())
}

fn fingerprint(root: &Path, relative: &str) -> Result<String, String> {
    let mut state = Scan { digest: Sha256::new(), entries: 0, bytes: 0 };
    scan(root, relative, &mut state, 0)?;
    Ok(format!("{:x}", state.digest.finalize()))
}

fn copy_tree(root: &Path, paths: (&Path, &Path), state: &mut Scan, depth: usize) -> Result<(), String> {
    let (source, target) = paths;
    state.entries += 1;
    if depth > MAX_OPERATION_DEPTH || state.entries > MAX_OPERATION_ENTRIES || link(source)? {
        return Err("目录过大、过深或包含链接，已停止复制".into());
    }
    let relative = source.strip_prefix(root).map_err(|_| "源文件超出授权范围")?.to_string_lossy();
    let source = resolve(root, &relative)?;
    if source.is_dir() {
        fs::create_dir(target).map_err(io)?;
        for child in fs::read_dir(&source).map_err(io)?.take(MAX_OPERATION_ENTRIES + 1) {
            let child = child.map_err(io)?;
            copy_tree(root, (&child.path(), &target.join(child.file_name())), state, depth + 1)?;
        }
    } else {
        let loaded = crate::local_tools::files::load(&native_path(&source), MAX_OPERATION_BYTES as usize)?;
        state.bytes += loaded.bytes.len() as u64;
        if state.bytes > MAX_OPERATION_BYTES { return Err("操作超过64MiB，请分批操作".into()); }
        let mut output = fs::OpenOptions::new().write(true).create_new(true).open(target).map_err(io)?;
        output.write_all(&loaded.bytes).map_err(io)?; output.sync_all().map_err(io)?;
    }
    Ok(())
}

/// Windows 用不共享删除的对象句柄重命名，目标存在则失败，避免路径替换与覆盖。
#[cfg(windows)]
fn rename_exact(source: &Path, target: &Path) -> Result<(), String> {
    use std::os::windows::{ffi::OsStrExt, fs::OpenOptionsExt, io::AsRawHandle};
    use windows_sys::Win32::Storage::FileSystem::*;
    let directory = source.is_dir();
    let file = fs::OpenOptions::new().read(true).access_mode(0x80000000 | 0x00010000)
        .share_mode(FILE_SHARE_READ).custom_flags(FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS)
        .open(source).map_err(|error| format!("无法固定操作对象：{error}"))?;
    crate::local_tools::files::identity(&file, directory)?;
    let name: Vec<u16> = target.as_os_str().encode_wide().collect();
    let offset = std::mem::offset_of!(FILE_RENAME_INFO, FileName);
    let size = offset + name.len() * 2;
    let mut buffer = vec![0usize; (size + std::mem::size_of::<usize>() - 1) / std::mem::size_of::<usize>()];
    let info = buffer.as_mut_ptr() as *mut FILE_RENAME_INFO;
    unsafe {
        (*info).FileNameLength = (name.len() * 2) as u32;
        std::ptr::copy_nonoverlapping(name.as_ptr(), (*info).FileName.as_mut_ptr(), name.len());
        if SetFileInformationByHandle(file.as_raw_handle() as _, FileRenameInfo, info as _, size as u32) == 0 {
            return Err(format!("无法重命名已固定对象：{}", std::io::Error::last_os_error()));
        }
    }
    Ok(())
}

#[cfg(not(windows))]
fn rename_exact(_source: &Path, _target: &Path) -> Result<(), String> {
    Err("此平台暂不支持文件管理写操作，请使用系统文件管理器".into())
}

/// 先生成私有复制候选，再复核源内容并无覆盖地采用；任一阶段失败均清理候选。
fn copy_verified(root: &Path, relative: &str, destination: &Path, before: &str) -> Result<Value, String> {
    let source = root.join(relative);
    let staging = tempfile::Builder::new().prefix(".codeghost-copy-").tempdir_in(root)
        .map_err(|error| format!("无法准备复制目录：{error}"))?;
    let staged = staging.path().join("content");
    copy_tree(root, (&source, &staged), &mut Scan { digest: Sha256::new(), entries: 0, bytes: 0 }, 0)
        .map_err(|error| format!("复制文件失败：{error}"))?;
    if fingerprint(root, relative)? != before { return Err("复制时源文件变化，复制结果未采用，请重试".into()); }
    rename_exact(&staged, destination).map_err(|error| format!("复制结果未采用：{error}"))?;
    Ok(json!({"completed":true}))
}

/// 操作须携带准备阶段的内容指纹；复制不覆盖，删除移动到授权目录的可恢复区。
pub fn execute(root: &Path, request: &Value) -> Result<Value, String> {
    let canonical_root = root.canonicalize().map_err(io)?;
    let root = canonical_root.as_path();
    let action = request["action"].as_str().ok_or("文件操作无效")?;
    let relative = request["path"].as_str().unwrap_or("");
    let target = request["target"].as_str().unwrap_or("");
    let _root_pin = pin_directory(root)?;
    if action == "createFile" || action == "createFolder" {
        let path = destination(root, target)?;
        let _parent = pin_directory(path.parent().ok_or("缺少目录")?)?;
        if action == "createFile" { fs::OpenOptions::new().write(true).create_new(true).open(path).map_err(io)?; }
        else { fs::create_dir(path).map_err(io)?; }
        return Ok(json!({"completed":true}));
    }
    checked_relative(relative)?;
    let source = resolve(root, relative)?;
    if action == "prepare" { return Ok(json!({"fingerprint":fingerprint(root, relative)?})); }
    let _parent = pin_directory(source.parent().ok_or("缺少目录")?)?;
    let before = fingerprint(root, relative)?;
    if request["fingerprint"].as_str() != Some(before.as_str()) { return Err("文件已变化，请重新打开菜单后操作".into()); }
    if action == "delete" {
        let trash = root.join(".codeghost-file-trash");
        if !trash.exists() { fs::create_dir(&trash).map_err(io)?; }
        if link(&trash)? { return Err("恢复区包含链接，已停止删除".into()); }
        let _trash = pin_directory(&trash)?;
        let mut random = [0u8; 16]; getrandom::fill(&mut random).map_err(|_| "无法创建恢复记录")?;
        let id: String = random.iter().map(|byte| format!("{byte:02x}")).collect();
        let name = format!("{}-{}", id, source.file_name().unwrap_or_default().to_string_lossy());
        let recovery = trash.join(name);
        rename_exact(&source, &recovery)?;
        return Ok(json!({"completed":true,"recoveryPath":recovery.to_string_lossy()}));
    }
    if !["copy", "move", "rename"].contains(&action) { return Err("不支持的文件操作".into()); }
    let destination = destination(root, target)?;
    if destination.starts_with(&source) { return Err("不能将目录放入自身内部".into()); }
    let _destination = pin_directory(destination.parent().ok_or("缺少目录")?)?;
    if action != "copy" { rename_exact(&source, &destination)?; return Ok(json!({"completed":true})); }
    copy_verified(root, relative, &destination, &before)
}
