//! 文件工具复用统一编码合同；写入前复核原字节，错误不留下半成品。
use super::FsResult;
use crate::{atomic_text::Preimage, encoded_text, workspace::WorkspaceState};
use std::{fs, io::Read, path::Path};

fn bytes(path: &Path, limit: usize) -> Result<Option<Vec<u8>>, String> {
    let file = match fs::File::open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.to_string()),
    };
    let metadata = file.metadata().map_err(|error| error.to_string())?;
    if !metadata.is_file() {
        return Err("READ_FILE_IS_DIRECTORY: 目标不是普通文件；目录请先list_dir".into());
    }
    if metadata.len() > limit as u64 {
        return Err(format!("文件超过 {} 字节读取上限", limit));
    }
    let mut bytes = Vec::new();
    file.take(limit as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| error.to_string())?;
    if bytes.len() > limit {
        return Err("读取期间文件增长并超过有界上限".into());
    }
    Ok(Some(bytes))
}

fn hint(root: &Path, bytes: &[u8], explicit: Option<&str>) -> Result<Option<String>, String> {
    if let Some(label) = explicit.filter(|value| !value.is_empty() && *value != "auto") {
        return Ok(Some(label.into()));
    }
    if encoding_rs::Encoding::for_bom(bytes).is_some()
        || !bytes.contains(&0) && std::str::from_utf8(bytes).is_ok()
    {
        return Ok(None);
    }
    Ok(crate::source_files::context_policy::load(root)?.source_encoding)
}

pub fn read_file_encoded_in_workspace(
    workspace: &WorkspaceState,
    path: String,
    workspace_path: Option<String>,
    encoding: Option<String>,
) -> FsResult<String> {
    let result = (|| {
        let (path, root) = workspace.resolve_read_for(workspace_path.as_deref(), &path)?;
        if path.is_dir() {
            return Err("READ_FILE_IS_DIRECTORY: 目标是目录，请先list_dir".into());
        }
        let raw = bytes(&path, 2 * 1024 * 1024)
            .map_err(|error| {
                if error.contains("上限") {
                    "文件超过 2 MiB 读取上限，请使用内容搜索或字节分页".into()
                } else {
                    error
                }
            })?
            .ok_or("文件不存在")?;
        let label = hint(&root, &raw, encoding.as_deref())?;
        encoded_text::decode(&raw, label.as_deref())
    })();
    match result {
        Ok(mut document) => {
            let identity = &mut document.identity;
            // UTF-8 原文可直接复核原始散列。转码后用同一次读取的身份绑定完整正文。
            if identity.encoding != "UTF-8" && !identity.guessed && identity.roundtrip {
                use sha2::{Digest, Sha256};
                let header = format!("{}\n{}\n{}\n{}\n", identity.raw_sha256, identity.encoding,
                    identity.bom_bytes, identity.source_bytes);
                let digest = Sha256::new().chain_update(header).chain_update(document.text.as_bytes());
                identity.read_sha256 = Some(format!("{:x}", digest.finalize()));
            }
            let mut result = FsResult::ok(document.text);
            result.text_identity = Some(document.identity);
            result
        }
        Err(error) => FsResult::err(error),
    }
}

pub fn write_file_encoded_in_workspace(
    workspace: &WorkspaceState,
    requested: String,
    content: String,
    workspace_path: Option<String>,
    encoding: Option<String>,
    expected_sha256: Option<String>,
) -> FsResult<()> {
    let result = (|| {
        let path = workspace.resolve_for_write_for(workspace_path.as_deref(), &requested)?;
        let root = workspace.root_for(workspace_path.as_deref())?;
        let previous = bytes(&path, crate::text_edit::MAX_EDIT_BYTES)?;
        let label = hint(
            &root,
            previous.as_deref().unwrap_or_default(),
            encoding.as_deref(),
        )?;
        let encoded = encoded_text::write_bytes(
            previous.as_deref(),
            &content,
            label.as_deref(),
            expected_sha256.as_deref(),
            crate::text_edit::MAX_EDIT_BYTES,
        )?;
        if previous.as_ref() == Some(&encoded) {
            return Ok(false);
        }
        let preimage = previous
            .as_deref()
            .map_or(Preimage::Missing, Preimage::Bytes);
        crate::atomic_text::write_checked(
            workspace,
            workspace_path.as_deref(),
            &requested,
            &encoded,
            preimage,
        )?;
        Ok(true)
    })();
    match result {
        Ok(changed) => FsResult::ok(()).with_changed(Some(changed)),
        Err(error) => FsResult::err(error),
    }
}

pub fn replace_text_encoded_in_workspace(
    workspace: &WorkspaceState,
    requested: String,
    old: String,
    new: String,
    all: Option<bool>,
    workspace_path: Option<String>,
    encoding: Option<String>,
    expected_sha256: Option<String>,
) -> FsResult<usize> {
    let result = (|| {
        let path = workspace.resolve_for_write_for(workspace_path.as_deref(), &requested)?;
        let root = workspace.root_for(workspace_path.as_deref())?;
        let previous = bytes(&path, crate::text_edit::MAX_EDIT_BYTES)?.ok_or("替换目标不存在")?;
        let label = hint(&root, &previous, encoding.as_deref())?;
        let (encoded, count) = encoded_text::replace_bytes(
            &previous,
            &old,
            &new,
            all.unwrap_or(false),
            label.as_deref(),
            expected_sha256.as_deref(),
            crate::text_edit::MAX_EDIT_BYTES,
        )?;
        let changed = previous != encoded;
        if changed {
            crate::atomic_text::write_checked(
                workspace,
                workspace_path.as_deref(),
                &requested,
                &encoded,
                Preimage::Bytes(&previous),
            )?;
        }
        Ok((count, changed))
    })();
    match result {
        Ok((count, changed)) => FsResult::ok(count).with_changed(Some(changed)),
        Err(error) => FsResult::err(error),
    }
}
