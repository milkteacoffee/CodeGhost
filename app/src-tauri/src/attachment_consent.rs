use std::path::Path;
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};

pub fn confirm<R: tauri::Runtime>(app: &tauri::AppHandle<R>, path: &str) -> Result<(), String> {
    let canonical = Path::new(path).canonicalize().map_err(|_| "附件路径不存在")?;
    if !canonical.is_file() { return Err("附件必须是普通文件".into()); }
    let lower = canonical.to_string_lossy().replace('\\', "/").to_ascii_lowercase();
    let name = canonical.file_name().and_then(|s| s.to_str()).unwrap_or("").to_ascii_lowercase();
    if name == ".env" || name.starts_with(".env.") || matches!(name.as_str(), "id_rsa" | "id_ed25519" | "credentials")
        || lower.contains("/.ssh/") || lower.contains("/.aws/") || lower.contains("/.gnupg/") {
        return Err("敏感凭据文件不能作为附件读取".into());
    }
    if !app.dialog().message(format!("允许读取此文件作为本次附件吗？\n{}\n发送后文件内容可能提供给所选模型供应商。", canonical.display()))
        .title("确认读取附件").buttons(MessageDialogButtons::OkCancel).blocking_show() {
        return Err("用户取消读取附件".into());
    }
    Ok(())
}
