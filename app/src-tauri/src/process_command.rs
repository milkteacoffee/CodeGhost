use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::process::Command;

/// 创建不会在 Windows GUI 应用前台闪出控制台窗口的子进程。
pub fn background_command<S: AsRef<OsStr>>(program: S) -> Command {
    let mut command = if let Some((resolved, prefix)) = crate::portable_runtime::invocation(program.as_ref(), &[]) {
        let mut command = Command::new(resolved);
        command.args(prefix);
        command
    } else if let Some(resolved) = crate::local_components::resolve_runtime(program.as_ref()) {
        Command::new(resolved)
    } else { Command::new(program) };
    command.env_clear().envs(crate::child_environment::inherited());
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command
}

pub fn command_working_directory(path: &Path) -> PathBuf {
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        const MAX_LEGACY_DIRECTORY_CHARS: usize = 260;
        let normalized = normalize_command_directory(path);
        if normalized.as_os_str().encode_wide().count() >= MAX_LEGACY_DIRECTORY_CHARS {
            return path.to_path_buf();
        }
        if normalized != path
            && normalized
                .canonicalize()
                .is_ok_and(|resolved| resolved == path)
        {
            return normalized;
        }
    }
    path.to_path_buf()
}

#[cfg(windows)]
fn normalize_command_directory(path: &Path) -> PathBuf {
    use std::path::{Component, Prefix};
    let mut normalized = PathBuf::new();
    for component in path.components() {
        match component {
            Component::Prefix(prefix) => match prefix.kind() {
                Prefix::VerbatimDisk(letter) => normalized.push(format!("{}:", letter as char)),
                Prefix::VerbatimUNC(server, share) => {
                    let mut unc = std::ffi::OsString::from("\\\\");
                    unc.push(server);
                    unc.push("\\");
                    unc.push(share);
                    normalized.push(unc);
                }
                _ => normalized.push(prefix.as_os_str()),
            },
            _ => normalized.push(component.as_os_str()),
        }
    }
    normalized
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn command_directory_preserves_canonical_identity() {
        let canonical = std::env::temp_dir().canonicalize().unwrap();
        let normalized = command_working_directory(&canonical);
        assert_eq!(normalized.canonicalize().unwrap(), canonical);
        #[cfg(windows)]
        assert!(!normalized
            .as_os_str()
            .to_string_lossy()
            .starts_with(r"\\?\"));
    }

    #[test]
    fn missing_directory_is_not_reinterpreted() {
        let missing = std::env::temp_dir().join("codeghost-missing-command-directory");
        assert_eq!(command_working_directory(&missing), missing);
    }

    #[cfg(windows)]
    #[test]
    fn windows_command_directory_handles_disk_unc_and_unicode() {
        assert_eq!(
            normalize_command_directory(Path::new(r"\\?\D:\项目 空格\app")),
            PathBuf::from(r"D:\项目 空格\app")
        );
        assert_eq!(
            normalize_command_directory(Path::new(r"\\?\UNC\server\share\repo")),
            PathBuf::from(r"\\server\share\repo")
        );
        assert_eq!(
            normalize_command_directory(Path::new(r"D:\repo")),
            PathBuf::from(r"D:\repo")
        );
    }
}
