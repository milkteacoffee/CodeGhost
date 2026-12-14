use super::*;

#[test]
fn healthy_cache_preserves_entries_and_poisoned_cache_discards_them() {
    let cache = Mutex::new(VecDeque::from(["old observation"]));
    assert_eq!(lock(&cache).front(), Some(&"old observation"));
    let poisoned = std::panic::catch_unwind(|| {
        let _entries = cache.lock().unwrap();
        panic!("isolated cache mutation interrupted");
    });
    assert!(poisoned.is_err());
    assert!(cache.is_poisoned());
    {
        let mut recovered = lock(&cache);
        assert!(recovered.is_empty());
        recovered.push_back("fresh observation");
    }
    assert!(!cache.is_poisoned());
    assert_eq!(cache.lock().unwrap().front(), Some(&"fresh observation"));
}

#[test]
fn failures_keep_the_underlying_reason_without_panicking() {
    let missing = tempfile::tempdir().unwrap();
    let error = std::fs::read_dir(missing.path().join("missing")).unwrap_err();
    let message = error.to_string();
    assert_eq!(io_error(error), message);
    let error = serde_json::from_str::<serde_json::Value>("{").unwrap_err();
    let message = error.to_string();
    assert_eq!(json_error(error), message);
    let error = std::time::UNIX_EPOCH.duration_since(std::time::SystemTime::now()).unwrap_err();
    let message = error.to_string();
    assert_eq!(time_error(error), message);
}
