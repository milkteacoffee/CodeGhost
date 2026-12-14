use crate::source_files;
use sha2::{Digest, Sha256};
use std::{fs, path::Path};

pub(super) struct SourceContent {
    pub content: String,
    pub content_sha256: String,
    pub encoding_warning: Option<String>,
}

pub(super) fn fingerprint(content: &str) -> String {
    format!("{:x}", Sha256::digest(content.as_bytes()))
}

pub(super) fn valid_fingerprint(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}

pub(super) fn read_source(root: &Path, relative: &str, metadata: &fs::Metadata) -> Result<SourceContent, String> {
    let document = source_files::read_document(root, relative)?;
    let current = fs::symlink_metadata(root.join(relative)).map_err(|error| error.to_string())?;
    if !current.is_file()
        || source_files::is_link(&current)
        || super::modified_ns(metadata) != super::modified_ns(&current)
        || metadata.len() != current.len()
        || metadata.len() != document.identity.source_bytes as u64
    {
        return Err("源码读取期间发生变更，下次同步重试".into());
    }
    let encoding_warning=document.identity.guessed.then(|| format!("源码按{}推测解码；修改前须显式确认编码",document.identity.encoding));
    Ok(SourceContent { content: document.text, content_sha256: document.identity.raw_sha256, encoding_warning })
}

#[cfg(test)]
#[path = "source_identity_tests.rs"]
mod tests;
