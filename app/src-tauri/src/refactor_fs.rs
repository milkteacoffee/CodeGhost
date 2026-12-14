use sha2::{Digest, Sha256};
use std::{fs::{self, File, Metadata, OpenOptions}, io::{Read, Write}, path::{Path, PathBuf}};

pub type RefactorResult<Value> = Result<Value, String>;
pub const MAX_FILE_BYTES: usize = 8 * 1024 * 1024;
pub const MAX_BATCH_BYTES: usize = 32 * 1024 * 1024;
pub const MAX_BATCH_FILES: usize = 60;

pub fn is_link(metadata: &Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        metadata.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))]
    { metadata.file_type().is_symlink() }
}

pub fn identity(file: &File) -> RefactorResult<(String, u64)> {
    #[cfg(windows)]
    {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::Storage::FileSystem::{GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION};
        let mut information: BY_HANDLE_FILE_INFORMATION = unsafe { std::mem::zeroed() };
        if unsafe { GetFileInformationByHandle(file.as_raw_handle() as _, &mut information) } == 0 {
            return Err(std::io::Error::last_os_error().to_string());
        }
        Ok((format!("{}:{}:{}:{}:{}", information.dwVolumeSerialNumber, information.nFileIndexHigh,
            information.nFileIndexLow, information.ftCreationTime.dwHighDateTime,
            information.ftCreationTime.dwLowDateTime), information.nNumberOfLinks as u64))
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let metadata = file.metadata().map_err(|error| error.to_string())?;
        Ok((format!("{}:{}", metadata.dev(), metadata.ino()), metadata.nlink()))
    }
}

pub fn open_checked(path: &Path, directory: bool) -> RefactorResult<File> {
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(0x20000); // O_NOFOLLOW on Linux; macOS uses its platform constant below.
        #[cfg(target_os = "macos")]
        options.custom_flags(libc::O_NOFOLLOW);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.custom_flags(0x00200000 | if directory { 0x02000000 } else { 0 });
    }
    let file = options.open(path).map_err(|error| error.to_string())?;
    let metadata = file.metadata().map_err(|error| error.to_string())?;
    if is_link(&metadata) || metadata.is_dir() != directory || (!directory && !metadata.is_file()) {
        return Err("拒绝链接或非常规文件".into());
    }
    if !directory && identity(&file)?.1 != 1 { return Err("拒绝硬链接文件".into()); }
    Ok(file)
}

pub fn workspace_identity(root: &Path) -> RefactorResult<String> {
    if !root.is_absolute() { return Err("工作区必须是绝对路径".into()); }
    let mut current = PathBuf::new();
    for component in root.components() {
        current.push(component);
        if matches!(component, std::path::Component::Prefix(_)) { continue; }
        if matches!(component, std::path::Component::ParentDir | std::path::Component::CurDir) {
            return Err("工作区必须规范化".into());
        }
        if is_link(&fs::symlink_metadata(&current).map_err(|error| error.to_string())?) {
            return Err("工作区路径包含链接".into());
        }
    }
    Ok(format!("{}|{}", root.display(), identity(&open_checked(root, true)?)?.0))
}

pub fn validate_relative(relative: &str) -> RefactorResult<()> {
    if relative.is_empty() || relative.len() > 512 || relative.contains('\\')
        || relative.chars().any(|character| character.is_control() || ":*?\"<>|".contains(character)) {
        return Err("必须使用规范工作区相对文件路径".into());
    }
    for part in relative.split('/') {
        let lower = part.to_ascii_lowercase();
        let stem = lower.split('.').next().unwrap_or("");
        if part.is_empty() || part == "." || part == ".." || part.trim() != part || part.ends_with('.')
            || matches!(lower.as_str(), ".git" | ".hg" | ".svn" | ".codeghost" | ".agents" | ".claude" | ".codex" | ".codebuddy")
            || matches!(stem, "con" | "prn" | "aux" | "nul" | "conin$" | "conout$")
            || (stem.strip_prefix("com").or_else(|| stem.strip_prefix("lpt"))
                .is_some_and(|suffix| suffix.chars().count() == 1
                    && suffix.chars().all(|character| character.is_ascii_digit() || matches!(character, '¹' | '²' | '³')))) {
            return Err("拒绝越界、元数据或文件名别名".into());
        }
    }
    Ok(())
}

