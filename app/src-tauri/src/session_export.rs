use std::path::Path;

const MAX_EXPORT_BYTES: usize = 8 * 1024 * 1024;

fn validate_export(path: &Path, content: &str) -> Result<(), String> {
    if !path.is_absolute() {
        return Err("导出路径必须是绝对路径".to_string());
    }
    if !path
        .extension()
        .and_then(|value| value.to_str())
        .is_some_and(|value| value.eq_ignore_ascii_case("md"))
    {
        return Err("会话只能导出为 Markdown (.md) 文件".to_string());
    }
    if content.len() > MAX_EXPORT_BYTES {
        return Err("会话导出内容超过 8 MB 安全上限".to_string());
    }
    Ok(())
}

fn is_portable_path(path: &Path) -> bool {
    path.file_name()
        .and_then(|value| value.to_str())
        .is_some_and(|value| {
            value
                .to_ascii_lowercase()
                .ends_with(".codeghost-session.json")
        })
}

#[tauri::command]
pub fn export_session_markdown(path: String, content: String) -> Result<(), String> {
    let path = Path::new(&path);
    validate_export(path, &content)?;
    std::fs::write(path, content).map_err(|error| format!("写入会话导出失败: {error}"))
}

#[tauri::command]
pub fn export_session_portable(path: String, content: String) -> Result<(), String> {
    let path = Path::new(&path);
    if !path.is_absolute() {
        return Err("导出路径必须是绝对路径".to_string());
    }
    if !is_portable_path(path) {
        return Err("结构化会话必须使用 .codeghost-session.json 扩展名".to_string());
    }
    if content.len() > MAX_EXPORT_BYTES {
        return Err("结构化会话超过 8 MB 安全上限".to_string());
    }
    let parsed: serde_json::Value =
        serde_json::from_str(&content).map_err(|_| "结构化会话不是有效 JSON".to_string())?;
    if parsed.get("format").and_then(|value| value.as_str()) != Some("codeghost-session")
        || parsed.get("version").and_then(|value| value.as_u64()) != Some(1)
    {
        return Err("不支持的 CodeGhost 会话格式或版本".to_string());
    }
    std::fs::write(path, content).map_err(|error| format!("写入结构化会话失败: {error}"))
}

#[tauri::command]
pub fn read_session_markdown(path: String) -> Result<String, String> {
    let path = Path::new(&path);
    if !path.is_absolute() {
        return Err("导入路径必须是绝对路径".to_string());
    }
    if !path
        .extension()
        .and_then(|value| value.to_str())
        .is_some_and(|value| value.eq_ignore_ascii_case("md"))
    {
        return Err("只能导入 Markdown (.md) 会话文件".to_string());
    }
    let metadata = std::fs::metadata(path).map_err(|error| format!("读取会话文件失败: {error}"))?;
    if !metadata.is_file() {
        return Err("请选择一个 Markdown 会话文件".to_string());
    }
    if metadata.len() > MAX_EXPORT_BYTES as u64 {
        return Err("会话导入文件超过 8 MB 安全上限".to_string());
    }
    let bytes = std::fs::read(path).map_err(|error| format!("读取会话文件失败: {error}"))?;
    let content =
        String::from_utf8(bytes).map_err(|_| "会话文件必须使用 UTF-8 编码".to_string())?;
    if content.contains('\0') {
        return Err("会话文件包含不支持的二进制内容".to_string());
    }
    Ok(content)
}

#[tauri::command]
pub fn read_session_file(path: String) -> Result<String, String> {
    let path = Path::new(&path);
    let is_markdown = path
        .extension()
        .and_then(|value| value.to_str())
        .is_some_and(|value| value.eq_ignore_ascii_case("md"));
    if !is_markdown && !is_portable_path(path) {
        return Err("只能导入 Markdown 或 .codeghost-session.json 会话文件".to_string());
    }
    if is_markdown {
        return read_session_markdown(path.to_string_lossy().into_owned());
    }
    if !path.is_absolute() {
        return Err("导入路径必须是绝对路径".to_string());
    }
    let metadata = std::fs::metadata(path).map_err(|error| format!("读取会话文件失败: {error}"))?;
    if !metadata.is_file() || metadata.len() > MAX_EXPORT_BYTES as u64 {
        return Err("结构化会话文件无效或超过 8 MB 安全上限".to_string());
    }
    let bytes = std::fs::read(path).map_err(|error| format!("读取会话文件失败: {error}"))?;
    String::from_utf8(bytes).map_err(|_| "会话文件必须使用 UTF-8 编码".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn export_requires_absolute_markdown_path_and_size_limit() {
        assert!(validate_export(Path::new("relative.md"), "ok").is_err());
        assert!(validate_export(Path::new("C:\\temp\\session.txt"), "ok").is_err());
        assert!(validate_export(Path::new("C:\\temp\\session.md"), "ok").is_ok());
        assert!(validate_export(
            Path::new("C:\\temp\\session.md"),
            &"x".repeat(MAX_EXPORT_BYTES + 1)
        )
        .is_err());
    }

    #[test]
    fn import_requires_absolute_utf8_markdown_file_with_size_limit() {
        let dir = tempfile::tempdir().unwrap();
        let markdown = dir.path().join("会话.md");
        std::fs::write(&markdown, "# 会话\n\n## 用户\n\n你好").unwrap();
        assert_eq!(
            read_session_markdown(markdown.to_string_lossy().into_owned()).unwrap(),
            "# 会话\n\n## 用户\n\n你好"
        );
        assert!(read_session_markdown("relative.md".to_string()).is_err());

        let text = dir.path().join("会话.txt");
        std::fs::write(&text, "not markdown").unwrap();
        assert!(read_session_markdown(text.to_string_lossy().into_owned()).is_err());

        let binary = dir.path().join("binary.md");
        std::fs::write(&binary, [0xff, 0xfe]).unwrap();
        assert!(read_session_markdown(binary.to_string_lossy().into_owned()).is_err());
    }

    #[test]
    fn portable_export_and_import_require_versioned_json() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("记录.codeghost-session.json");
        let content = r#"{"format":"codeghost-session","version":1,"session":{}}"#;
        export_session_portable(path.to_string_lossy().into_owned(), content.to_string()).unwrap();
        assert_eq!(
            read_session_file(path.to_string_lossy().into_owned()).unwrap(),
            content
        );
        assert!(export_session_portable(
            dir.path().join("记录.json").to_string_lossy().into_owned(),
            content.to_string()
        )
        .is_err());
        assert!(export_session_portable(
            path.to_string_lossy().into_owned(),
            r#"{"format":"other","version":1}"#.to_string()
        )
        .is_err());
    }
}
