//! CLI 凭据只在内存中解析，不写入配置文件。
pub fn resolve(provider: &str, argument: Option<&str>) -> Result<Option<String>, String> {
    resolve_with(provider, argument, |name| match std::env::var(name) {
        Ok(value) => Ok(Some(value)),
        Err(std::env::VarError::NotPresent) => Ok(None),
        Err(_) => Err("供应商密钥环境变量编码无效".into()),
    }, |id| crate::secrets::get_api_key(id.into()))
}

fn resolve_with(
    provider: &str,
    argument: Option<&str>,
    environment: impl FnOnce(&str) -> Result<Option<String>, String>,
    vault: impl FnOnce(&str) -> Result<Option<String>, String>,
) -> Result<Option<String>, String> {
    if provider.is_empty() || provider.len() > 128
        || !provider.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_') {
        return Err("供应商标识无效".into());
    }
    let name = format!("CODEGHOST_API_KEY_{}", provider.replace('-', "_").to_ascii_uppercase());
    let nonempty = |value: String| if value.trim().is_empty() { None } else { Some(value) };
    if let Some(value) = environment(&name)?.and_then(nonempty) { return Ok(Some(value)); }
    // 凭据库异常必须报错，不能伪装成未配置或静默使用低优先级凭据。
    if let Some(value) = vault(provider)?.and_then(nonempty) { return Ok(Some(value)); }
    Ok(argument.map(str::to_owned).and_then(nonempty))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn precedence_is_environment_then_shared_vault_then_argument() {
        assert_eq!(resolve_with("test-provider", Some("argument"), |name| {
            assert_eq!(name, "CODEGHOST_API_KEY_TEST_PROVIDER"); Ok(Some("environment".into()))
        }, |_| panic!("不应读取低优先级凭据")).unwrap().as_deref(), Some("environment"));
        assert_eq!(resolve_with("test", Some("argument"), |_| Ok(Some(" ".into())),
            |_| Ok(Some("vault".into()))).unwrap().as_deref(), Some("vault"));
        assert_eq!(resolve_with("test", Some("argument"), |_| Ok(None),
            |_| Ok(None)).unwrap().as_deref(), Some("argument"));
        assert_eq!(resolve_with("test", None, |_| Ok(None), |_| Ok(None)).unwrap(), None);
    }
    #[test]
    fn invalid_ids_and_backend_errors_fail_closed() {
        for id in ["", "mcp.headers.server", "../test", "test=key", "test\n"] {
            assert!(resolve_with(id, None, |_| panic!("非法标识不得读环境"),
                |_| panic!("非法标识不得读凭据库")).is_err());
        }
        assert!(resolve_with("test", Some("argument"), |_| Ok(None),
            |_| Err("凭据库不可用".into())).is_err());
        assert!(resolve_with("test", Some("argument"), |_| Err("环境编码无效".into()),
            |_| panic!("异常不得静默降级")).is_err());
    }
}
