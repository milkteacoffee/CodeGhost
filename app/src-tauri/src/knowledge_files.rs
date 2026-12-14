use crate::{knowledge_model::{self as model, Document, Revision, MAX_BYTES}, source_files::is_link, task_safety};
use fs2::FileExt;
use std::{fs::{self, File, OpenOptions}, io::{Read, Seek, SeekFrom, Write}, path::{Path, PathBuf}, time::UNIX_EPOCH};

pub struct Directory {
    pub root: PathBuf,
    pub path: PathBuf,
    workspace: String,
    identity: String,
    _handles: Vec<File>,
}

fn io(error: std::io::Error) -> String { format!("知识文件访问失败：{error}") }

fn open(path: &Path, directory: bool, write: bool) -> Result<File, String> {
    let mut options = OpenOptions::new();
    options.read(true).write(write);
    #[cfg(windows)] {
        use std::os::windows::fs::OpenOptionsExt;
        options.custom_flags(0x00200000 | if directory { 0x02000000 } else { 0 });
        options.share_mode(if write { 1 } else { 3 });
    }
    let file = options.open(path).map_err(io)?;
    let metadata = file.metadata().map_err(io)?;
    if is_link(&metadata) || (directory && !metadata.is_dir()) || (!directory && !metadata.is_file()) {
        return Err("知识路径包含链接、重解析点或非常规文件".into());
    }
    if !directory && task_safety::identity(&file)?.1 != 1 { return Err("知识文件不允许硬链接".into()); }
    Ok(file)
}

fn exact_name(path: &Path) -> Result<(), String> {
    let parent = path.parent().ok_or("知识路径没有父目录")?;
    let name = path.file_name().ok_or("知识文件名缺失")?;
    if !fs::read_dir(parent).map_err(io)?.filter_map(Result::ok).any(|entry| entry.file_name() == name) {
        return Err("知识路径大小写不一致或使用了文件别名".into());
    }
    Ok(())
}

impl Directory {
    pub fn open(root: &Path, create: bool) -> Result<Option<Self>, String> {
        let workspace = model::hash(task_safety::root_identity(root)?.as_bytes());
        let mut current = PathBuf::new();
        let mut handles = Vec::new();
        for component in root.components() {
            current.push(component);
            if matches!(component, std::path::Component::Prefix(_)) { continue; }
            handles.push(open(&current, true, false)?);
        }
        for name in [".codeghost", "knowledge"] {
            current.push(name);
            match fs::symlink_metadata(&current) {
                Ok(_) => {},
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                    if !create { return Ok(None); }
                    match fs::create_dir(&current) {
                        Ok(()) => {},
                        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {},
                        Err(error) => return Err(io(error)),
                    }
                },
                Err(error) => return Err(io(error)),
            }
            exact_name(&current)?;
            handles.push(open(&current, true, false)?);
        }
        let identity = model::hash(task_safety::identity(handles.last().ok_or("缺少知识目录句柄")?)?.0.as_bytes());
        let directory = Self { root: root.into(), path: current, workspace, identity, _handles: handles };
        directory.verify()?;
        Ok(Some(directory))
    }

    pub fn verify(&self) -> Result<(), String> {
        let current = open(&self.path, true, false)?;
        if model::hash(task_safety::root_identity(&self.root)?.as_bytes()) != self.workspace
            || model::hash(task_safety::identity(&current)?.0.as_bytes()) != self.identity {
            return Err("知识工作区或目录身份发生变化，已停止操作".into());
        }
        Ok(())
    }

    fn file_path(&self, relative: &str) -> Result<PathBuf, String> {
        let path = self.path.join(model::validate_path(relative)?);
        match fs::symlink_metadata(&path) {
            Ok(metadata) => {
                if is_link(&metadata) { return Err("拒绝知识符号链接或重解析点".into()); }
                exact_name(&path)?;
            },
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {},
            Err(error) => return Err(io(error)),
        }
        self.verify()?;
        Ok(path)
    }

    fn read_handle(&self, relative: &str, file: &mut File) -> Result<Document, String> {
        let before = file.metadata().map_err(io)?;
        if before.len() > MAX_BYTES as u64 { return Err("单份知识超过128KiB，未读取或索引".into()); }
        let identity = task_safety::identity(file)?;
        if identity.1 != 1 { return Err("知识文件不允许硬链接".into()); }
        file.seek(SeekFrom::Start(0)).map_err(io)?;
        let mut bytes = Vec::new();
        (&mut *file).take((MAX_BYTES + 1) as u64).read_to_end(&mut bytes).map_err(io)?;
        let after = file.metadata().map_err(io)?;
        if bytes.len() > MAX_BYTES || after.len() != bytes.len() as u64 || before.len() != after.len()
            || before.modified().map_err(io)? != after.modified().map_err(io)? {
            return Err("知识读取期间发生变化，请重新读取".into());
        }
        let current = open(&self.file_path(relative)?, false, false)?;
        if task_safety::identity(&current)? != identity || current.metadata().map_err(io)?.modified().map_err(io)? != after.modified().map_err(io)? {
            return Err("知识文件身份发生变化，请重新读取".into());
        }
        let revision = Revision { workspace_identity: self.workspace.clone(), directory_identity: self.identity.clone(),
            file_identity: model::hash(identity.0.as_bytes()), sha256: model::hash(&bytes),
            modified_ns: after.modified().map_err(io)?.duration_since(UNIX_EPOCH).map_err(|error| error.to_string())?.as_nanos().to_string() };
        let text = String::from_utf8(bytes).map_err(|_| "知识不是UTF-8 Markdown文本")?;
        Ok(model::decode(relative.into(), &text, revision))
    }

    pub fn read(&self, relative: &str) -> Result<Document, String> {
        let mut file = open(&self.file_path(relative)?, false, false)?;
        self.read_handle(relative, &mut file)
    }

    pub fn create(&self, relative: &str, raw: &str) -> Result<Document, String> {
        let path = self.file_path(relative)?;
        let mut temporary = tempfile::NamedTempFile::new_in(&self.path).map_err(io)?;
        temporary.write_all(raw.as_bytes()).map_err(io)?;
        temporary.as_file().sync_all().map_err(io)?;
        self.file_path(relative)?;
        temporary.persist_noclobber(&path).map_err(|error| if error.error.kind() == std::io::ErrorKind::AlreadyExists {
            "同名知识已存在，不会覆盖；请先打开已有文档核对".into()
        } else { io(error.error) })?;
        self.read(relative)
    }

    pub fn update(&self, relative: &str, expected: &Revision, raw: &str) -> Result<Option<Document>, String> {
        let path = self.file_path(relative)?;
        let mut file = open(&path, false, true)?;
        file.try_lock_exclusive().map_err(|_| "另一个进程正在编辑这份知识，草稿未写入，请稍后重试")?;
        let current = self.read_handle(relative, &mut file)?;
        if &current.revision != expected { return Ok(None); }
        self.file_path(relative)?;
        file.seek(SeekFrom::Start(0)).map_err(io)?;
        let result = (|| {
            file.write_all(raw.as_bytes()).map_err(io)?;
            file.set_len(raw.len() as u64).map_err(io)?;
            file.sync_all().map_err(io)?;
            let saved = self.read_handle(relative, &mut file)?;
            if saved.revision.sha256 != model::hash(raw.as_bytes()) { return Err("保存后内容指纹不一致".into()); }
            Ok(saved)
        })();
        result.map(Some).map_err(|error: String| format!("知识保存未确认，文件可能已部分改变；保留草稿并人工核对，禁止自动重试：{error}"))
    }
}