pub fn checked_path(root: &Path, relative: &str) -> RefactorResult<PathBuf> {
    validate_relative(relative)?;
    let mut current = root.to_path_buf();
    let parts: Vec<_> = relative.split('/').collect();
    for (position, part) in parts.iter().enumerate() {
        current.push(part);
        match fs::symlink_metadata(&current) {
            Ok(metadata) => {
                if is_link(&metadata) || (position + 1 < parts.len() && !metadata.is_dir())
                    || (position + 1 == parts.len() && !metadata.is_file()) {
                    return Err("目标路径包含链接或非常规文件".into());
                }
                let parent = current.parent().ok_or("目标缺少父目录")?;
                let exact = fs::read_dir(parent).map_err(|error| error.to_string())?
                    .collect::<Result<Vec<_>, _>>().map_err(|error| error.to_string())?
                    .iter().any(|entry| entry.file_name() == std::ffi::OsStr::new(part));
                if !exact { return Err("拒绝路径大小写或短文件名别名".into()); }
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.to_string()),
        }
    }
    Ok(current)
}

pub fn read_file(root: &Path, relative: &str) -> RefactorResult<Option<Vec<u8>>> {
    let path = checked_path(root, relative)?;
    if !path.try_exists().map_err(|error| error.to_string())? { return Ok(None); }
    let mut file = open_checked(&path, false)?;
    let before = identity(&file)?.0;
    let mut bytes = Vec::new();
    (&mut file).take((MAX_FILE_BYTES + 1) as u64).read_to_end(&mut bytes).map_err(|error| error.to_string())?;
    if bytes.len() > MAX_FILE_BYTES { return Err("单文件超过8MiB，未执行改动".into()); }
    if identity(&open_checked(&checked_path(root, relative)?, false)?)?.0 != before {
        return Err("读取期间文件身份变化".into());
    }
    Ok(Some(bytes))
}

pub fn fingerprint(content: Option<&[u8]>) -> String {
    content.map_or_else(|| "missing".into(), |bytes| format!("sha256:{:x}", Sha256::digest(bytes)))
}

pub fn create_parents(root: &Path, relative: &str) -> RefactorResult<()> {
    checked_path(root, relative)?;
    let mut directory = root.to_path_buf();
    let parts: Vec<_> = relative.split('/').collect();
    for part in parts.iter().take(parts.len().saturating_sub(1)) {
        directory.push(part);
        match fs::create_dir(&directory) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(error) => return Err(error.to_string()),
        }
        open_checked(&directory, true)?;
    }
    Ok(())
}

pub fn write_checked(root: &Path, relative: &str, content: Option<&[u8]>, expected: &str) -> RefactorResult<()> {
    if content.is_some_and(|bytes| bytes.len() > MAX_FILE_BYTES) { return Err("单文件超过8MiB".into()); }
    if fingerprint(read_file(root, relative)?.as_deref()) != expected { return Err(format!("文件前像冲突：{relative}")); }
    let path = checked_path(root, relative)?;
    if let Some(bytes) = content {
        create_parents(root, relative)?;
        let mut temporary = tempfile::NamedTempFile::new_in(path.parent().ok_or("目标缺少父目录")?)
            .map_err(|error| error.to_string())?;
        temporary.write_all(bytes).map_err(|error| error.to_string())?;
        temporary.as_file().sync_all().map_err(|error| error.to_string())?;
        if fingerprint(read_file(root, relative)?.as_deref()) != expected { return Err(format!("提交前文件冲突：{relative}")); }
        temporary.persist(&path).map_err(|error| error.to_string())?;
    } else if expected != "missing" {
        fs::remove_file(checked_path(root, relative)?).map_err(|error| error.to_string())?;
    }
    if fingerprint(read_file(root, relative)?.as_deref()) != fingerprint(content) {
        return Err(format!("提交后文件校验失败：{relative}"));
    }
    Ok(())
}

#[cfg(test)]
#[path = "refactor_fs_tests.rs"]
mod tests;
