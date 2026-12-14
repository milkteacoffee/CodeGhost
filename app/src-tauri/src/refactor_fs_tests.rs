use super::*;

#[test]
fn reserved_device_names_and_aliases_are_rejected_before_io() {
    for path in ["COM¹.txt", "lpt²", "COM³.js", "CONIN$", "conout$.txt", "src/LPT9.ts"] {
        assert!(validate_relative(path).is_err(), "设备名称不得进入文件操作：{path}");
    }
}

#[test]
fn relative_paths_validate_boundaries_without_rejecting_normal_unicode() {
    for path in ["", "/a", "a/", "a//b", "./a", "a/../b", "a\\b", "a:b", "a?b", "a\tb",
        "file.", " file", "file ", ".git/config", ".agents/rules", "COM1.txt"] {
        assert!(validate_relative(path).is_err(), "{path}");
    }
    assert!(validate_relative(&"a".repeat(513)).is_err());
    assert!(validate_relative(&"a".repeat(512)).is_ok());
    for path in ["src/中文.ts", "COM10.ts", "acompany.js", "src/config.ts"] { assert!(validate_relative(path).is_ok()); }
}

#[test]
fn workspace_identity_and_target_types_fail_closed() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    fs::write(root.join("file"), b"original").unwrap();
    assert!(workspace_identity(Path::new("relative")).is_err());
    assert!(workspace_identity(&root.join("missing")).is_err());
    let mut noncanonical = root.as_os_str().to_os_string();
    noncanonical.push(std::path::MAIN_SEPARATOR_STR);
    noncanonical.push("..");
    assert!(workspace_identity(Path::new(&noncanonical)).is_err());
    assert!(workspace_identity(&root.join("file")).is_err());
    assert!(open_checked(&root.join("file"), true).is_err());
    assert!(open_checked(&root, false).is_err());
    assert!(checked_path(&root, "file/child").is_err());
    fs::create_dir(root.join("folder")).unwrap();
    assert!(checked_path(&root, "folder").is_err());
    assert!(create_parents(&root, "file/child").is_err());
    assert_eq!(fs::read(root.join("file")).unwrap(), b"original");
}

#[test]
fn bounded_reads_and_conflicted_writes_preserve_existing_bytes() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    assert_eq!(read_file(&root, "missing").unwrap(), None);
    let large = File::create(root.join("large.bin")).unwrap();
    large.set_len((MAX_FILE_BYTES + 1) as u64).unwrap();
    drop(large);
    assert!(read_file(&root, "large.bin").unwrap_err().contains("8MiB"));
    OpenOptions::new().write(true).open(root.join("large.bin")).unwrap().set_len(MAX_FILE_BYTES as u64).unwrap();
    assert_eq!(read_file(&root, "large.bin").unwrap().unwrap().len(), MAX_FILE_BYTES);
    fs::write(root.join("a.ts"), b"original").unwrap();
    assert!(write_checked(&root, "a.ts", Some(b"overwrite"), "missing").is_err());
    assert!(write_checked(&root, "a.ts", Some(&vec![0; MAX_FILE_BYTES + 1]), "missing").is_err());
    assert_eq!(fs::read(root.join("a.ts")).unwrap(), b"original");
    assert!(write_checked(&root, "a.ts", None, "missing").is_err());
}

#[test]
fn create_replace_and_remove_enforce_each_preimage() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    write_checked(&root, "src/deep/file.bin", Some(b"first\0\xff"), "missing").unwrap();
    create_parents(&root, "src/deep/another.bin").unwrap();
    let before = fingerprint(Some(b"first\0\xff"));
    write_checked(&root, "src/deep/file.bin", Some(b"second"), &before).unwrap();
    assert_eq!(read_file(&root, "src/deep/file.bin").unwrap().unwrap(), b"second");
    write_checked(&root, "src/deep/file.bin", None, &fingerprint(Some(b"second"))).unwrap();
    write_checked(&root, "src/deep/file.bin", None, "missing").unwrap();
    assert!(read_file(&root, "src/deep/file.bin").unwrap().is_none());
    assert!(fs::read_dir(root.join("src/deep")).unwrap().next().is_none());
}

#[test]
fn hardlinks_and_windows_case_aliases_cannot_be_written() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    fs::write(root.join("original.ts"), b"protected").unwrap();
    fs::hard_link(root.join("original.ts"), root.join("alias.ts")).unwrap();
    assert!(write_checked(&root, "alias.ts", Some(b"wrong"), &fingerprint(Some(b"protected"))).is_err());
    assert_eq!(fs::read(root.join("original.ts")).unwrap(), b"protected");
    #[cfg(windows)]
    assert!(checked_path(&root, "ORIGINAL.ts").unwrap_err().contains("别名"));
}

#[test]
fn missing_workspace_cannot_create_parents_or_temporary_files() {
    let directory = tempfile::tempdir().unwrap();
    let missing = directory.path().join("missing-workspace");
    assert!(create_parents(&missing, "sub/file.ts").is_err());
    assert!(write_checked(&missing, "file.ts", Some(b"new"), "missing").is_err());
    assert!(!missing.exists());
    assert!(fs::read_dir(directory.path()).unwrap().next().is_none());
}

#[cfg(windows)]
#[test]
fn oversized_filename_is_rejected_without_creating_any_file() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    let relative = format!("{}.ts", "a".repeat(300));
    assert!(validate_relative(&relative).is_ok());
    assert!(checked_path(&root, &relative).is_err());
    assert!(fs::read_dir(&root).unwrap().next().is_none());
}

#[cfg(windows)]
#[test]
fn locked_and_readonly_files_fail_without_overwrite_or_temporary_leaks() {
    use std::os::windows::fs::OpenOptionsExt;
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    let path = root.join("protected.ts");
    fs::write(&path, b"original").unwrap();
    let lock = OpenOptions::new().read(true).share_mode(0).open(&path).unwrap();
    assert!(read_file(&root, "protected.ts").is_err());
    drop(lock);
    let original_permissions = fs::metadata(&path).unwrap().permissions();
    let mut readonly = original_permissions.clone();
    readonly.set_readonly(true);
    fs::set_permissions(&path, readonly).unwrap();
    let outcome = write_checked(&root, "protected.ts", Some(b"replacement"), &fingerprint(Some(b"original")));
    fs::set_permissions(&path, original_permissions).unwrap();
    assert!(outcome.is_err());
    assert_eq!(fs::read(&path).unwrap(), b"original");
    assert_eq!(fs::read_dir(&root).unwrap().count(), 1);
}

#[cfg(windows)]
#[test]
fn delete_sharing_lock_preserves_original_file_without_temporary_leaks() {
    use std::os::windows::fs::OpenOptionsExt;
    use windows_sys::Win32::Storage::FileSystem::{FILE_SHARE_READ, FILE_SHARE_WRITE};

    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    let path = root.join("protected.ts");
    fs::write(&path, b"original").unwrap();
    let lock = OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
        .open(&path)
        .unwrap();
    let outcome = write_checked(&root, "protected.ts", None, &fingerprint(Some(b"original")));
    drop(lock);

    assert!(outcome.is_err());
    assert_eq!(fs::read(&path).unwrap(), b"original");
    assert_eq!(fs::read_dir(&root).unwrap().count(), 1);
}
