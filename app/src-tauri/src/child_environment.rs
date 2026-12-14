//! Child processes inherit execution essentials, never the complete host credential environment.
pub fn allowed(name: &str) -> bool {
    matches!(name.to_ascii_uppercase().as_str(), "PATH" | "PATHEXT" | "SYSTEMROOT" | "WINDIR" | "COMSPEC"
        | "TEMP" | "TMP" | "TMPDIR" | "HOME" | "USERPROFILE" | "HOMEDRIVE" | "HOMEPATH"
        | "APPDATA" | "LOCALAPPDATA" | "PROGRAMFILES" | "PROGRAMFILES(X86)" | "PROGRAMDATA"
        | "NUMBER_OF_PROCESSORS" | "PROCESSOR_ARCHITECTURE" | "OS" | "LANG" | "LC_ALL" | "LC_CTYPE"
        | "TERM" | "COLORTERM" | "JAVA_HOME" | "GOROOT" | "GOPATH" | "CARGO_HOME" | "RUSTUP_HOME"
        | "NVM_HOME" | "NVM_SYMLINK" | "VIRTUAL_ENV" | "CONDA_PREFIX" | "SSL_CERT_FILE" | "SSL_CERT_DIR")
}
pub fn inherited() -> Vec<(String, String)> { std::env::vars().filter(|(key, _)| allowed(key)).collect() }

#[cfg(test)]
mod tests {
    #[test]
    fn credentials_and_injection_variables_are_not_inherited() {
        for key in ["CODEGHOST_API_KEY", "AWS_SECRET_ACCESS_KEY", "GITHUB_TOKEN", "SSH_AUTH_SOCK", "NODE_OPTIONS", "PYTHONPATH", "LD_PRELOAD", "NPM_TOKEN"] {
            assert!(!super::allowed(key), "{key}");
        }
        for key in ["Path", "SystemRoot", "TEMP", "HOME", "JAVA_HOME"] { assert!(super::allowed(key)); }
    }
}
