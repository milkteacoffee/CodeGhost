use std::{collections::HashSet, path::Path, sync::OnceLock};

pub const MAX_SOURCE_BYTES: u64 = 1024 * 1024;

#[path = "context_policy.rs"]
pub mod context_policy;

pub fn ignored_path(path: &Path, root: &Path) -> bool {
    path.strip_prefix(root).unwrap_or(path).components().any(|component| matches!(component.as_os_str().to_str(),
        Some(".git" | ".codeghost" | ".dgb-local" | "node_modules" | "target" | "dist" | "build" | ".next" | ".cache" | "__pycache__" | "venv" | ".venv")))
}

pub fn workspace_walk(root: &Path) -> ignore::Walk {
    let mut builder = ignore::WalkBuilder::new(root);
    let root = root.to_path_buf();
    let rules = context_policy::load(&root).and_then(|policy| context_policy::matcher(&root, &policy));
    builder.hidden(false).follow_links(false).git_ignore(true).git_global(true).git_exclude(true).require_git(false)
        .filter_entry(move |entry| !ignored_path(entry.path(), &root) && !entry.file_type().is_some_and(|kind| kind.is_symlink())
            && rules.as_ref().is_ok_and(|rules| !rules.matched_path_or_any_parents(entry.path(), entry.file_type().is_some_and(|kind| kind.is_dir())).is_ignore()));
    builder.build()
}

pub fn cache_directory(root: &Path) -> Result<std::path::PathBuf, String> {
    use std::io::Write;
    let mut directory = root.to_path_buf();
    for component in [".codeghost", "index", "code-v1"] {
        directory.push(component);
        if let Ok(metadata) = std::fs::symlink_metadata(&directory) {
            if is_link(&metadata) { return Err("拒绝使用符号链接或重解析点作为索引缓存目录".into()); }
            let resolved = directory.canonicalize().map_err(|error| error.to_string())?;
            if !resolved.starts_with(root) || !directory.is_dir() { return Err("拒绝使用越界或非目录的索引缓存路径".into()); }
        } else { std::fs::create_dir(&directory).map_err(|error| format!("无法创建本地索引缓存：{error}"))?; }
    }
    for entry in std::fs::read_dir(&directory).map_err(|error| error.to_string())? {
        let entry = entry.map_err(|error| error.to_string())?;
        let metadata = std::fs::symlink_metadata(entry.path()).map_err(|error| error.to_string())?;
        if is_link(&metadata) { return Err("索引缓存包含符号链接或重解析点，拒绝读写".into()); }
    }
    let ignore = root.join(".codeghost/index/.gitignore");
    match std::fs::OpenOptions::new().write(true).create_new(true).open(ignore) {
        Ok(mut file) => { file.write_all(b"*\n").map_err(|error| error.to_string())?; }
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
        Err(error) => return Err(format!("无法建立索引缓存忽略规则：{error}")),
    }
    Ok(directory)
}

pub fn read_source(root: &Path, relative: &str) -> Result<String, String> {
    Ok(read_document(root, relative)?.text)
}

pub fn read_document(root: &Path, relative: &str) -> Result<crate::encoded_text::Document, String> {
    use std::io::Read;
    let path = root.join(relative);
    let canonical = path.canonicalize().map_err(|error| error.to_string())?;
    if !canonical.starts_with(root) { return Err("源码路径越过工作区边界".into()); }
    let policy = context_policy::load(root)?;
    let rules = context_policy::matcher(root, &policy)?;
    if ignored_path(&canonical, root) || rules.matched_path_or_any_parents(&path, false).is_ignore()
        || rules.matched_path_or_any_parents(&canonical, false).is_ignore() { return Err("该文件已从自动代码检索中排除".into()); }
    let mut bytes = Vec::new();
    std::fs::File::open(canonical).map_err(|error| error.to_string())?.take(MAX_SOURCE_BYTES + 1)
        .read_to_end(&mut bytes).map_err(|error| error.to_string())?;
    if bytes.len() as u64 > MAX_SOURCE_BYTES { return Err("索引文件超过1MiB上限".into()); }
    let hint = if encoding_rs::Encoding::for_bom(&bytes).is_some() || !bytes.contains(&0) && std::str::from_utf8(&bytes).is_ok() { None }
        else { policy.source_encoding.as_deref() };
    let document = crate::encoded_text::decode(&bytes, hint)?;
    if document.text.len() as u64 > MAX_SOURCE_BYTES { return Err("解码后源码超过1MiB索引上限".into()); }
    Ok(document)
}

pub fn path_prefix(value: &str) -> Result<String, String> {
    let value = value.replace('\\', "/");
    if value.chars().count() > 512 || value.starts_with('/') || value.contains(':') || value.contains('\0')
        || value.split('/').any(|part| part == "..") { return Err("检索目录前缀必须位于工作区内".into()); }
    Ok(value.split('/').filter(|part| !part.is_empty() && *part != ".").collect::<Vec<_>>().join("/"))
}

pub fn is_link(metadata: &std::fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        metadata.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))]
    { metadata.file_type().is_symlink() }
}

pub fn is_text_extension(extension: &str) -> bool {
    static EXTENSIONS: OnceLock<HashSet<String>> = OnceLock::new();
    EXTENSIONS.get_or_init(|| serde_json::from_str(include_str!("../../src/data/textExtensions.json"))
        .expect("共享文本扩展名必须为合法JSON字符串数组"))
        .contains(&extension.to_ascii_lowercase())
}

pub fn is_text_source(path: &Path) -> bool {
    path.extension().and_then(|extension| extension.to_str()).is_some_and(is_text_extension)
}

#[cfg(test)]
mod tests {
    #[test]
    fn shared_extensions_cover_code_and_reject_binary() {
        for extension in ["ts", "vue", "svelte", "kt", "swift", "scala", "dart", "lua", "json", "SQL"] {
            assert!(super::is_text_extension(extension));
        }
        for extension in ["exe", "png", "zip", ""] { assert!(!super::is_text_extension(extension)); }
    }
}
