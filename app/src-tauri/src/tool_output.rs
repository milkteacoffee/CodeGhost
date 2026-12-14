use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager, WebviewWindow};

const MAX_BYTES: usize = 8 * 1024 * 1024;

fn output_path(app_data: &Path, id: &str) -> Result<PathBuf, String> {
    if id.len() != 36 || !id.bytes().all(|byte| byte.is_ascii_hexdigit() || byte == b'-') { return Err("输出引用无效".into()); }
    let root = app_data.join("tool-outputs");
    fs::create_dir_all(&root).map_err(|_| "无法创建输出目录")?;
    Ok(root.join(format!("{id}.json")))
}
fn main_window(window: &WebviewWindow) -> Result<(), String> {
    if window.label() != "main" { return Err("当前窗口无权读取工具输出".into()); }
    Ok(())
}
#[tauri::command]
pub fn persist_tool_output(app: AppHandle, window: WebviewWindow, id: String, content: String) -> Result<String, String> {
    main_window(&window)?;
    persist_in_app_data(&app.path().app_local_data_dir().map_err(|_| "输出目录不可用")?, &id, &content)
}

pub(crate) fn persist_in_app_data(app_data: &Path, id: &str, content: &str) -> Result<String, String> {
    if content.len() > MAX_BYTES { return Err("工具输出超过 8 MiB 存储上限".into()); }
    let path = output_path(app_data, id)?;
    use std::io::Write;
    let mut file = fs::OpenOptions::new().write(true).create_new(true).open(&path).map_err(|_| "工具输出写入失败")?;
    if file.write_all(content.as_bytes()).and_then(|_| file.sync_all()).is_err() {
        let _ = fs::remove_file(&path);
        return Err("工具输出写入失败".into());
    }
    Ok(path.to_string_lossy().into_owned())
}

#[derive(Serialize)]
pub struct OutputPage { text: String, offset: usize, next_offset: Option<usize>, total_chars: usize }
fn page(content: &str, offset: usize) -> Result<OutputPage, String> {
    let total = content.chars().count();
    if offset > total { return Err("输出偏移超出范围".into()); }
    let text: String = content.chars().skip(offset).take(12000).collect();
    let next = offset + text.chars().count();
    Ok(OutputPage { text, offset, next_offset: (next < total).then_some(next), total_chars: total })
}
#[tauri::command]
pub fn read_tool_output(app: AppHandle, window: WebviewWindow, id: String, offset: Option<usize>) -> Result<OutputPage, String> {
    main_window(&window)?;
    read_in_app_data(&app.path().app_local_data_dir().map_err(|_| "输出目录不可用")?, &id, offset)
}

pub(crate) fn read_in_app_data(app_data: &Path, id: &str, offset: Option<usize>) -> Result<OutputPage, String> {
    let path = output_path(app_data, id)?;
    if fs::metadata(&path).map_err(|_| "工具输出不存在")?.len() > MAX_BYTES as u64 { return Err("工具输出过大".into()); }
    let text = fs::read_to_string(path).map_err(|_| "工具输出读取失败")?;
    page(&text, offset.unwrap_or(0))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn unicode_pages_keep_boundaries_and_reject_invalid_offsets() {
        let text = "中".repeat(24001);
        let first = page(&text, 0).unwrap();
        assert_eq!(first.next_offset, Some(12000));
        let last = page(&text, 24000).unwrap();
        assert_eq!(last.text, "中");
        assert_eq!(last.next_offset, None);
        assert!(page(&text, 24002).is_err());
    }
}
