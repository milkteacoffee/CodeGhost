use super::*;
use serde_json::{json, Value};

#[test]
fn existing_ignore_file_cannot_be_a_directory_or_hardlink() {
    for hardlink in [false, true] {
        let temporary = tempfile::tempdir().unwrap();
        let root = temporary.path().canonicalize().unwrap();
        fs::create_dir_all(root.join(".codeghost/refactor")).unwrap();
        fs::write(root.join("protected.txt"), b"protected").unwrap();
        let ignore = root.join(".codeghost/refactor/.gitignore");
        if hardlink { fs::hard_link(root.join("protected.txt"), &ignore).unwrap(); }
        else { fs::create_dir(&ignore).unwrap(); }
        assert!(directory(&root, "batches").is_err());
        assert_eq!(fs::read(root.join("protected.txt")).unwrap(), b"protected");
    }
}

#[test]
fn identifiers_kinds_and_record_shapes_fail_closed() {
    let temporary = tempfile::tempdir().unwrap();
    let root = temporary.path().canonicalize().unwrap();
    for id in ["", "../escape", "a.json", "空", "with space"] { assert!(validate_id(id).is_err()); }
    assert!(validate_id(&"a".repeat(97)).is_err());
    assert!(validate_id(&"a".repeat(96)).is_ok());
    assert_ne!(new_id("test"), new_id("test"));
    assert!(directory(&root, "unknown").is_err());
    assert!(load::<Value>(&root, "batches", "missing").is_err());
    let records = directory(&root, "batches").unwrap();
    fs::write(records.join("damaged.json"), b"invalid json").unwrap();
    assert!(load::<Value>(&root, "batches", "damaged").unwrap_err().contains("损坏"));
    fs::write(records.join("ignored.tmp"), b"temporary").unwrap();
    assert_eq!(list_ids(&root, "batches").unwrap(), vec!["damaged"]);
    fs::write(records.join("bad id.json"), b"0").unwrap();
    assert!(list_ids(&root, "batches").is_err());
}

#[test]
fn successful_record_replacement_is_atomic_and_leaves_no_temp_file() {
    let temporary = tempfile::tempdir().unwrap();
    let root = temporary.path().canonicalize().unwrap();
    save(&root, "previews", "record", &json!({"text":"before"})).unwrap();
    save(&root, "previews", "record", &json!({"text":"after"})).unwrap();
    assert_eq!(load::<Value>(&root, "previews", "record").unwrap(), json!({"text":"after"}));
    assert_eq!(fs::read_dir(directory(&root, "previews").unwrap()).unwrap().count(), 1);
    assert_eq!(fs::read(root.join(".codeghost/refactor/.gitignore")).unwrap(), b"*\n");
}

#[test]
fn corrupt_metadata_shapes_and_hardlinked_records_are_rejected() {
    let temporary = tempfile::tempdir().unwrap();
    let root = temporary.path().canonicalize().unwrap();
    let records = directory(&root, "isolations").unwrap();
    fs::write(root.join("protected.txt"), b"0").unwrap();
    fs::hard_link(root.join("protected.txt"), records.join("linked.json")).unwrap();
    assert!(record_path(&root, "isolations", "linked").is_err());
    assert!(list_ids(&root, "isolations").is_err());
    assert!(save(&root, "isolations", "linked", &1).is_err());
    assert_eq!(fs::read(root.join("protected.txt")).unwrap(), b"0");
    fs::create_dir(records.join("folder.json")).unwrap();
    assert!(load::<Value>(&root, "isolations", "folder").is_err());
}

#[test]
fn serialization_failure_does_not_replace_a_valid_record() {
    struct Invalid;
    impl Serialize for Invalid {
        fn serialize<Serializer: serde::Serializer>(&self, _serializer: Serializer) -> Result<Serializer::Ok, Serializer::Error> {
            Err(serde::ser::Error::custom("合成序列化失败"))
        }
    }
    let temporary = tempfile::tempdir().unwrap();
    let root = temporary.path().canonicalize().unwrap();
    save(&root, "batches", "record", &123).unwrap();
    assert!(save(&root, "batches", "record", &Invalid).is_err());
    assert_eq!(load::<u32>(&root, "batches", "record").unwrap(), 123);
}

#[test]
fn oversized_record_read_is_rejected_without_partial_json() {
    let temporary = tempfile::tempdir().unwrap();
    let root = temporary.path().canonicalize().unwrap();
    let path = record_path(&root, "batches", "oversized").unwrap();
    File::create(path).unwrap().set_len(MAX_MANIFEST_BYTES + 1).unwrap();
    assert!(load::<Value>(&root, "batches", "oversized").unwrap_err().contains("过大"));
}

