use super::*;
use serde::Serialize;

fn workspace_fixture() -> (tempfile::TempDir, WorkspaceState) {
    let directory = tempfile::tempdir().unwrap();
    let workspace = WorkspaceState::new(directory.path().canonicalize().unwrap());
    (directory, workspace)
}

fn assert_success<T: Serialize>(result: &FsResult<T>, changed: Option<bool>) {
    assert!(result.success, "{:?}", result.error);
    assert!(result.data.is_some());
    assert!(result.error.is_none());
    assert_eq!(result.changed, changed);
    let json = serde_json::to_value(result).unwrap();
    match changed {
        Some(expected) => assert_eq!(json.get("changed"), Some(&serde_json::json!(expected))),
        None => assert!(json.get("changed").is_none(), "{json}"),
    }
}

fn assert_failure<T: Serialize>(result: &FsResult<T>) {
    assert!(!result.success);
    assert!(result.data.is_none());
    assert!(result.error.as_ref().is_some_and(|error| !error.is_empty()));
    assert_eq!(result.changed, None);
    let json = serde_json::to_value(result).unwrap();
    assert!(json.get("changed").is_none(), "{json}");
}

#[test]
fn content_change_text_new_file_reports_true_and_writes_exact_bytes() {
    let (directory, workspace) = workspace_fixture();
    let content = "\u{feff}原生文本\r\nsecond line\n";
    let result =
        write_file_in_workspace(&workspace, "nested/中文.txt".into(), content.into(), None);
    assert_success(&result, Some(true));
    assert_eq!(
        fs::read(directory.path().join("nested/中文.txt")).unwrap(),
        content.as_bytes()
    );
}

#[test]
fn content_change_text_identical_bytes_report_false() {
    let (directory, workspace) = workspace_fixture();
    let path = directory.path().join("same.txt");
    let content = "\u{feff}相同\r\nline\n";
    fs::write(&path, content).unwrap();
    let result = write_file_in_workspace(&workspace, "same.txt".into(), content.into(), None);
    assert_success(&result, Some(false));
    assert_eq!(fs::read(path).unwrap(), content.as_bytes());
}

#[test]
fn content_change_text_real_byte_changes_report_true() {
    let (directory, workspace) = workspace_fixture();
    let path = directory.path().join("changed.txt");
    for (before, after) in [
        ("before", "after!"),
        ("long content", "short"),
        ("line\r\n", "line\n"),
    ] {
        fs::write(&path, before).unwrap();
        let result = write_file_in_workspace(&workspace, "changed.txt".into(), after.into(), None);
        assert_success(&result, Some(true));
        assert_eq!(fs::read(&path).unwrap(), after.as_bytes());
    }
}

#[test]
fn content_change_text_empty_creation_rewrite_and_truncation_are_distinct() {
    let (directory, workspace) = workspace_fixture();
    let path = directory.path().join("empty.txt");
    for (content, changed) in [
        ("", true),
        ("", false),
        ("value", true),
        ("", true),
        ("", false),
    ] {
        let result = write_file_in_workspace(&workspace, "empty.txt".into(), content.into(), None);
        assert_success(&result, Some(changed));
        assert_eq!(fs::read(&path).unwrap(), content.as_bytes());
    }
}

#[test]
fn content_change_text_failed_write_does_not_claim_a_change() {
    let (directory, workspace) = workspace_fixture();
    fs::create_dir(directory.path().join("target")).unwrap();
    let result = write_file_in_workspace(&workspace, "target".into(), "value".into(), None);
    assert_failure(&result);
    assert!(directory.path().join("target").is_dir());
    assert!(fs::read_dir(directory.path().join("target"))
        .unwrap()
        .next()
        .is_none());
}

#[test]
fn content_change_replace_same_value_reports_false_with_a_positive_match_count() {
    let (directory, workspace) = workspace_fixture();
    let path = directory.path().join("replace.txt");
    for content in ["前\nvalue\n尾\n", "前\r\nvalue\r\n尾\r\n"] {
        fs::write(&path, content).unwrap();
        let result = replace_text_in_workspace(
            &workspace,
            "replace.txt".into(),
            "value".into(),
            "value".into(),
            None,
            None,
        );
        assert_success(&result, Some(false));
        assert_eq!(result.data, Some(1));
        assert_eq!(fs::read(&path).unwrap(), content.as_bytes());
    }
}

