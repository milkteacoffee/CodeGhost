#[cfg(test)]
mod extra_boundaries {
    use super::*;
    #[test]
    fn failed_observation_rebuilds_identity_and_unknown_paths_stay_conservative() {
        let root = Path::new("workspace");
        assert!(relevant(root, Path::new("another/source.ts")));
        assert!(relevant(root, &root.join("../source.ts")));
        let directory = tempfile::tempdir().unwrap(); let root = directory.path().canonicalize().unwrap();
        let before = stamp(&root).unwrap();
        WATCHES.get().unwrap().lock().unwrap().get(&root).unwrap().failed.store(true, Ordering::SeqCst);
        assert!(stamp(&root).is_err()); assert_ne!(stamp(&root).unwrap(), before);
    }
}
