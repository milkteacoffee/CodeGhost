use super::*;

#[test]
fn bom_utf16_endianness_and_raw_byte_identity_are_preserved() {
    for encoding in ["UTF-8", "UTF-16LE", "UTF-16BE"] {
        let source = write_bytes(None, "标题\r\nold\r\n尾部", Some(encoding), None, 4096).unwrap();
        let document = decode(&source, None).unwrap();
        assert_eq!(document.text, "标题\r\nold\r\n尾部");
        assert_eq!(document.identity.raw_sha256, digest(&source));
        assert!(document.identity.roundtrip);
        let (updated, count) =
            replace_bytes(&source, "old", "new\nmore", false, None, None, 4096).unwrap();
        assert_eq!(count, 1);
        assert_eq!(
            decode(&updated, None).unwrap().text,
            "标题\r\nnew\r\nmore\r\n尾部"
        );
        assert_eq!(
            source.starts_with(&[255, 254]),
            updated.starts_with(&[255, 254])
        );
        assert_eq!(
            source.starts_with(&[254, 255]),
            updated.starts_with(&[254, 255])
        );
    }
    let mut source = vec![0xef, 0xbb, 0xbf];
    source.extend_from_slice(b"old\r\n");
    assert_eq!(
        replace_bytes(&source, "old", "new", false, None, None, 100)
            .unwrap()
            .0,
        [vec![0xef, 0xbb, 0xbf], b"new\r\n".to_vec()].concat()
    );
}

#[test]
fn legacy_encoding_needs_explicit_selection_and_full_write_needs_raw_sha() {
    let source = write_bytes(None, "中文=原文\r\n", Some("gb18030"), None, 100).unwrap();
    assert!(decode(&source, None).unwrap().identity.guessed);
    assert!(
        replace_bytes(&source, "原文", "修改", false, None, None, 100)
            .unwrap_err()
            .contains("CONFIRM_REQUIRED")
    );
    let (updated, _) =
        replace_bytes(&source, "原文", "修改", false, Some("gb18030"), None, 100).unwrap();
    assert_eq!(
        decode(&updated, Some("gb18030")).unwrap().text,
        "中文=修改\r\n"
    );
    assert!(
        write_bytes(Some(&source), "新内容", Some("gb18030"), None, 100)
            .unwrap_err()
            .contains("PREIMAGE_REQUIRED")
    );
    assert!(write_bytes(
        Some(&source),
        "新内容",
        Some("gb18030"),
        Some(&"0".repeat(64)),
        100
    )
    .is_err());
    assert!(write_bytes(
        Some(&source),
        "新内容",
        Some("gb18030"),
        Some(&digest(&source)),
        100
    )
    .is_ok());
}

#[test]
fn explicit_japanese_traditional_and_western_roundtrip_without_loss() {
    for (encoding, text) in [
        ("Shift_JIS", "日本語=設定\r\n"),
        ("Big5", "繁體=設定\n"),
        ("windows-1252", "café=olé\n"),
        ("GBK", "名称=配置\n"),
    ] {
        let bytes = write_bytes(None, text, Some(encoding), None, 1024).unwrap();
        let document = decode(&bytes, Some(encoding)).unwrap();
        assert_eq!(document.text, text);
        assert!(document.identity.roundtrip);
        assert_eq!(document.encode(text, 1024).unwrap(), bytes);
    }
}

#[test]
fn invalid_unsupported_binary_unmappable_and_budget_are_rejected() {
    for bytes in [
        &[0xff][..],
        &[0, 1, 2][..],
        &[0xff, 0xfe, 0, 0][..],
        &[0xff, 0xfe, 0][..],
    ] {
        assert!(decode(bytes, None).is_err());
    }
    assert!(decode(&[0xff, 0xfe], Some("UTF-8"))
        .unwrap_err()
        .contains("BOM_CONFLICT"));
    assert!(charset("ISO-2022-JP").is_err());
    let bytes = write_bytes(None, "café", Some("windows-1252"), None, 20).unwrap();
    assert!(replace_bytes(
        &bytes,
        "café",
        "中文",
        false,
        Some("windows-1252"),
        None,
        100
    )
    .unwrap_err()
    .contains("UNMAPPABLE"));
    assert!(write_bytes(None, "中文", Some("UTF-16LE"), None, 5).is_err());
    assert!(replace_bytes(b"a a", "a", "b", false, None, None, 100).is_err());
}
