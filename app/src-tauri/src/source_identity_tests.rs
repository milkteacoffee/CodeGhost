use super::{fingerprint, read_source, valid_fingerprint};
use std::{
    fs,
    time::{Duration, UNIX_EPOCH},
};

#[test]
fn fingerprints_are_content_based_and_validate_format() {
    assert_eq!(fingerprint(""), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    assert_ne!(fingerprint("alpha"), fingerprint("bravo"));
    assert!(valid_fingerprint(&fingerprint("中文")));
    assert!(!valid_fingerprint(""));
    assert!(!valid_fingerprint(&"z".repeat(64)));
}

#[test]
fn source_read_checks_observed_time_size_and_content_size() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    let path = root.join("auth.ts");
    fs::write(&path, "alpha").unwrap();
    let metadata = fs::metadata(&path).unwrap();
    let modified = metadata.modified().unwrap();
    let loaded = read_source(&root, "auth.ts", &metadata).unwrap();
    assert_eq!(loaded.content, "alpha");
    assert_eq!(loaded.content_sha256, fingerprint("alpha"));
    fs::OpenOptions::new()
        .write(true)
        .open(&path)
        .unwrap()
        .set_times(fs::FileTimes::new().set_modified(UNIX_EPOCH + Duration::from_secs(1_000_000)))
        .unwrap();
    assert!(read_source(&root, "auth.ts", &metadata).is_err());
    fs::write(&path, "longer source").unwrap();
    fs::OpenOptions::new()
        .write(true)
        .open(&path)
        .unwrap()
        .set_times(fs::FileTimes::new().set_modified(modified))
        .unwrap();
    assert!(read_source(&root, "auth.ts", &metadata).is_err());
}

#[test]
fn source_read_keeps_workspace_utf8_and_size_boundaries() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    let outside = tempfile::tempdir().unwrap();
    let outside_path = outside.path().join("outside.ts");
    fs::write(&outside_path, "private").unwrap();
    assert!(read_source(&root, outside_path.to_str().unwrap(), &fs::metadata(&outside_path).unwrap()).is_err());
    let path = root.join("auth.ts");
    fs::write(&path, [255]).unwrap();
    assert!(read_source(&root, "auth.ts", &fs::metadata(&path).unwrap()).is_err());
    fs::write(&path, vec![b'a'; crate::source_files::MAX_SOURCE_BYTES as usize + 1]).unwrap();
    assert!(read_source(&root, "auth.ts", &fs::metadata(&path).unwrap()).is_err());
    let metadata = fs::metadata(&path).unwrap();
    fs::remove_file(&path).unwrap();
    assert!(read_source(&root, "auth.ts", &metadata).is_err());
}
