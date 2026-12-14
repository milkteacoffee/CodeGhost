use std::path::{Path, PathBuf};

pub const RELEASE_IDENTIFIER: &str = "com.codeghost.app";
pub const DEVELOPMENT_IDENTIFIER: &str = "com.codeghost.dev";
pub const MACOS_PREVIEW_IDENTIFIER: &str = "cn.modelghost.codeghost.preview";

#[cfg(all(debug_assertions, not(target_os = "macos")))]
pub const IDENTIFIER: &str = DEVELOPMENT_IDENTIFIER;
#[cfg(target_os = "macos")]
pub const IDENTIFIER: &str = MACOS_PREVIEW_IDENTIFIER;
#[cfg(all(not(debug_assertions), not(target_os = "macos")))]
pub const IDENTIFIER: &str = RELEASE_IDENTIFIER;

#[cfg(all(debug_assertions, not(target_os = "macos")))]
pub const ACCOUNT_SERVICE: &str = "com.codeghost.dev.account";
#[cfg(target_os = "macos")]
pub const ACCOUNT_SERVICE: &str = "cn.modelghost.codeghost.preview.account";
#[cfg(all(not(debug_assertions), not(target_os = "macos")))]
pub const ACCOUNT_SERVICE: &str = "com.codeghost.app.account";

pub fn data_root(base: &Path) -> Result<PathBuf, String> {
    if !base.is_absolute() {
        return Err("应用本地数据目录必须是绝对路径".into());
    }
    Ok(base.join(IDENTIFIER))
}

pub fn validate_identifier(identifier: &str) -> Result<(), String> {
    if identifier != IDENTIFIER {
        return Err("应用配置与当前构建的数据隔离标识不一致，已拒绝启动".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn release_and_development_never_share_data_or_credentials() {
        assert_ne!(RELEASE_IDENTIFIER, DEVELOPMENT_IDENTIFIER);
        assert_ne!(MACOS_PREVIEW_IDENTIFIER, RELEASE_IDENTIFIER);
        assert_ne!(MACOS_PREVIEW_IDENTIFIER, DEVELOPMENT_IDENTIFIER);
        let expected = if cfg!(target_os = "macos") { MACOS_PREVIEW_IDENTIFIER }
            else if cfg!(debug_assertions) { DEVELOPMENT_IDENTIFIER } else { RELEASE_IDENTIFIER };
        assert_eq!(IDENTIFIER, expected);
        assert_eq!(ACCOUNT_SERVICE, format!("{IDENTIFIER}.account"));
        assert_ne!(ACCOUNT_SERVICE, IDENTIFIER);
    }

    #[test]
    fn data_root_uses_only_the_current_build_identifier() {
        let base = std::env::temp_dir();
        assert_eq!(data_root(&base).unwrap(), base.join(IDENTIFIER));
        assert!(data_root(Path::new("relative")).is_err());
    }

    #[test]
    fn mismatched_runtime_configuration_fails_closed() {
        assert!(validate_identifier(IDENTIFIER).is_ok());
        let other = if IDENTIFIER == RELEASE_IDENTIFIER { DEVELOPMENT_IDENTIFIER } else { RELEASE_IDENTIFIER };
        assert!(validate_identifier(other).is_err());
        assert!(validate_identifier("").is_err());
    }
}
