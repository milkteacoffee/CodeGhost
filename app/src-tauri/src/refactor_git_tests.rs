use super::*;
use std::fs;

#[test]
fn diagnostic_truncation_is_explicit() {
    let directory = tempfile::tempdir().unwrap();
    let argument = format!("--synthetic-{}", "x".repeat(5000));
    let outcome = run(directory.path(), &[&argument], None).unwrap();
    assert!(!outcome.success);
    assert!(outcome.error.contains("省略"), "长Git诊断不得静默截断");
}

#[test]
fn diagnostic_limits_count_unicode_characters_not_utf8_bytes() {
    assert_eq!(diagnostic(b"short"), "short");
    let exact = "中".repeat(MAX_DIAGNOSTIC_CHARACTERS);
    assert_eq!(diagnostic(exact.as_bytes()), exact);
    let longer = format!("{exact}😀中文");
    let result = diagnostic(longer.as_bytes());
    assert!(result.starts_with(&exact));
    assert!(result.contains("省略3个字符"));
    assert!(diagnostic(b"invalid-\xff").contains('�'));
}

#[test]
fn extended_windows_paths_are_normalized_without_changing_other_paths() {
    assert_eq!(argument_path(Path::new(r"\\?\D:\source\a.ts")), r"D:\source\a.ts");
    assert_eq!(argument_path(Path::new(r"\\?\UNC\server\share\a.ts")), r"\\server\share\a.ts");
    assert_eq!(argument_path(Path::new("src/中文.ts")), "src/中文.ts");
}

#[test]
fn git_failures_and_output_boundaries_are_not_reported_as_success() {
    let directory = tempfile::tempdir().unwrap();
    assert!(run(&directory.path().join("missing"), &["status"], None).is_err());
    assert!(checked(directory.path(), &["not-a-git-command"], None).unwrap_err().contains("Git操作失败"));
    let mut output = tempfile::tempfile().unwrap();
    output.write_all(b"raw\0\xff").unwrap();
    assert_eq!(read_output(output).unwrap(), b"raw\0\xff");
    let oversized = tempfile::tempfile().unwrap();
    oversized.set_len(MAX_OUTPUT_BYTES + 1).unwrap();
    assert!(read_output(oversized).unwrap_err().contains("32MiB"));
}

#[test]
fn git_output_read_failure_is_not_an_empty_success() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("write-only");
    let write_only = fs::OpenOptions::new().write(true).create_new(true).open(&path).unwrap();
    assert!(read_output(write_only).is_err());
    assert_eq!(fs::read(path).unwrap(), b"");
    #[cfg(windows)]
    assert!(read_output(crate::refactor_fs::open_checked(directory.path(), true).unwrap()).is_err());
}

#[test]
fn raw_git_staging_preserves_binary_and_unicode_paths() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path();
    checked(root, &["init", "-q"], None).unwrap();
    let empty = stage_raw_files(root, &[]).unwrap();
    assert!(!empty.is_empty());
    fs::write(root.join("中文 file.bin"), b"raw\0\xff\r\n").unwrap();
    let tree = stage_raw_files(root, &["中文 file.bin".into()]).unwrap();
    assert_ne!(empty, tree);
    assert_eq!(checked(root, &["show", &format!("{tree}:中文 file.bin")], None).unwrap(), b"raw\0\xff\r\n");
    assert!(text(root, &["show", &format!("{tree}:中文 file.bin")]).unwrap_err().contains("UTF-8"));
    assert!(stage_raw_files(root, &["missing.bin".into()]).is_err());
}

#[test]
fn actual_git_output_above_budget_is_rejected_not_truncated() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path();
    checked(root, &["init", "-q"], None).unwrap();
    let source = vec![b'x'; MAX_OUTPUT_BYTES as usize + 1024];
    let hash = checked(root, &["hash-object", "-w", "--stdin"], Some(&source)).unwrap();
    let hash = String::from_utf8(hash).unwrap();
    assert!(run(root, &["cat-file", "blob", hash.trim()], None).err().unwrap().contains("32MiB"));
}
