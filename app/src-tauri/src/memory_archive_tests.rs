use super::memory_archive::*;
use std::io::{Cursor, Write};
use zip::{write::SimpleFileOptions, CompressionMethod, ZipWriter};

const CONTENT: &str = r#"{"format":"codeghost-memory","version":1,"text":"仅测试记忆"}"#;

#[test]
fn work_profile_json_preserves_existing_files_and_rejects_invalid_input() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("profiles.json");
    let content = r#"{"format":"codeghost-work-profiles","version":1,"profiles":[]}"#;
    write_work_profiles(&path, content).unwrap();
    assert_eq!(std::fs::read_to_string(&path).unwrap(), content);
    assert!(write_work_profiles(&path, content).is_err());
    assert!(write_work_profiles(&directory.path().join("bad.json"), "{}").is_err());
    assert!(write_work_profiles(&directory.path().join("bad.txt"), content).is_err());
    assert!(write_work_profiles(std::path::Path::new("relative.json"), content).is_err());
    assert!(write_work_profiles(&directory.path().join("large.json"), &"x".repeat(2 * 1024 * 1024 + 1)).is_err());
    assert!(write_work_profiles(&directory.path().join("nul.json"), "\0").is_err());
    assert_eq!(std::fs::read_dir(directory.path()).unwrap().count(), 1);
}

fn zipped(entries: &[(&str, &[u8])]) -> Vec<u8> {
    let mut archive = ZipWriter::new(Cursor::new(Vec::new()));
    for (name, bytes) in entries {
        archive.start_file(*name, SimpleFileOptions::default().compression_method(CompressionMethod::Stored)).unwrap();
        archive.write_all(bytes).unwrap();
    }
    archive.finish().unwrap().into_inner()
}

#[test]
fn roundtrip_uses_a_single_utf8_payload_without_extraction() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("fixture.codeghost-memory.zip");
    write_archive(&path, CONTENT).unwrap();
    assert_eq!(read_archive(&path).unwrap(), CONTENT);
    assert_eq!(std::fs::read_dir(directory.path()).unwrap().count(), 1);
}

#[test]
fn existing_destinations_and_invalid_paths_are_not_overwritten() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("fixture.codeghost-memory.zip");
    std::fs::write(&path, b"original").unwrap();
    assert!(write_archive(&path, CONTENT).is_err());
    assert_eq!(std::fs::read(&path).unwrap(), b"original");
    assert!(write_archive(std::path::Path::new("relative.codeghost-memory.zip"), CONTENT).is_err());
    assert!(write_archive(&directory.path().join("wrong.zip"), CONTENT).is_err());
    assert_eq!(std::fs::read_dir(directory.path()).unwrap().count(), 1);
}

#[test]
fn traversal_absolute_alias_and_extra_entries_are_rejected() {
    for name in ["../memory.json", "/memory.json", "C:/memory.json", "..\\memory.json", "memory.json:stream", "MEMORY.JSON", "nested/memory.json", "memory.json/"] {
        assert!(decode_archive(zipped(&[(name, CONTENT.as_bytes())])).is_err(), "{name}");
    }
    assert!(decode_archive(zipped(&[("memory.json", CONTENT.as_bytes()), ("extra.txt", b"extra")])).is_err());
    let mut duplicate = zipped(&[("memory.json", CONTENT.as_bytes()), ("second.json", CONTENT.as_bytes())]);
    for index in 0..duplicate.len().saturating_sub(10) {
        if &duplicate[index..index + 11] == b"second.json" { duplicate[index..index + 11].copy_from_slice(b"memory.json"); }
    }
    assert!(decode_archive(duplicate).is_err());
}

