//! 只读分段文本预览：文件大小不决定能否查看，每页内存与IPC帧保持有界。
use serde::{Deserialize, Serialize};
use std::{collections::hash_map::DefaultHasher, fs::File, hash::{Hash, Hasher},
    io::{Read, Seek, SeekFrom}, path::Path};
use sha2::{Digest, Sha256};

pub const PAGE_BYTES: usize = 32 * 1024;
pub(crate) const PAGE_LINES: usize = 400;
#[path = "text_file_encoding.rs"]
mod encoding;

#[derive(Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageRequest {
    #[serde(default)] pub offset: u64,
    pub revision: Option<String>,
    pub encoding: Option<String>,
    pub max_characters: Option<usize>,
    pub max_lines: Option<usize>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TextPage {
    pub text: String, pub offset: u64, pub next: Option<u64>, pub total_bytes: u64, pub revision: String,
    pub end: u64, pub encoding: String, pub encoding_guessed: bool,
    pub window_applied: bool,
}

pub(crate) struct SnapshotIdentity<'a> { pub bytes: u64, pub digest: &'a str }

fn verify_snapshot(file: &mut File, expected: &SnapshotIdentity<'_>) -> Result<(), String> {
    if file.metadata().map_err(|_| "无法校验原始内容")?.len() != expected.bytes {
        return Err("原始内容大小校验失败，未展示损坏记录".into());
    }
    let mut digest = Sha256::new();
    let mut remaining = expected.bytes;
    let mut buffer = [0u8; PAGE_BYTES];
    while remaining > 0 {
        let limit = buffer.len().min(remaining as usize);
        let count = file.read(&mut buffer[..limit]).map_err(|_| "原始内容校验读取失败")?;
        if count == 0 { return Err("原始内容在校验时变化".into()); }
        digest.update(&buffer[..count]); remaining -= count as u64;
    }
    if format!("{:x}", digest.finalize()) != expected.digest {
        return Err("原始内容校验失败，未展示损坏记录".into());
    }
    Ok(())
}

fn identity(file: &File) -> Result<String, String> {
    let meta = file.metadata().map_err(|_| "无法读取文件属性")?;
    if !meta.is_file() { return Err("仅支持普通文本文件".into()); }
    let changed = meta.modified().map_err(|_| "无法校验文件修改时间")?
        .duration_since(std::time::UNIX_EPOCH).map_err(|_| "文件修改时间无效")?.as_nanos();
    let handle = same_file::Handle::from_file(file.try_clone().map_err(|_| "无法校验文件身份")?)
        .map_err(|_| "无法校验文件身份")?;
    let mut hash = DefaultHasher::new(); handle.hash(&mut hash);
    Ok(format!("{:x}", Sha256::digest(format!("{}:{changed}:{}", meta.len(), hash.finish()).as_bytes())))
}

fn verify_path(file: &File, path: &Path, canonical: &Path, root: &Path) -> Result<(), String> {
    let current = path.canonicalize().map_err(|_| "文件已变化，请重新打开")?;
    let opened = same_file::Handle::from_file(file.try_clone().map_err(|_| "无法复核文件身份")?).map_err(|_| "无法复核文件身份")?;
    if current != canonical || !current.starts_with(root)
        || opened != same_file::Handle::from_path(&current).map_err(|_| "文件已移动，请重新打开")? {
        return Err("文件身份或授权路径已变化，请重新打开".into());
    }
    Ok(())
}

/// 已授权路径的分页读取；修订仅用于只读混页保护，不作为任何写入授权或完整内容摘要。
pub fn read_page(path: &Path, root: &Path, request: &PageRequest) -> Result<TextPage, String> {
    read_checked_page(path, root, request, None)
}

