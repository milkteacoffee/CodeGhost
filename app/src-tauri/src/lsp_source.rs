//! 语言服务器接收已确认编码的Unicode正文；不推测后生成诊断或编辑建议。
use std::{fs::File, io::Read, path::Path};
const MAX_BYTES: u64 = 2 * 1024 * 1024;

pub fn read(root: &Path, path: &Path) -> Result<String, String> {
    let file = File::open(path).map_err(|error| format!("无法读取语言服务器文档：{error}"))?;
    if !file
        .metadata()
        .map_err(|error| error.to_string())?
        .is_file()
    {
        return Err("语言服务器文档不是普通文件".into());
    }
    let mut bytes = Vec::new();
    file.take(MAX_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| error.to_string())?;
    if bytes.len() as u64 > MAX_BYTES {
        return Err("语言服务器文档不能超过2MiB".into());
    }
    let hint = if encoding_rs::Encoding::for_bom(&bytes).is_some()
        || !bytes.contains(&0) && std::str::from_utf8(&bytes).is_ok()
    {
        None
    } else {
        crate::source_files::context_policy::load(root)?.source_encoding
    };
    let document = crate::encoded_text::decode(&bytes, hint.as_deref())?;
    if document.identity.guessed {
        return Err(
            "语言服务器文档编码仅为推测；请先在项目代码智能设置确认旧编码，未发送不可靠诊断正文"
                .into(),
        );
    }
    Ok(document.text)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn documents_use_bom_or_confirmed_project_encoding_without_changing_bytes() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().canonicalize().unwrap();
        let path = root.join("source.ts");
        for encoding in ["UTF-16LE", "UTF-16BE", "gb18030", "Shift_JIS"] {
            let text = if encoding == "Shift_JIS" {
                "// 日本語\r\nconst value=1;"
            } else {
                "// 中文\r\nconst value=1;"
            };
            let bytes =
                crate::encoded_text::write_bytes(None, text, Some(encoding), None, 4096).unwrap();
            std::fs::write(&path, &bytes).unwrap();
            let mut policy = crate::source_files::context_policy::ContextPolicy::default();
            policy.source_encoding = Some(encoding.into());
            crate::source_files::context_policy::save(
                &root,
                policy,
                &crate::source_files::context_policy::revision(&root).unwrap(),
            )
            .unwrap();
            assert_eq!(read(&root, &path).unwrap(), text);
            assert_eq!(std::fs::read(&path).unwrap(), bytes);
        }
    }
    #[test]
    fn ambiguous_and_oversized_documents_do_not_produce_diagnostics() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().canonicalize().unwrap();
        let path = root.join("source.ts");
        std::fs::write(
            &path,
            crate::encoded_text::write_bytes(None, "// 中文", Some("gb18030"), None, 4096).unwrap(),
        )
        .unwrap();
        assert!(read(&root, &path).unwrap_err().contains("推测"));
        std::fs::write(&path, vec![b'x'; MAX_BYTES as usize + 1]).unwrap();
        assert!(read(&root, &path).unwrap_err().contains("2MiB"));
    }
}