#[test]
fn malformed_encoding_envelope_crc_and_declared_size_are_rejected() {
    for bytes in [b"not zip".as_slice(), b"{}", b"{\"format\":\"codeghost-memory\",\"version\":3}", &[0xff, 0xfe]] {
        assert!(decode_archive(zipped(&[("memory.json", bytes)])).is_err());
    }
    let mut corrupted = zipped(&[("memory.json", CONTENT.as_bytes())]);
    let index = corrupted.windows(CONTENT.len()).position(|window| window == CONTENT.as_bytes()).unwrap();
    corrupted[index + CONTENT.len() - 2] ^= 1;
    assert!(decode_archive(corrupted).is_err());
    let mut oversized = zipped(&[("memory.json", CONTENT.as_bytes())]);
    let central = oversized.windows(4).position(|window| window == b"PK\x01\x02").unwrap();
    oversized[central + 24..central + 28].copy_from_slice(&((MAX_CONTENT_BYTES + 1) as u32).to_le_bytes());
    assert!(decode_archive(oversized).is_err());
}

#[test]
fn multi_project_v2_roundtrip_keeps_a_single_payload_and_v1_stays_readable() {
    let content = r#"{"format":"codeghost-memory","version":2,"scope":{"knowledgeWorkspaces":["ws-12345678","ws-87654321"],"knowledge":"selected-projects-only","sessions":"memory-anchors-only"},"knowledge":[{"workspace":"ws-12345678","title":"第一项目"},{"workspace":"ws-87654321","title":"第二项目"}]}"#;
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("multi.codeghost-memory.zip");
    write_archive(&path, content).unwrap();
    assert_eq!(read_archive(&path).unwrap(), content);
    assert_eq!(decode_archive(zipped(&[("memory.json", CONTENT.as_bytes())])).unwrap(), CONTENT);
    assert_eq!(std::fs::read_dir(directory.path()).unwrap().count(), 1);
}

#[test]
fn symlink_modes_comments_and_zip64_or_many_entry_headers_are_rejected() {
    let mut linked = zipped(&[("memory.json", CONTENT.as_bytes())]);
    let central = linked.windows(4).position(|window| window == b"PK\x01\x02").unwrap();
    linked[central + 5] = 3;
    linked[central + 38..central + 42].copy_from_slice(&(0o120777_u32 << 16).to_le_bytes());
    assert!(decode_archive(linked).is_err());
    for total in [2_u16, u16::MAX] {
        let mut bytes = zipped(&[("memory.json", CONTENT.as_bytes())]);
        let position = bytes.len() - 22;
        bytes[position + 10..position + 12].copy_from_slice(&total.to_le_bytes());
        assert!(decode_archive(bytes).is_err());
    }
    let mut commented = zipped(&[("memory.json", CONTENT.as_bytes())]);
    commented.extend_from_slice(b"comment");
    assert!(decode_archive(commented).is_err());
}

#[test]
fn content_limit_rejects_without_truncating_or_creating_a_destination() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("large.codeghost-memory.zip");
    assert!(write_archive(&path, &"x".repeat(MAX_CONTENT_BYTES + 1)).is_err());
    assert!(!path.exists());
    assert_eq!(std::fs::read_dir(directory.path()).unwrap().count(), 0);
}

#[test]
fn central_comments_extra_fields_zip64_and_local_name_aliases_are_rejected() {
    for field in [30, 32, 34, 42] {
        let mut bytes = zipped(&[("memory.json", CONTENT.as_bytes())]);
        let central = bytes.windows(4).position(|window| window == b"PK\x01\x02").unwrap();
        bytes[central + field] = 1;
        assert!(decode_archive(bytes).is_err(), "central field {field}");
    }
    let mut zip64 = zipped(&[("memory.json", CONTENT.as_bytes())]);
    let central = zip64.windows(4).position(|window| window == b"PK\x01\x02").unwrap();
    zip64[central + 6] = 45;
    assert!(decode_archive(zip64).is_err());
    for field in [28, 30] {
        let mut bytes = zipped(&[("memory.json", CONTENT.as_bytes())]);
        bytes[field] ^= 1;
        assert!(decode_archive(bytes).is_err(), "local field {field}");
    }
}
