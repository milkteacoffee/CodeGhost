use crate::{
    guard,
    model::{self, Manifest, Payload},
    Result,
};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::fs::{self, File, OpenOptions};
use std::io::{Cursor, Read, Write};
use std::path::Path;

pub type Progress<'callback> = dyn FnMut(&str, u64, u64) -> Result<()> + 'callback;

fn zip_entry(entry: &zip::read::ZipFile<'_>, asset: &model::Asset) -> Result<()> {
    let expected = format!("CodeGhost/{}", asset.path);
    let mode = entry.unix_mode().unwrap_or(0) & 0o170000;
    if entry.name_raw() != expected.as_bytes()
        || entry.is_dir()
        || entry.is_symlink()
        || entry.encrypted()
        || !matches!(mode, 0 | 0o100000)
        || entry.size() != asset.bytes
        || !matches!(
            entry.compression(),
            zip::CompressionMethod::Stored | zip::CompressionMethod::Deflated
        )
        || entry.enclosed_name().is_none()
    {
        return Err("内置归档包含不安全或身份不符的文件".into());
    }
    Ok(())
}

pub fn extract(payload: &Payload<'_>, root: &Path, progress: &mut Progress<'_>) -> Result<()> {
    let mut archive =
        zip::ZipArchive::new(Cursor::new(payload.archive)).map_err(|_| "内置ZIP结构无效")?;
    if archive.len() != payload.manifest.files.len() {
        return Err("内置ZIP文件数量不符".into());
    }
    let total = payload.manifest.files.iter().map(|asset| asset.bytes).sum();
    let mut done = 0u64;
    for (index, asset) in payload.manifest.files.iter().enumerate() {
        progress("正在准备运行文件", done, total)?;
        let mut entry = archive.by_index(index).map_err(|_| "无法读取内置ZIP文件")?;
        zip_entry(&entry, asset)?;
        let parent = Path::new(&asset.path)
            .parent()
            .ok_or("内置路径没有父目录")?;
        let parts: Vec<_> = parent.iter().filter_map(|part| part.to_str()).collect();
        let _parent_guard = guard::directory(root, &parts)?;
        let mut output = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(root.join(&asset.path))
            .map_err(|_| "无法写入运行文件，请检查磁盘余量及权限；未运行任何未验证文件")?;
        let mut hash = Sha256::new();
        let mut written = 0u64;
        let mut buffer = [0u8; 65536];
        loop {
            let count = entry
                .read(&mut buffer)
                .map_err(|_| "内置文件解压或CRC校验失败")?;
            if count == 0 {
                break;
            }
            written += count as u64;
            if written > asset.bytes {
                return Err("内置文件解压大小超限".into());
            }
            output
                .write_all(&buffer[..count])
                .map_err(|_| "写入便携文件失败，请检查磁盘余量及权限")?;
            hash.update(&buffer[..count]);
            done += count as u64;
            progress("正在准备运行文件", done, total)?;
        }
        if written != asset.bytes || format!("{:x}", hash.finalize()) != asset.sha256 {
            return Err("解压后的运行文件散列不符，未启动应用".into());
        }
        output
            .sync_all()
            .map_err(|_| "无法持久化运行文件，未激活本次缓存")?;
    }
    Ok(())
}

struct Tree {
    names: HashMap<String, usize>,
    handles: Vec<File>,
    expected_files: HashSet<String>,
    expected_directories: HashSet<String>,
}

fn collect(
    root: &Path,
    relative: &str,
    tree: &mut Tree,
    progress: &mut Progress<'_>,
) -> Result<()> {
    let total = (tree.expected_files.len() + tree.expected_directories.len()) as u64;
    progress("正在检查运行目录", tree.handles.len() as u64, total)?;
    if relative.split('/').count() > 32 {
        return Err("缓存目录嵌套超限".into());
    }
    let path = root.join(relative);
    if tree.handles.len() > model::MAX_FILES * 3 {
        return Err("便携缓存目录数量超限".into());
    }
    tree.handles.push(guard::open(&path, true)?);
    progress("正在检查运行目录", tree.handles.len() as u64, total)?;
    for entry in fs::read_dir(path).map_err(|_| "无法列出便携缓存目录")? {
        progress("正在检查运行目录", tree.handles.len() as u64, total)?;
        let entry = entry.map_err(|_| "无法读取便携缓存项目")?;
        let name = entry
            .file_name()
            .into_string()
            .map_err(|_| "便携缓存文件名无效")?;
        let child = if relative.is_empty() {
            name
        } else {
            format!("{relative}/{name}")
        };
        if !model::valid_path(&child) {
            return Err("便携缓存路径无效".into());
        }
        let directory = tree.expected_directories.contains(&child);
        if !directory && !tree.expected_files.contains(&child) {
            return Err("便携缓存含未批准的文件或目录".into());
        }
        if directory {
            collect(root, &child, tree, progress)?;
        } else {
            let index = tree.handles.len();
            tree.handles.push(guard::open(&entry.path(), false)?);
            if tree.names.insert(child, index).is_some() || tree.names.len() > model::MAX_FILES {
                return Err("缓存文件数量或身份无效".into());
            }
            progress("正在检查运行目录", tree.handles.len() as u64, total)?;
        }
    }
    Ok(())
}

pub fn verify(root: &Path, manifest: &Manifest, progress: &mut Progress<'_>) -> Result<Vec<File>> {
    let mut directories = HashSet::from([String::new()]);
    for asset in &manifest.files {
        let mut path = asset.path.as_str();
        while let Some((parent, _)) = path.rsplit_once('/') {
            directories.insert(parent.to_owned());
            path = parent;
        }
    }
    let mut tree = Tree {
        names: HashMap::new(),
        handles: Vec::new(),
        expected_files: manifest
            .files
            .iter()
            .map(|asset| asset.path.clone())
            .collect(),
        expected_directories: directories,
    };
    collect(root, "", &mut tree, progress)?;
    if tree.names.len() != manifest.files.len() {
        return Err("便携缓存文件数量不符".into());
    }
    let total = manifest.files.iter().map(|asset| asset.bytes).sum();
    let mut done = 0u64;
    let mut buffer = vec![0u8; 262144];
    for asset in &manifest.files {
        let index = tree.names.get(&asset.path).ok_or("便携缓存缺少必要文件")?;
        let file = &mut tree.handles[*index];
        if file.metadata().map_err(|_| "无法检查便携缓存大小")?.len() != asset.bytes {
            return Err("便携缓存文件大小不符".into());
        }
        let hash = guard::digest_buffered(file, &mut buffer, |bytes| {
            done += bytes;
            progress("正在验证运行文件", done, total)
        })?;
        if hash != asset.sha256 {
            return Err("便携缓存文件被修改，需要从内置载荷恢复".into());
        }
    }
    Ok(tree.handles)
}
