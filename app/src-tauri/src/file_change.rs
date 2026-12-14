use std::{fs::File, io::{ErrorKind, Read}, path::Path};

/// Observes content only; this does not authorize writes or exclude concurrent writers.
pub(crate) fn content_changed(path: &Path, content: &[u8]) -> Option<bool> {
    let mut file = match File::open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == ErrorKind::NotFound => return Some(true),
        Err(_) => return None,
    };
    let metadata = file.metadata().ok()?;
    if !metadata.is_file() { return None; }
    if metadata.len() != content.len() as u64 { return Some(true); }
    let mut buffer = [0; 8192];
    let mut offset = 0;
    loop {
        let count = file.read(&mut buffer).ok()?;
        if count == 0 { return Some(offset != content.len()); }
        if content.get(offset..offset.checked_add(count)?) != Some(&buffer[..count]) { return Some(true); }
        offset += count;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn content_change_observer_missing_empty_binary_and_large_files_use_bytes() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("content.bin");
        assert_eq!(content_changed(&path, b""), Some(true));
        assert_eq!(content_changed(&path, b"new"), Some(true));
        assert!(!path.exists());
        std::fs::write(&path, b"").unwrap();
        assert_eq!(content_changed(&path, b""), Some(false));
        assert_eq!(content_changed(&path, b"new"), Some(true));
        std::fs::write(&path, [0, 255, 128]).unwrap();
        assert_eq!(content_changed(&path, &[0, 255, 128]), Some(false));
        assert_eq!(content_changed(&path, &[0, 254, 128]), Some(true));
        assert_eq!(std::fs::read(&path).unwrap(), [0, 255, 128]);
        let large = vec![255; 8 * 1024 * 1024 + 1];
        std::fs::write(&path, &large).unwrap();
        assert_eq!(content_changed(&path, &large), Some(false));
        assert_eq!(std::fs::read(&path).unwrap(), large);
    }

    #[test]
    fn content_change_observer_checks_chunk_boundaries_and_late_same_length_changes() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("chunks.bin");
        for size in [8191, 8192, 8193, 16384, 16385] {
            let original = vec![0xa5; size];
            std::fs::write(&path, &original).unwrap();
            assert_eq!(content_changed(&path, &original), Some(false));
            for index in [0, (8192usize).min(size - 1), size - 1] {
                let mut changed = original.clone();
                changed[index] ^= 1;
                assert_eq!(content_changed(&path, &changed), Some(true), "size={size}, index={index}");
            }
            assert_eq!(content_changed(&path, &original[..size - 1]), Some(true));
            let mut longer = original.clone();
            longer.push(0);
            assert_eq!(content_changed(&path, &longer), Some(true));
            assert_eq!(std::fs::read(&path).unwrap(), original);
        }
    }

    #[test]
    fn content_change_observer_non_file_or_invalid_path_is_unknown() {
        let directory = tempfile::tempdir().unwrap();
        assert_eq!(content_changed(directory.path(), b""), None);
        assert_eq!(content_changed(directory.path(), b"data"), None);
        let invalid = directory.path().join("invalid\0name");
        assert_eq!(content_changed(&invalid, b""), None);
    }

    #[cfg(windows)]
    #[test]
    fn content_change_observer_sharing_denied_is_unknown_even_for_identical_bytes() {
        use std::os::windows::fs::OpenOptionsExt;
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("locked.bin");
        std::fs::write(&path, [0, 255, 128]).unwrap();
        let held = std::fs::OpenOptions::new().read(true).share_mode(0).open(&path).unwrap();
        assert_eq!(content_changed(&path, &[0, 255, 128]), None);
        assert_eq!(content_changed(&path, b"different"), None);
        drop(held);
        assert_eq!(content_changed(&path, &[0, 255, 128]), Some(false));
        assert_eq!(std::fs::read(path).unwrap(), [0, 255, 128]);
    }
}