/// 快照摘要与分页复用同一文件句柄，避免校验后换文件导致错误前像被展示。
pub(crate) fn read_checked_page(path: &Path, root: &Path, request: &PageRequest,
    snapshot: Option<SnapshotIdentity<'_>>) -> Result<TextPage, String> {
    if request.max_characters.is_some_and(|value| value==0 || value>PAGE_BYTES)
        || request.max_lines.is_some_and(|value| value==0 || value>PAGE_LINES) { return Err("文本页字符或行数上限无效".into()); }
    if request.offset > 0 && request.revision.is_none() { return Err("后续分页缺少文件修订，请重新打开".into()); }
    let canonical = path.canonicalize().map_err(|_| "文件不存在或无法访问")?;
    if !canonical.starts_with(root) { return Err("文件超出授权目录".into()); }
    let mut file = File::open(&canonical).map_err(|_| "文件无法读取")?;
    verify_path(&file, path, &canonical, root)?;
    let revision = identity(&file)?;
    if request.revision.as_ref().is_some_and(|saved| saved != &revision) { return Err("文件已变化，请从第一页重新读取".into()); }
    if let Some(expected) = snapshot { verify_snapshot(&mut file, &expected)?; }
    let total = file.metadata().map_err(|_| "无法读取文件属性")?.len();
    if request.offset > total { return Err("文件分页位置无效".into()); }
    file.seek(SeekFrom::Start(0)).map_err(|_| "无法定位文件内容")?;
    let mut head = Vec::with_capacity(PAGE_BYTES);
    let head_limit = if request.encoding.as_deref().is_some_and(|value| !value.is_empty() && value != "auto") { 4 } else { PAGE_BYTES };
    (&mut file).take(head_limit as u64).read_to_end(&mut head).map_err(|_| "文件编码读取失败")?;
    let project_encoding=if request.max_characters.is_some()
        && request.encoding.as_deref().is_none_or(|value| value=="auto" || value.is_empty())
        && encoding_rs::Encoding::for_bom(&head).is_none()
        && (head.contains(&0) || std::str::from_utf8(&head).is_err_and(|error| error.error_len().is_some())) {
            crate::source_files::context_policy::load(root)?.source_encoding
        } else { None };
    let (charset, bom, guessed) = encoding::detect(&head,project_encoding.as_deref().or(request.encoding.as_deref()))?;
    let start = if request.offset == 0 { bom as u64 } else { request.offset };
    if start < bom as u64 { return Err("文本分页位置位于编码标记内".into()); }
    let mut bytes = Vec::with_capacity(PAGE_BYTES);
    if request.offset == 0 { bytes.extend_from_slice(&head[bom..]); }
    else { file.seek(SeekFrom::Start(start)).map_err(|_| "无法定位文件内容")?; }
    let remaining = PAGE_BYTES - bytes.len();
    (&mut file).take(remaining as u64).read_to_end(&mut bytes).map_err(|_| "文件片段读取失败，请重试")?;
    let (text, consumed) = encoding::decode_window(&bytes,charset,start+bytes.len() as u64>=total,
        request.max_characters.unwrap_or(PAGE_BYTES),request.max_lines.unwrap_or(PAGE_LINES))?;
    if consumed == 0 && start < total { return Err("文本分页位置无效，请重新打开".into()); }
    verify_path(&file, path, &canonical, root)?;
    if identity(&file)? != revision {
        return Err("文件在读取期间变化，请重新打开".into());
    }
    let end = start + consumed as u64;
    Ok(TextPage { text, offset: request.offset, next: (end < total).then_some(end), total_bytes: total, revision,
        end, encoding: charset.name().to_owned(), encoding_guessed: guessed,
        window_applied:request.max_characters.is_some() || request.max_lines.is_some() })
}

pub fn workspace_page(workspace: &crate::workspace::WorkspaceState, workspace_path: &str, path: &str,
    request: &PageRequest) -> Result<TextPage, String> {
    let (path, root) = workspace.resolve_read_for(Some(workspace_path), path)?;
    read_page(&path, &root, request)
}

#[tauri::command]
pub fn read_file_page(workspace: tauri::State<'_, crate::workspace::WorkspaceState>, workspace_path: String,
    path: String, request: PageRequest) -> Result<TextPage, String> {
    workspace_page(&workspace, &workspace_path, &path, &request)
}

#[cfg(test)]
#[path = "text_file_page_tests.rs"]
mod tests;
#[cfg(test)]
#[path = "text_file_encoding_tests.rs"]
mod encoding_tests;
