use super::*;
use crate::encoded_text::{self, digest, write_bytes};

fn fixture() -> (tempfile::TempDir, WorkspaceState) {
    let directory = tempfile::tempdir().unwrap();
    let workspace = WorkspaceState::new(directory.path().canonicalize().unwrap());
    (directory, workspace)
}

#[test]
fn encoded_agent_read_replace_and_full_write_keep_original_bytes_and_bom() {
    for encoding in [
        "UTF-16LE",
        "UTF-16BE",
        "gb18030",
        "GBK",
        "Big5",
        "Shift_JIS",
        "windows-1252",
    ] {
        let (directory, workspace) = fixture();
        let text = if encoding == "windows-1252" {
            "café=old\r\ntail\n"
        } else {
            "name=old\r\ntail\n"
        };
        let original = write_bytes(None, text, Some(encoding), None, 4096).unwrap();
        let path = directory.path().join("source.txt");
        fs::write(&path, &original).unwrap();
        let read = read_file_encoded_in_workspace(
            &workspace,
            "source.txt".into(),
            None,
            Some(encoding.into()),
        );
        assert!(read.success, "{:?}", read.error);
        assert_eq!(read.data.as_deref(), Some(text));
        let identity = read.text_identity.unwrap();
        assert_eq!(identity.raw_sha256, digest(&original));
        let proof = format!("{}\n{}\n{}\n{}\n{}", digest(&original), encoding, identity.bom_bytes, original.len(), text);
        assert_eq!(identity.read_sha256, Some(digest(proof.as_bytes())));
        assert!(identity.roundtrip);
        let replaced = replace_text_encoded_in_workspace(
            &workspace,
            "source.txt".into(),
            "old".into(),
            "new\nmore".into(),
            None,
            None,
            Some(encoding.into()),
            Some(identity.raw_sha256),
        );
        assert!(replaced.success, "{:?}", replaced.error);
        assert_eq!(replaced.changed, Some(true));
        let changed = fs::read(&path).unwrap();
        assert_eq!(
            encoded_text::decode(&changed, Some(encoding)).unwrap().text,
            text.replace("old", "new\r\nmore")
        );
        let blocked = write_file_encoded_in_workspace(
            &workspace,
            "source.txt".into(),
            "fresh".into(),
            None,
            Some(encoding.into()),
            None,
        );
        assert!(!blocked.success);
        assert_eq!(fs::read(&path).unwrap(), changed);
        let written = write_file_encoded_in_workspace(
            &workspace,
            "source.txt".into(),
            "fresh\r\n".into(),
            None,
            Some(encoding.into()),
            Some(digest(&changed)),
        );
        assert!(written.success, "{:?}", written.error);
        let bytes = fs::read(&path).unwrap();
        assert_eq!(
            encoded_text::decode(&bytes, Some(encoding)).unwrap().text,
            "fresh\r\n"
        );
        assert_eq!(
            &bytes[..identity.bom_bytes],
            &original[..identity.bom_bytes]
        );
    }
}

#[test]
fn guesses_conflicts_unmappable_and_reference_writes_fail_without_touching_files() {
    let (directory, workspace) = fixture();
    let path = directory.path().join("legacy.txt");
    let original = write_bytes(None, "café=old\r\n", Some("windows-1252"), None, 4096).unwrap();
    fs::write(&path, &original).unwrap();
    for (encoding, expected, new) in [
        (None, None, "new"),
        (Some("windows-1252"), Some("0".repeat(64)), "new"),
        (Some("windows-1252"), None, "中文"),
    ] {
        let result = replace_text_encoded_in_workspace(
            &workspace,
            "legacy.txt".into(),
            "old".into(),
            new.into(),
            None,
            None,
            encoding.map(str::to_owned),
            expected,
        );
        assert!(!result.success);
        assert_eq!(result.changed, None);
        assert_eq!(fs::read(&path).unwrap(), original);
    }
    assert_eq!(
        fs::read_dir(directory.path()).unwrap().count(),
        1,
        "拒绝的编辑不能留下临时文件"
    );
}

#[test]
fn mixed_encoding_content_search_is_read_only_and_reports_decoding() {
    let (directory, workspace) = fixture();
    for (name, encoding) in [("a.ts", "UTF-8"), ("b.ts", "UTF-16LE"), ("c.ts", "gb18030")] {
        fs::write(
            directory.path().join(name),
            write_bytes(
                None,
                "// 中文 needle\r\nexport const value=1;\r\n",
                Some(encoding),
                None,
                4096,
            )
            .unwrap(),
        )
        .unwrap();
    }
    fs::write(directory.path().join("binary.dat"), [0, 1, 2]).unwrap();
    let result = search_content_in_workspace(&workspace, "中文 needle".into(), None, None, None);
    assert!(result.success);
    assert_eq!(result.data.unwrap().len(), 3);
    let summary = result.search_summary.unwrap();
    assert_eq!(summary.decoded_non_utf8, 2);
    assert_eq!(summary.guessed_encoding, 1);
    assert_eq!(summary.skipped_non_text, 1);
}

#[test]
fn project_encoding_is_explicit_and_does_not_override_valid_utf8() {
    let (directory, workspace) = fixture();
    let root = directory.path().canonicalize().unwrap();
    let mut policy = crate::source_files::context_policy::ContextPolicy::default();
    policy.source_encoding = Some("Shift_JIS".into());
    crate::source_files::context_policy::save(
        &root,
        policy,
        &crate::source_files::context_policy::revision(&root).unwrap(),
    )
    .unwrap();
    for (name, encoding, text) in [
        ("legacy.ts", "Shift_JIS", "// 日本語\nexport const value=1;"),
        ("unicode.ts", "UTF-8", "// 中文🙂\nexport const other=2;"),
    ] {
        let original = write_bytes(None, text, Some(encoding), None, 4096).unwrap();
        fs::write(root.join(name), &original).unwrap();
        let result = read_file_in_workspace(&workspace, name.into(), None);
        assert!(result.success);
        assert_eq!(result.data.as_deref(), Some(text));
        let source = crate::source_files::read_document(&root, name).unwrap();
        assert_eq!(source.text, text);
        assert_eq!(source.identity.raw_sha256, digest(&original));
    }
}
