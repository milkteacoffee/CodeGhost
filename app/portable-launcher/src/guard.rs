use crate::Result;
use sha2::{Digest, Sha256};
use std::fs::{self, File, OpenOptions};
use std::io::Read;
use std::path::{Component, Path, PathBuf};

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

pub fn open(path: &Path, directory: bool) -> Result<File> {
    #[cfg(not(windows))]
    {
        let metadata =
            fs::symlink_metadata(path).map_err(|_| "无法读取便携缓存文件，请检查磁盘及权限")?;
        if !ordinary(&metadata, directory) {
            return Err("便携缓存包含链接或类型不符的路径".into());
        }
    }
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options
            .share_mode(if directory { 3 } else { 1 })
            .custom_flags(0x00200000 | 0x02000000 | if directory { 0 } else { 0x08000000 });
    }
    let file = options
        .open(path)
        .map_err(|_| "无法锁定便携缓存，文件可能正在被修改")?;
    if !ordinary(
        &file.metadata().map_err(|_| "无法核实便携文件身份")?,
        directory,
    ) {
        return Err("便携缓存路径类型与清单不符、包含链接或在检查期间发生变化".into());
    }
    Ok(file)
}

pub fn ancestors(path: &Path) -> Result<Vec<File>> {
    if !path.is_absolute()
        || path
            .components()
            .any(|part| matches!(part, Component::ParentDir | Component::CurDir))
    {
        return Err("便携缓存必须使用绝对本地目录".into());
    }
    #[cfg(windows)]
    if path.components().any(|part| matches!(part, Component::Prefix(prefix)
        if !matches!(prefix.kind(), std::path::Prefix::Disk(_) | std::path::Prefix::VerbatimDisk(_)))) {
        return Err("便携缓存不支持网络或设备路径".into());
    }
    path.ancestors()
        .map(|ancestor| open(ancestor, true))
        .collect()
}

pub struct Directory {
    pub path: PathBuf,
    pub handles: Vec<File>,
}

pub fn directory(parent: &Path, parts: &[&str]) -> Result<Directory> {
    let mut path = parent.to_path_buf();
    let mut handles = ancestors(parent)?;
    for part in parts {
        if !crate::model::valid_path(part) || part.contains('/') {
            return Err("缓存目录名称无效".into());
        }
        path.push(part);
        match fs::create_dir(&path) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(_) => return Err("无法创建用户便携缓存目录，请检查磁盘余量及写入权限".into()),
        }
        handles.push(open(&path, true)?);
    }
    Ok(Directory { path, handles })
}

pub fn digest(file: &mut File, progress: impl FnMut(u64) -> Result<()>) -> Result<String> {
    digest_buffered(file, &mut [0u8; 65536], progress)
}

pub fn digest_buffered(
    file: &mut File,
    bytes: &mut [u8],
    mut progress: impl FnMut(u64) -> Result<()>,
) -> Result<String> {
    if bytes.is_empty() {
        return Err("校验读取缓冲区不能为空".into());
    }
    let mut hash = Sha256::new();
    loop {
        let count = file.read(bytes).map_err(|_| "读取便携缓存失败")?;
        if count == 0 {
            break;
        }
        hash.update(&bytes[..count]);
        progress(count as u64)?;
    }
    Ok(format!("{:x}", hash.finalize()))
}

pub fn transaction_lock(root: &Path) -> Result<File> {
    let path = root.join(".prepare.lock");
    match fs::symlink_metadata(&path) {
        Ok(metadata) if !ordinary(&metadata, false) => return Err("便携准备锁类型无效".into()),
        Ok(_) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(_) => return Err("无法核实便携准备锁".into()),
    }
    let mut options = OpenOptions::new();
    options.read(true).write(true).create(true).truncate(false);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.share_mode(3).custom_flags(0x00200000);
    }
    let file = options.open(path).map_err(|_| "无法创建便携准备锁")?;
    if !ordinary(&file.metadata().map_err(|_| "无法检查便携准备锁")?, false) {
        return Err("便携准备锁含链接或特殊文件".into());
    }
    Ok(file)
}
