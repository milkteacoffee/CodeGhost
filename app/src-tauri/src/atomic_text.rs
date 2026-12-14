use crate::workspace::WorkspaceState;
use std::{fs, io::{Read, Write}};

pub enum Preimage<'a> { Any, Missing, Bytes(&'a [u8]) }

/// Replace directory entry rather than truncating a possibly linked target.
pub fn write(workspace: &WorkspaceState, workspace_path: Option<&str>, input: &str, bytes: &[u8]) -> Result<(), String> {
    write_checked(workspace, workspace_path, input, bytes, Preimage::Any)
}

pub fn write_checked(workspace: &WorkspaceState, workspace_path: Option<&str>, input: &str, bytes: &[u8], expected: Preimage<'_>) -> Result<(), String> {
    let target = workspace.resolve_for_write_for(workspace_path, input)?;
    let parent = target.parent().ok_or("目标缺少父目录")?;
    let mut existing = parent;
    while !existing.exists() { existing = existing.parent().ok_or("目标父目录不可用")?; }
    let _parents = crate::portable_update::lock_ancestors(existing)?;
    fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    let _created_parents = crate::portable_update::lock_ancestors(parent)?;
    if workspace.resolve_for_write_for(workspace_path, input)? != target { return Err("写入期间路径已变化".into()); }
    let permissions = fs::metadata(&target).ok().map(|metadata| metadata.permissions());
    let mut temporary = tempfile::NamedTempFile::new_in(parent).map_err(|error| error.to_string())?;
    temporary.write_all(bytes).map_err(|error| error.to_string())?;
    if let Some(permissions) = permissions { temporary.as_file().set_permissions(permissions).map_err(|error| error.to_string())?; }
    temporary.as_file().sync_all().map_err(|error| error.to_string())?;
    if workspace.resolve_for_write_for(workspace_path, input)? != target { return Err("提交前路径已变化".into()); }
    match expected {
        Preimage::Any => {},
        Preimage::Missing => match fs::symlink_metadata(&target) {
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {},
            _ => return Err("TEXT_PREIMAGE_CONFLICT: 创建前目标已出现，未覆盖".into()),
        },
        Preimage::Bytes(previous) => {
            let file=fs::File::open(&target).map_err(|_| "TEXT_PREIMAGE_CONFLICT: 提交前文件已变化")?;
            let mut current=Vec::new();
            file.take(previous.len() as u64+1).read_to_end(&mut current).map_err(|_| "提交前原文复核失败")?;
            if current!=previous { return Err("TEXT_PREIMAGE_CONFLICT: 提交前原始字节已变化，未覆盖".into()); }
        },
    }
    temporary.persist(&target).map_err(|error| error.to_string())?;
    Ok(())
}
