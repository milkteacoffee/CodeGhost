use super::contract::{hash, Destination, Source, MAX_FILE_BYTES};
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Component, Path, PathBuf};

pub struct Pinned { pub file: File, _parents: Vec<File> }
pub struct Loaded { pub source: Source, pub bytes: Vec<u8>, _pin: Pinned }
pub struct OutputRoot { pub destination: Destination, _pin: Pinned }

fn io(error: std::io::Error) -> String { format!("本地工具文件操作失败：{error}") }

pub fn validate_path(path: &Path) -> Result<(), String> {
    if !path.is_absolute() { return Err("仅接受用户选择的绝对本地路径".into()); }
    let text = path.to_str().ok_or("路径必须能表示为 Unicode")?;
    if text.chars().any(char::is_control) || text.split(['/', '\\']).any(|part| part == "." || part == "..") {
        return Err("拒绝路径穿越或控制字符".into());
    }
    for component in path.components() {
        match component {
            Component::ParentDir | Component::CurDir => return Err("拒绝路径穿越".into()),
            Component::Normal(part) => {
                let text = part.to_string_lossy();
                let stem = text.split('.').next().unwrap_or("").to_ascii_lowercase();
                let reserved = matches!(stem.as_str(), "con" | "prn" | "aux" | "nul")
                    || (stem.len() == 4 && (stem.starts_with("com") || stem.starts_with("lpt")) && stem.as_bytes()[3].is_ascii_digit());
                if text.contains([':', '*', '?', '"', '<', '>', '|']) || text.ends_with(['.', ' ']) || reserved {
                    return Err("拒绝 ADS、设备名或歧义路径".into());
                }
            }
            #[cfg(windows)]
            Component::Prefix(prefix) if !matches!(prefix.kind(), std::path::Prefix::Disk(_)) => {
                return Err("首版仅支持本机盘符路径，不支持 UNC/设备路径".into());
            }
            _ => {}
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::Storage::FileSystem::GetDriveTypeW;
        const LOCAL_FIXED_DRIVE_TYPE: u32 = 3;
        let mut components = path.components();
        let mut root = PathBuf::from(components.next().ok_or("路径缺少盘符")?.as_os_str());
        root.push("\\");
        let wide: Vec<u16> = root.as_os_str().encode_wide().chain(Some(0)).collect();
        if unsafe { GetDriveTypeW(wide.as_ptr()) } != LOCAL_FIXED_DRIVE_TYPE { return Err("首版只支持本机固定磁盘，不支持映射网络盘或可移动盘".into()); }
    }
    Ok(())
}

fn options(directory: bool) -> OpenOptions {
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::*;
        options.share_mode(FILE_SHARE_READ);
        options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT | if directory { FILE_FLAG_BACKUP_SEMANTICS } else { 0 });
    }
    options
}

pub fn identity(file: &File, directory: bool) -> Result<String, String> {
    let metadata = file.metadata().map_err(io)?;
    if metadata.is_dir() != directory || (!directory && !metadata.is_file()) { return Err("路径类型不匹配".into()); }
    #[cfg(windows)]
    {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::Storage::FileSystem::*;
        let mut info: BY_HANDLE_FILE_INFORMATION = unsafe { std::mem::zeroed() };
        if unsafe { GetFileInformationByHandle(file.as_raw_handle() as _, &mut info) } == 0 {
            return Err(io(std::io::Error::last_os_error()));
        }
        if info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0 || (!directory && info.nNumberOfLinks != 1) {
            return Err("拒绝符号链接/重解析点及多硬链接文件".into());
        }
        Ok(format!("{}:{}:{}:{}:{}", info.dwVolumeSerialNumber, info.nFileIndexHigh,
            info.nFileIndexLow, info.ftCreationTime.dwHighDateTime, info.ftCreationTime.dwLowDateTime))
    }
    #[cfg(not(windows))]
    {
        use std::os::unix::fs::MetadataExt;
        if !directory && metadata.nlink() != 1 { return Err("拒绝多硬链接文件".into()); }
        Ok(format!("{}:{}", metadata.dev(), metadata.ino()))
    }
}