#[cfg(windows)]
#[test]
fn record_delete_lock_rejects_atomic_replacement_and_removes_temporary_file() {
    use std::os::windows::fs::OpenOptionsExt;
    use windows_sys::Win32::Storage::FileSystem::{FILE_SHARE_READ, FILE_SHARE_WRITE};

    let temporary = tempfile::tempdir().unwrap();
    let root = temporary.path().canonicalize().unwrap();
    save(&root, "batches", "record", &123).unwrap();
    let path = record_path(&root, "batches", "record").unwrap();
    let held = OpenOptions::new().read(true)
        .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE).open(&path).unwrap();
    assert_eq!(load::<u32>(&root, "batches", "record").unwrap(), 123);
    let outcome = save(&root, "batches", "record", &456);
    drop(held);

    assert!(outcome.is_err());
    assert_eq!(fs::read(&path).unwrap(), b"123");
    assert_eq!(fs::read_dir(path.parent().unwrap()).unwrap().count(), 1);
    save(&root, "batches", "record", &789).unwrap();
    assert_eq!(load::<u32>(&root, "batches", "record").unwrap(), 789);
}

#[test]
fn record_revalidation_rejects_hardlink_created_during_serialization() {
    struct LinkedRecord { original: PathBuf, destination: PathBuf }
    impl Serialize for LinkedRecord {
        fn serialize<Serializer: serde::Serializer>(
            &self, serializer: Serializer,
        ) -> Result<Serializer::Ok, Serializer::Error> {
            fs::hard_link(&self.original, &self.destination).map_err(serde::ser::Error::custom)?;
            serializer.serialize_u32(456)
        }
    }

    let temporary = tempfile::tempdir().unwrap();
    let root = temporary.path().canonicalize().unwrap();
    let original = root.join("protected.txt");
    fs::write(&original, b"protected").unwrap();
    let destination = record_path(&root, "batches", "record").unwrap();
    let value = LinkedRecord { original: original.clone(), destination: destination.clone() };
    let error = save(&root, "batches", "record", &value).unwrap_err();

    assert!(error.contains("硬链接"), "{error}");
    assert_eq!(fs::read(original).unwrap(), b"protected");
    assert_eq!(fs::read(&destination).unwrap(), b"protected");
    assert_eq!(fs::read_dir(destination.parent().unwrap()).unwrap().count(), 1);
}

#[cfg(windows)]
#[test]
fn non_unicode_record_name_is_rejected_without_lossy_aliasing() {
    use std::{ffi::OsString, os::windows::ffi::OsStringExt};
    let temporary = tempfile::tempdir().unwrap();
    let root = temporary.path().canonicalize().unwrap();
    let records = directory(&root, "batches").unwrap();
    let mut wide = vec![0xd800];
    wide.extend(".json".encode_utf16());
    let path = records.join(OsString::from_wide(&wide));
    fs::write(&path, b"{}").unwrap();
    assert!(list_ids(&root, "batches").unwrap_err().contains("记录名无效"));
    assert_eq!(fs::read(path).unwrap(), b"{}");
}

#[test]
fn oversized_serialization_cannot_create_a_record() {
    let temporary = tempfile::tempdir().unwrap();
    let root = temporary.path().canonicalize().unwrap();
    let oversized = "x".repeat(MAX_MANIFEST_BYTES as usize);
    assert!(save(&root, "previews", "oversized", &oversized).unwrap_err().contains("96MiB"));
    assert!(list_ids(&root, "previews").unwrap().is_empty());
    assert_eq!(fs::read_dir(directory(&root, "previews").unwrap()).unwrap().count(), 0);
}

#[cfg(windows)]
#[test]
fn locked_record_cannot_be_replaced_and_operation_lock_recovers_after_release() {
    use std::os::windows::fs::OpenOptionsExt;
    let temporary = tempfile::tempdir().unwrap();
    let root = temporary.path().canonicalize().unwrap();
    save(&root, "batches", "record", &123).unwrap();
    let path = record_path(&root, "batches", "record").unwrap();
    let held = OpenOptions::new().read(true).share_mode(0).open(path).unwrap();
    assert!(save(&root, "batches", "record", &456).is_err());
    drop(held);
    assert_eq!(load::<u32>(&root, "batches", "record").unwrap(), 123);
    let held = lock(&root).unwrap();
    assert!(lock(&root).is_err());
    drop(held);
    assert!(lock(&root).is_ok());
}