#[test]
fn content_change_replace_lf_crlf_normalized_same_value_preserves_original_bytes() {
    let (directory, workspace) = workspace_fixture();
    let path = directory.path().join("normalized.txt");
    for (content, old, new, replace_all, count) in [
        ("\u{feff}前\r\na\r\nb\r\n尾\r\n", "a\nb", "a\r\nb", false, 1),
        ("前\na\nb\n尾\n", "a\r\nb", "a\nb", false, 1),
        ("前\r\na\r\nb\r\n尾\r\n", "a\nb", "a\nb", false, 1),
        ("前\na\nb\n尾\n", "a\r\nb", "a\r\nb", false, 1),
        (
            "前\r\na\r\nb\r\n中\na\nb\n尾\r\n",
            "a\nb",
            "a\r\nb",
            true,
            2,
        ),
        (
            "前\r\na\r\nb\r\n中\na\nb\n尾\r\n",
            "a\r\nb",
            "a\nb",
            true,
            2,
        ),
    ] {
        fs::write(&path, content).unwrap();
        let result = replace_text_in_workspace(
            &workspace,
            "normalized.txt".into(),
            old.into(),
            new.into(),
            Some(replace_all),
            None,
        );
        assert_success(&result, Some(false));
        assert_eq!(result.data, Some(count));
        assert_eq!(fs::read(&path).unwrap(), content.as_bytes());
    }
}

#[test]
fn content_change_replace_real_changes_preserve_local_endings_and_report_true() {
    let (directory, workspace) = workspace_fixture();
    let path = directory.path().join("replace.txt");
    for (before, old, new, replace_all, after, count) in [
        (
            "前\na\nb\n尾\n",
            "a\r\nb",
            "x\r\ny",
            false,
            "前\nx\ny\n尾\n",
            1,
        ),
        (
            "\u{feff}前\r\na\r\nb\r\n尾\r\n",
            "a\nb",
            "x\ny",
            false,
            "\u{feff}前\r\nx\r\ny\r\n尾\r\n",
            1,
        ),
        (
            "a\r\nb\r\n中\na\nb\n",
            "a\nb",
            "x\ny",
            true,
            "x\r\ny\r\n中\nx\ny\n",
            2,
        ),
        ("value", "value", "", false, "", 1),
    ] {
        fs::write(&path, before).unwrap();
        let result = replace_text_in_workspace(
            &workspace,
            "replace.txt".into(),
            old.into(),
            new.into(),
            Some(replace_all),
            None,
        );
        assert_success(&result, Some(true));
        assert_eq!(result.data, Some(count));
        assert_eq!(fs::read(&path).unwrap(), after.as_bytes());
    }
}

#[test]
fn content_change_replace_unmatched_or_invalid_request_fails_without_false() {
    let (directory, workspace) = workspace_fixture();
    let path = directory.path().join("replace.txt");
    let content = "value\r\nvalue\r\n尾\n";
    fs::write(&path, content).unwrap();
    for old in ["missing", "", "value"] {
        let result = replace_text_in_workspace(
            &workspace,
            "replace.txt".into(),
            old.into(),
            "new".into(),
            None,
            None,
        );
        assert_failure(&result);
        if old == "missing" {
            assert!(result.error.as_ref().unwrap().contains("未找到"));
        }
        assert_eq!(fs::read(&path).unwrap(), content.as_bytes());
    }
}

#[cfg(windows)]
#[test]
fn unreadable_text_preimage_refuses_write_without_claiming_a_change() {
    use std::os::windows::fs::OpenOptionsExt;
    use windows_sys::Win32::Storage::FileSystem::{FILE_SHARE_DELETE, FILE_SHARE_WRITE};
    let (directory, workspace) = workspace_fixture();
    let path = directory.path().join("unobserved.txt");
    fs::write(&path, b"same bytes").unwrap();
    // Deny read observation while permitting the actual write and path resolution.
    let held = fs::OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_WRITE | FILE_SHARE_DELETE)
        .open(&path)
        .unwrap();
    assert_eq!(file_change::content_changed(&path, b"same bytes"), None);
    let result = write_file_in_workspace(
        &workspace,
        "unobserved.txt".into(),
        "same bytes".into(),
        None,
    );
    drop(held);
    // 编码保真要求先读到原始字节；不能观察原文时拒绝覆盖，而非假定UTF-8。
    assert_failure(&result);
    assert_eq!(fs::read(path).unwrap(), b"same bytes");
}

#[cfg(windows)]
#[test]
fn content_change_text_locked_write_failure_has_no_changed_flag() {
    use std::os::windows::fs::OpenOptionsExt;
    let (directory, workspace) = workspace_fixture();
    let path = directory.path().join("locked.txt");
    fs::write(&path, b"original").unwrap();
    let held = fs::OpenOptions::new()
        .read(true)
        .share_mode(0)
        .open(&path)
        .unwrap();
    let result = write_file_in_workspace(&workspace, "locked.txt".into(), "updated".into(), None);
    drop(held);
    assert_failure(&result);
    assert_eq!(fs::read(path).unwrap(), b"original");
}
