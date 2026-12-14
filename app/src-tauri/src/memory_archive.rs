use std::fs::File;
use std::io::{Cursor, Read, Write};
use std::path::Path;
use zip::{write::SimpleFileOptions, CompressionMethod, ZipArchive, ZipWriter};

pub(crate) const MAX_CONTENT_BYTES: usize = 32 * 1024 * 1024;
const MAX_ARCHIVE_BYTES: usize = MAX_CONTENT_BYTES + 64 * 1024;
const ENTRY: &str = "memory.json";

fn validate_content(content: &str) -> Result<(), String> {
    if content.len() > MAX_CONTENT_BYTES || content.contains('\0') {
        return Err("记忆备份超过32MiB或包含NUL；没有截断处理".into());
    }
    let value: serde_json::Value = serde_json::from_str(content).map_err(|_| "记忆备份不是有效JSON")?;
    if value.get("format").and_then(|value| value.as_str()) != Some("codeghost-memory")
        || !matches!(value.get("version").and_then(|value| value.as_u64()), Some(1 | 2))
    {
        return Err("不支持的记忆备份格式或版本".into());
    }
    Ok(())
}

fn validate_path(path: &Path) -> Result<(), String> {
    if !path.is_absolute() || !path.file_name().and_then(|value| value.to_str())
        .is_some_and(|value| value.to_ascii_lowercase().ends_with(".codeghost-memory.zip"))
    {
        return Err("请选择绝对路径，文件名须以.codeghost-memory.zip结尾".into());
    }
    Ok(())
}

pub(crate) fn write_archive(path: &Path, content: &str) -> Result<(), String> {
    validate_path(path)?;
    validate_content(content)?;
    let parent = path.parent().ok_or("记忆备份目录无效")?;
    let mut staged = tempfile::NamedTempFile::new_in(parent).map_err(|error| format!("无法创建备份临时文件：{error}"))?;
    {
        let mut archive = ZipWriter::new(staged.as_file_mut());
        archive.start_file(ENTRY, SimpleFileOptions::default().compression_method(CompressionMethod::Deflated).unix_permissions(0o600))
            .map_err(|error| format!("无法创建记忆ZIP：{error}"))?;
        archive.write_all(content.as_bytes()).map_err(|error| format!("写入记忆备份失败：{error}"))?;
        archive.finish().map_err(|error| format!("结束记忆备份失败：{error}"))?;
    }
    staged.as_file().sync_all().map_err(|error| format!("刷新记忆备份失败：{error}"))?;
    staged.persist_noclobber(path).map_err(|error| format!("保存记忆备份失败；不会覆盖已有文件，请另选文件名：{}", error.error))?;
    Ok(())
}

fn validate_directory(bytes: &[u8]) -> Result<(), String> {
    let invalid = || "记忆ZIP须只有一个memory.json；拒绝额外条目、目录、注释、分卷或ZIP64".to_string();
    if bytes.len() < 22 || bytes.len() > MAX_ARCHIVE_BYTES { return Err(invalid()); }
    let position = bytes.len() - 22;
    let end = &bytes[position..];
    if end[..4] != *b"PK\x05\x06" || end[4..8] != [0; 4]
        || end[8..12] != [1, 0, 1, 0] || end[20..22] != [0; 2]
    { return Err(invalid()); }
    let size = u32::from_le_bytes(end[12..16].try_into().map_err(|_| invalid())?) as usize;
    let offset = u32::from_le_bytes(end[16..20].try_into().map_err(|_| invalid())?) as usize;
    if size > 4096 || offset.checked_add(size) != Some(position) || size != 46 + ENTRY.len()
        || bytes.get(offset..offset + 4) != Some(b"PK\x01\x02")
    { return Err(invalid()); }
    let header = &bytes[offset..position];
    if u16::from_le_bytes([header[6], header[7]]) > 20 || header[28..30] != (ENTRY.len() as u16).to_le_bytes()
        || header[30..36] != [0; 6] || header[42..46] != [0; 4]
        || &header[46..] != ENTRY.as_bytes()
        || bytes.get(..4) != Some(b"PK\x03\x04")
        || bytes.get(26..28) != Some(&(ENTRY.len() as u16).to_le_bytes())
        || bytes.get(28..30) != Some(&[0; 2])
        || bytes.get(30..30 + ENTRY.len()) != Some(ENTRY.as_bytes())
    { return Err(invalid()); }
    Ok(())
}

