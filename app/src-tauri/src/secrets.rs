// ══════════════════════════════════════════════════
// CodeGhost · 系统级 API Key 存储（OS Keychain）
// 平台：macOS Keychain / Windows Credential Manager / Linux Secret Service
// ══════════════════════════════════════════════════
use keyring::Entry;
use serde::{Deserialize, Serialize};

/// 服务名（应用标识），与 macOS Keychain / Windows Credential Manager 中的「Service」一致
const SERVICE: &str = crate::app_identity::IDENTIFIER;
const MCP_HEADER_PREFIX: &str = "mcp.headers.";
const MCP_OAUTH_PREFIX: &str = "mcp.oauth.";

#[derive(Serialize, Deserialize)]
pub struct KeyInfo {
    pub id: String,
    pub has_key: bool,
}

/// 写入/更新某个 provider 的 API Key
#[tauri::command]
pub fn set_api_key(provider_id: String, api_key: String) -> Result<(), String> {
    if api_key.is_empty() {
        return Err("API Key 不能为空".into());
    }
    let entry = Entry::new(SERVICE, &provider_id).map_err(|e| format!("Keyring 错误: {e}"))?;
    entry
        .set_password(&api_key)
        .map_err(|e| format!("保存失败: {e}"))
}

/// 读取某个 provider 的 API Key；未配置返回 None
#[tauri::command]
pub fn get_api_key(provider_id: String) -> Result<Option<String>, String> {
    let entry = Entry::new(SERVICE, &provider_id).map_err(|e| format!("Keyring 错误: {e}"))?;
    match entry.get_password() {
        Ok(value) => Ok(Some(value)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(format!("读取失败: {e}")),
    }
}

/// 删除某个 provider 的 API Key
#[tauri::command]
pub fn delete_api_key(provider_id: String) -> Result<(), String> {
    let entry = Entry::new(SERVICE, &provider_id).map_err(|e| format!("Keyring 错误: {e}"))?;
    match entry.delete_credential() {
        Ok(_) => Ok(()),
        Err(keyring::Error::NoEntry) => Ok(()), // 不存在视为成功
        Err(e) => Err(format!("删除失败: {e}")),
    }
}

/// 批量检查哪些 provider 已配置 Key（不返回值）
#[tauri::command]
pub fn list_configured_providers(provider_ids: Vec<String>) -> Result<Vec<KeyInfo>, String> {
    let mut result = Vec::with_capacity(provider_ids.len());
    for id in provider_ids {
        let entry = Entry::new(SERVICE, &id)
            .map_err(|error| format!("创建凭据条目失败（{id}）: {error}"))?;
        let has_key = match entry.get_password() {
            Ok(value) => !value.trim().is_empty(),
            Err(keyring::Error::NoEntry) => false,
            Err(error) => return Err(format!("读取凭据失败（{id}）: {error}")),
        };
        result.push(KeyInfo { id, has_key });
    }
    Ok(result)
}

#[tauri::command]
pub fn set_mcp_headers(server_id: String, headers: String) -> Result<(), String> {
    validate_mcp_id(&server_id)?;
    if headers.is_empty() {
        return delete_mcp_headers(server_id);
    }
    let entry = Entry::new(SERVICE, &format!("{MCP_HEADER_PREFIX}{server_id}"))
        .map_err(|e| format!("Keyring 错误: {e}"))?;
    entry
        .set_password(&headers)
        .map_err(|e| format!("保存 MCP 请求头失败: {e}"))
}

#[tauri::command]
pub fn get_mcp_headers(server_id: String) -> Result<Option<String>, String> {
    validate_mcp_id(&server_id)?;
    let entry = Entry::new(SERVICE, &format!("{MCP_HEADER_PREFIX}{server_id}"))
        .map_err(|e| format!("Keyring 错误: {e}"))?;
    match entry.get_password() {
        Ok(value) => Ok(Some(value)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(format!("读取 MCP 请求头失败: {e}")),
    }
}

#[tauri::command]
pub fn delete_mcp_headers(server_id: String) -> Result<(), String> {
    validate_mcp_id(&server_id)?;
    let entry = Entry::new(SERVICE, &format!("{MCP_HEADER_PREFIX}{server_id}"))
        .map_err(|e| format!("Keyring 错误: {e}"))?;
    match entry.delete_credential() {
        Ok(_) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(format!("删除 MCP 请求头失败: {e}")),
    }
}

#[tauri::command]
pub fn set_mcp_oauth_credential(server_id: String, credential: String) -> Result<(), String> {
    validate_mcp_id(&server_id)?;
    if credential.is_empty() || credential.len() > 65_536 {
        return Err("MCP OAuth 凭据格式无效".into());
    }
    let entry = Entry::new(SERVICE, &format!("{MCP_OAUTH_PREFIX}{server_id}"))
        .map_err(|e| format!("Keyring 错误: {e}"))?;
    entry
        .set_password(&credential)
        .map_err(|e| format!("保存 MCP OAuth 凭据失败: {e}"))
}

#[tauri::command]
pub fn get_mcp_oauth_credential(server_id: String) -> Result<Option<String>, String> {
    validate_mcp_id(&server_id)?;
    let entry = Entry::new(SERVICE, &format!("{MCP_OAUTH_PREFIX}{server_id}"))
        .map_err(|e| format!("Keyring 错误: {e}"))?;
    match entry.get_password() {
        Ok(value) => Ok(Some(value)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(format!("读取 MCP OAuth 凭据失败: {e}")),
    }
}

#[tauri::command]
pub fn delete_mcp_oauth_credential(server_id: String) -> Result<(), String> {
    validate_mcp_id(&server_id)?;
    let entry = Entry::new(SERVICE, &format!("{MCP_OAUTH_PREFIX}{server_id}"))
        .map_err(|e| format!("Keyring 错误: {e}"))?;
    match entry.delete_credential() {
        Ok(_) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(format!("删除 MCP OAuth 凭据失败: {e}")),
    }
}

fn validate_mcp_id(value: &str) -> Result<(), String> {
    if value.is_empty()
        || value.len() > 128
        || !value
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_'))
    {
        return Err("MCP Server ID 无效".to_string());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::validate_mcp_id;

    #[test]
    fn mcp_secret_identifier_is_confined() {
        assert!(validate_mcp_id("remote-mcp_1").is_ok());
        assert!(validate_mcp_id("../provider").is_err());
    }
}
