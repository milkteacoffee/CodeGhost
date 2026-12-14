use super::*;

#[test]
fn storage_operations_run_off_the_async_executor() {
    tauri::async_runtime::block_on(async {
        let caller = std::thread::current().id();
        let lock = PersistentKvLock::new();
        let worker = run_storage(lock.0, || Ok(std::thread::current().id())).await.unwrap();
        assert_ne!(worker, caller);
    });
}

#[cfg(windows)]
mod windows {
    use super::*;
    use std::os::windows::fs::OpenOptionsExt;
    use std::time::{Duration, Instant};
    use windows_sys::Win32::Storage::FileSystem::{FILE_SHARE_READ, FILE_SHARE_WRITE};

    fn hold_replacement(path: &Path) -> fs::File {
        fs::OpenOptions::new().read(true).share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE).open(path).unwrap()
    }

    fn assert_only_files(directory: &Path, expected: &[&str]) {
        let mut names: Vec<_> = fs::read_dir(directory).unwrap().map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned()).collect();
        names.sort();
        let mut expected: Vec<_> = expected.iter().map(|name| name.to_string()).collect();
        expected.sort();
        assert_eq!(names, expected);
    }

    #[test]
    fn transient_windows_replacement_lock_recovers_with_atomic_write() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("fixture.json");
        write_atomic(&path, "original").unwrap();
        let held = hold_replacement(&path);
        let worker = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(150));
            drop(held);
        });
        write_atomic(&path, "replacement").unwrap();
        worker.join().unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "replacement");
        assert_only_files(directory.path(), &["fixture.json"]);
    }

    #[test]
    fn unchanged_locked_content_succeeds_without_replacing_or_touching_the_file() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("fixture.json");
        write_atomic(&path, "original").unwrap();
        let modified = fs::metadata(&path).unwrap().modified().unwrap();
        let held = hold_replacement(&path);
        write_atomic(&path, "original").unwrap();
        assert_eq!(fs::metadata(&path).unwrap().modified().unwrap(), modified);
        assert_eq!(fs::read_to_string(&path).unwrap(), "original");
        assert_only_files(directory.path(), &["fixture.json"]);
        drop(held);
    }

    #[test]
    fn same_length_changed_content_still_requires_atomic_replacement() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("fixture.json");
        write_atomic(&path, "original").unwrap();
        let held = hold_replacement(&path);
        assert!(write_atomic(&path, "modified").is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), "original");
        drop(held);
        write_atomic(&path, "modified").unwrap();
        assert_eq!(fs::read_to_string(path).unwrap(), "modified");
    }

    #[test]
    fn unchanged_locked_migration_marker_does_not_block_a_new_configuration() {
        let directory = tempfile::tempdir().unwrap();
        let store = PersistentKvStore::from_app_data(directory.path()).unwrap();
        let key = "codeghost.prefs.v1";
        assert!(store.compare_exchange(key, None, Some("first")).unwrap().swapped);
        let marker = store.path("codeghost.kv-migrated.prefs.v1").unwrap();
        let held = hold_replacement(&marker);
        assert!(store.compare_exchange(key, Some("first"), Some("next")).unwrap().swapped);
        assert_eq!(store.get(key).unwrap().as_deref(), Some("next"));
        drop(held);
    }

    #[test]
    fn persistent_windows_lock_is_bounded_and_retains_original_without_temp_leaks() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("fixture.json");
        write_atomic(&path, "original").unwrap();
        let held = hold_replacement(&path);
        let started = Instant::now();
        let error = write_atomic(&path, "replacement").unwrap_err();
        assert!(error.contains("STORAGE_FILE_BUSY") || error.contains("STORAGE_REPLACE_DENIED"), "{error}");
        assert!(started.elapsed() >= Duration::from_millis(600));
        assert!(started.elapsed() < Duration::from_secs(5));
        assert_eq!(fs::read_to_string(&path).unwrap(), "original");
        assert_only_files(directory.path(), &["fixture.json"]);
        drop(held);
        write_atomic(&path, "replacement").unwrap();
        assert_eq!(fs::read_to_string(path).unwrap(), "replacement");
    }

    #[test]
    fn access_denied_replacement_does_not_remove_existing_target() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("fixture.json");
        fs::create_dir(&path).unwrap();
        fs::write(path.join("preserved.txt"), "original").unwrap();
        let error = write_atomic(&path, "replacement").unwrap_err();
        assert!(error.contains("STORAGE_REPLACE_DENIED"), "{error}");
        assert_eq!(fs::read_to_string(path.join("preserved.txt")).unwrap(), "original");
        assert_only_files(directory.path(), &["fixture.json"]);
    }

    #[test]
    fn failed_compare_exchange_can_retry_without_losing_original_or_guards() {
        let directory = tempfile::tempdir().unwrap();
        let store = PersistentKvStore::from_app_data(directory.path()).unwrap();
        let key = "codeghost.usage-budget.v1";
        let path = store.path(key).unwrap();
        store.set(key, "original").unwrap();
        let held = hold_replacement(&path);
        assert!(store.compare_exchange(key, Some("original"), Some("replacement")).is_err());
        assert_eq!(store.get(key).unwrap().as_deref(), Some("original"));
        drop(held);
        let guards = [guarded::SnapshotGuard { key: "codeghost.prefs.v1".into(), expected: None }];
        assert!(store.compare_exchange_guarded(key, Some("original"), Some("replacement"), &guards).unwrap().swapped);
        assert!(!store.compare_exchange(key, Some("original"), Some("duplicate")).unwrap().swapped);
        assert_eq!(store.get(key).unwrap().as_deref(), Some("replacement"));
    }
}