pub(crate) fn decode_archive(bytes: Vec<u8>) -> Result<String, String> {
    validate_directory(&bytes)?;
    let mut archive = ZipArchive::new(Cursor::new(bytes)).map_err(|error| format!("记忆ZIP结构无效：{error}"))?;
    if archive.len() != 1 { return Err("记忆ZIP条目数量无效".into()); }
    let file = archive.by_index(0).map_err(|error| format!("无法读取记忆ZIP条目：{error}"))?;
    let file_type = file.unix_mode().unwrap_or(0) & 0o170000;
    if file.name_raw() != ENTRY.as_bytes() || file.is_dir() || file.encrypted()
        || ![0, 0o100000].contains(&file_type) || file.size() > MAX_CONTENT_BYTES as u64
    { return Err("记忆ZIP拒绝路径、链接、加密条目或超限正文；不解压到文件系统".into()); }
    let expected = file.size();
    let mut content = Vec::new();
    file.take((MAX_CONTENT_BYTES + 1) as u64).read_to_end(&mut content)
        .map_err(|error| format!("记忆ZIP解压或CRC校验失败：{error}"))?;
    if content.len() > MAX_CONTENT_BYTES || content.len() as u64 != expected {
        return Err("记忆ZIP实际正文大小不匹配或超过32MiB".into());
    }
    let content = String::from_utf8(content).map_err(|_| "记忆备份须使用UTF-8")?;
    validate_content(&content)?;
    Ok(content)
}

pub(crate) fn read_archive(path: &Path) -> Result<String, String> {
    validate_path(path)?;
    let file = File::open(path).map_err(|error| format!("打开记忆备份失败：{error}"))?;
    let metadata = file.metadata().map_err(|error| format!("读取记忆备份信息失败：{error}"))?;
    if !metadata.is_file() || metadata.len() > MAX_ARCHIVE_BYTES as u64 { return Err("记忆ZIP不是普通文件或超过安全上限".into()); }
    let mut bytes = Vec::new();
    file.take((MAX_ARCHIVE_BYTES + 1) as u64).read_to_end(&mut bytes).map_err(|error| format!("读取记忆备份失败：{error}"))?;
    decode_archive(bytes)
}

#[tauri::command]
pub async fn export_memory_archive(path: String, content: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || write_archive(Path::new(&path), &content)).await
        .map_err(|error| format!("记忆备份任务失败：{error}"))?
}

#[tauri::command]
pub async fn read_memory_archive(path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || read_archive(Path::new(&path))).await
        .map_err(|error| format!("记忆读取任务失败：{error}"))?
}

/// 用户在保存对话框指定的画像JSON，先写临时文件再无覆盖落盘。
pub(crate) fn write_work_profiles(path: &Path, content: &str) -> Result<(), String> {
    if !path.is_absolute() || path.extension().and_then(|value| value.to_str()) != Some("json")
        || content.len() > 2 * 1024 * 1024 || content.contains('\0')
    { return Err("请选择JSON绝对路径，画像文件不能超过2MB".into()); }
    let value: serde_json::Value = serde_json::from_str(content).map_err(|_| "画像不是有效JSON")?;
    if value.get("format").and_then(|value| value.as_str()) != Some("codeghost-work-profiles")
        || value.get("version").and_then(|value| value.as_u64()) != Some(1)
        || !value.get("profiles").is_some_and(|value| value.is_array())
    { return Err("不支持的画像格式".into()); }
    let parent = path.parent().ok_or("画像保存目录无效")?;
    let mut staged = tempfile::NamedTempFile::new_in(parent).map_err(|error| format!("创建画像临时文件失败：{error}"))?;
    staged.write_all(content.as_bytes()).map_err(|error| format!("写入画像失败：{error}"))?;
    staged.as_file().sync_all().map_err(|error| format!("刷新画像失败：{error}"))?;
    staged.persist_noclobber(path).map_err(|_| "文件已存在或无法保存；请选择新文件名，原文件未覆盖")?;
    Ok(())
}

#[tauri::command]
pub async fn export_work_profiles(path: String, content: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || write_work_profiles(Path::new(&path), &content)).await
        .map_err(|error| format!("画像导出任务失败：{error}"))?
}
