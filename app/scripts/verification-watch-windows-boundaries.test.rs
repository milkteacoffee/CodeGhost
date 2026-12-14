#[cfg(test)]
mod extra_boundaries {
    use super::*;
    #[test]
    fn failed_io_stopped_observer_and_repeated_close_are_bounded() {
        for stopped in [false, true] {
            let failed = Arc::new(AtomicBool::new(false));
            let (ready, started) = std::sync::mpsc::sync_channel(1);
            observe(PathBuf::from("unused"), Arc::new(Handle(INVALID_HANDLE_VALUE)),
                Arc::new(AtomicBool::new(stopped)), Arc::new(AtomicU64::new(1)), failed.clone(), ready);
            assert_eq!(failed.load(Ordering::SeqCst), !stopped);
            if !stopped { assert_eq!(started.try_recv().unwrap(), false); }
        }
        let root = tempfile::tempdir().unwrap();
        let mut watcher = ContentWatcher::new(root.path(), Arc::new(AtomicU64::new(1)), Arc::new(AtomicBool::new(false))).unwrap();
        watcher.close(); watcher.close();
    }
}