pub fn pin(path: &Path, directory: bool) -> Result<Pinned, String> {
    validate_path(path)?;
    let mut parents = Vec::new();
    let mut current = PathBuf::new();
    let components: Vec<_> = path.components().collect();
    for (index, component) in components.iter().enumerate() {
        current.push(component.as_os_str());
        if matches!(component, Component::Prefix(_)) { continue; }
        let last = index + 1 == components.len();
        let metadata = fs::symlink_metadata(&current).map_err(io)?;
        if metadata.file_type().is_symlink() { return Err("拒绝符号链接".into()); }
        let file = options(!last || directory).open(&current).map_err(io)?;
        identity(&file, !last || directory)?;
        if last { return Ok(Pinned { file, _parents: parents }); }
        parents.push(file);
    }
    Err("不能选择盘符本身".into())
}

pub fn load(path: &Path, limit: usize) -> Result<Loaded, String> {
    let mut pinned = pin(path, false)?;
    let before = pinned.file.metadata().map_err(io)?;
    if before.len() > limit as u64 { return Err("所选文件超出字节上限".into()); }
    let mut bytes = Vec::new();
    (&mut pinned.file).take(limit as u64 + 1).read_to_end(&mut bytes).map_err(io)?;
    let after = pinned.file.metadata().map_err(io)?;
    if bytes.len() > limit || before.len() != after.len() || before.modified().ok() != after.modified().ok() {
        return Err("读取时文件变化或超限，请重新选择".into());
    }
    let source = Source { path: path.to_string_lossy().into(),
        name: path.file_name().ok_or("文件名无效")?.to_string_lossy().into(),
        sha256: hash(&bytes), identity: identity(&pinned.file, false)?, bytes: bytes.len() };
    Ok(Loaded { source, bytes, _pin: pinned })
}

pub fn reload(source: &Source) -> Result<Loaded, String> {
    let loaded = load(Path::new(&source.path), MAX_FILE_BYTES)?;
    if loaded.source != *source { return Err("样本身份或内容已变化；旧合同/验证失效，请重新选择并确认".into()); }
    Ok(loaded)
}

pub fn output_root(destination: &Destination) -> Result<OutputRoot, String> {
    let pinned = pin(Path::new(&destination.path), true)?;
    if identity(&pinned.file, true)? != destination.identity { return Err("输出目录身份已变化，请重新选择".into()); }
    Ok(OutputRoot { destination: destination.clone(), _pin: pinned })
}

pub fn delete_verified(source: &Source) -> Result<(), String> {
    let path = Path::new(&source.path);
    validate_path(path)?;
    let _parent = pin(path.parent().ok_or("删除目标缺少目录")?, true)?;
    let mut options = options(false);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.access_mode(0x80000000 | 0x00010000);
    }
    let mut file = options.open(path).map_err(io)?;
    if identity(&file, false)? != source.identity || file.metadata().map_err(io)?.len() != source.bytes as u64 { return Err("删除目标身份改变，已停止".into()); }
    let mut bytes = Vec::new();
    Read::by_ref(&mut file).take(source.bytes as u64 + 1).read_to_end(&mut bytes).map_err(io)?;
    if hash(&bytes) != source.sha256 { return Err("删除目标内容改变，已停止".into()); }
    #[cfg(windows)]
    {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::Storage::FileSystem::*;
        let info = FILE_DISPOSITION_INFO { DeleteFile: true };
        if unsafe { SetFileInformationByHandle(file.as_raw_handle() as _, FileDispositionInfo, &info as *const _ as _, std::mem::size_of_val(&info) as u32) } == 0 {
            return Err(io(std::io::Error::last_os_error()));
        }
    }
    #[cfg(not(windows))]
    { fs::remove_file(path).map_err(io)?; }
    Ok(())
}

pub fn select_output(path: &Path) -> Result<Destination, String> {
    let pinned = pin(path, true)?;
    if fs::read_dir(path).map_err(io)?.next().is_some() { return Err("请选择本次授权的空目录；不会向已有业务目录散写文件".into()); }
    Ok(Destination { path: path.to_string_lossy().into(), identity: identity(&pinned.file, true)? })
}

#[derive(Debug, Clone, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Artifact { pub path: String, pub sha256: String, pub bytes: usize }

pub struct Writer<'a> {
    root: &'a OutputRoot, created: Vec<(PathBuf, File)>, pub artifacts: Vec<Artifact>, committed: bool,
}

impl<'a> Writer<'a> {
    pub fn new(root: &'a OutputRoot) -> Self { Self { root, created: Vec::new(), artifacts: Vec::new(), committed: false } }

    pub fn write(&mut self, name: &str, bytes: &[u8]) -> Result<(), String> {
        if name.is_empty() || !name.bytes().all(|item| item.is_ascii_alphanumeric() || b"-_.".contains(&item))
            || name.contains("..") { return Err("成果文件名无效".into()); }
        let path = Path::new(&self.root.destination.path).join(name);
        let mut options = options(false);
        options.write(true).create_new(true);
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            options.access_mode(0x80000000 | 0x40000000 | 0x00010000);
        }
        let file = options.open(&path).map_err(io)?;
        identity(&file, false)?;
        self.created.push((path.clone(), file));
        let output = &mut self.created.last_mut().ok_or("成果句柄丢失")?.1;
        output.write_all(bytes).map_err(io)?;
        output.sync_all().map_err(io)?;
        self.artifacts.push(Artifact { path: path.to_string_lossy().into(), sha256: hash(bytes), bytes: bytes.len() });
        Ok(())
    }

    pub fn verify(&self) -> Result<(), String> {
        for ((_, file), artifact) in self.created.iter().zip(&self.artifacts) {
            identity(file, false)?;
            let mut reader = file.try_clone().map_err(io)?;
            reader.seek(SeekFrom::Start(0)).map_err(io)?;
            let mut bytes = Vec::new();
            reader.take(artifact.bytes as u64 + 1).read_to_end(&mut bytes).map_err(io)?;
            if bytes.len() != artifact.bytes || hash(&bytes) != artifact.sha256 {
                return Err("新成果读回校验失败，不能记录成功".into());
            }
        }
        Ok(())
    }

    pub fn sources(&self) -> Result<Vec<Source>, String> {
        self.created.iter().zip(&self.artifacts).map(|((path, file), artifact)| {
            Ok(Source { path: artifact.path.clone(), name: path.file_name().and_then(|name| name.to_str())
                .ok_or("新文件名无效")?.into(), sha256: artifact.sha256.clone(), bytes: artifact.bytes,
                identity: identity(file, false)? })
        }).collect()
    }

    pub fn commit(mut self) -> Vec<Artifact> {
        self.committed = true;
        std::mem::take(&mut self.artifacts)
    }
}

impl Drop for Writer<'_> {
    fn drop(&mut self) {
        if self.committed { return; }
        for (_path, file) in &self.created {
            #[cfg(windows)]
            {
                use std::os::windows::io::AsRawHandle;
                use windows_sys::Win32::Storage::FileSystem::*;
                let info = FILE_DISPOSITION_INFO { DeleteFile: true };
                let deleted = unsafe {
                    SetFileInformationByHandle(file.as_raw_handle() as _, FileDispositionInfo,
                        &info as *const _ as _, std::mem::size_of_val(&info) as u32)
                };
                if deleted == 0 {
                    eprintln!("本地工具临时成果清理未完成；残留文件不代表成功，请检查本次授权目录。");
                }
            }
            #[cfg(not(windows))]
            { let _ = fs::remove_file(_path); let _ = file; }
        }
    }
}
