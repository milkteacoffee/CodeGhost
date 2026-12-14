use super::*;
use serde_json::json;

#[test]
fn exporting_requires_an_absolute_new_exe_and_rejects_parent_paths_and_ads() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("points");
    let original = source(temp.path(), "original.exe", b"MZfixture-original");
    let point = create(&root, &original, "0.0.4.7").unwrap();
    for destination in [
        PathBuf::from("relative.exe"),
        temp.path().join("file.txt"),
        temp.path().join("../outside.exe"),
        temp.path().join("original.exe:stream.exe"),
        original.clone(),
    ] {
        assert!(export_package(&root, &point.sha256, &destination).is_err());
    }
    for name in [
        "bad\nname.exe",
        "CON.exe",
        "nul.exe",
        "COM1.exe",
        "lpt9.exe",
        "folder./new.exe",
        "folder /new.exe",
    ] {
        assert!(export_package(&root, &point.sha256, &temp.path().join(name)).is_err());
    }
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStringExt;
        let name = std::ffi::OsString::from_wide(&[0xd800, 46, 101, 120, 101]);
        assert!(export_package(&root, &point.sha256, &temp.path().join(name)).is_err());
    }
    let exported = temp.path().join("exported.EXE");
    export_package(&root, &point.sha256, &exported).unwrap();
    assert_eq!(fs::read(exported).unwrap(), b"MZfixture-original");
    assert_eq!(fs::read(original).unwrap(), b"MZfixture-original");
}

#[test]
fn preparing_rollback_keeps_the_selected_old_point_for_helper_failure_retry() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("points");
    let oldest = source(temp.path(), "old.exe", b"MZfixture-old");
    let selected = create(&root, &oldest, "0.0.4.5").unwrap();
    let prior = source(temp.path(), "prior.exe", b"MZfixture-prior");
    create(&root, &prior, "0.0.4.6").unwrap();
    let current = source(temp.path(), "current.exe", b"MZfixture-current");
    create_for_rollback(&root, &current, "0.0.4.7").unwrap();
    create_for_rollback(&root, &current, "0.0.4.7").unwrap();
    assert_eq!(list(&root).unwrap().points.len(), 3);
    read(&root, &selected.sha256).unwrap();
    stage(&root, &selected.sha256, &temp.path().join("retry.exe")).unwrap();
    create(&root, &current, "0.0.4.7").unwrap();
    assert_eq!(list(&root).unwrap().points.len(), 2);
}

fn source(root: &Path, name: &str, bytes: &[u8]) -> PathBuf {
    let file = root.join(name);
    fs::write(&file, bytes).unwrap();
    file
}

#[test]
fn snapshots_are_verified_deduplicated_and_keep_two_recent_packages() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("恢复点 空格");
    assert!(list(&root).unwrap().points.is_empty());
    let a = source(temp.path(), "a.exe", b"MZfixture-a");
    let first = create(&root, &a, "0.0.4.5").unwrap();
    assert_eq!(create(&root, &a, "0.0.4.5").unwrap().sha256, first.sha256);
    assert!(create(&root, &a, "0.0.4.6").is_err());
    fs::write(root.join("unknown-user-file"), b"preserve").unwrap();
    std::thread::sleep(std::time::Duration::from_millis(2));
    let b = source(temp.path(), "b.exe", b"MZfixture-b");
    create(&root, &b, "0.0.4.6").unwrap();
    std::thread::sleep(std::time::Duration::from_millis(2));
    let c = source(temp.path(), "c.exe", b"MZfixture-c");
    let latest = create(&root, &c, "0.0.4.7").unwrap();
    let catalog = list(&root).unwrap();
    assert_eq!(catalog.points.len(), 2);
    assert_eq!(catalog.unavailable, 0);
    assert!(catalog
        .points
        .iter()
        .any(|point| point.sha256 == latest.sha256));
    assert_eq!(
        fs::read(root.join("unknown-user-file")).unwrap(),
        b"preserve"
    );
    assert!(!root.join(first.sha256).exists());
}

#[test]
fn unknown_paths_invalid_versions_and_extra_files_are_never_used() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("points");
    let original = source(temp.path(), "a.exe", b"MZfixture-original");
    assert!(create(Path::new("relative"), &original, "0.0.4.6").is_err());
    assert!(create(&root, &original, "invalid").is_err());
    assert!(list(Path::new("relative")).is_err());
    assert!(read(&root, "../outside").is_err());
    let point = create(&root, &original, "0.0.4.6").unwrap();
    fs::write(
        root.join(&point.sha256).join("private.txt"),
        b"do not delete",
    )
    .unwrap();
    assert!(read(&root, &point.sha256).is_err());
    assert_eq!(list(&root).unwrap().unavailable, 1);
    assert!(create(&root, &original, "0.0.4.6").is_err());
    prune(&root, &"a".repeat(64));
    assert!(root.join(&point.sha256).join("private.txt").exists());
    assert!(stage(&root, &point.sha256, &temp.path().join("out.exe")).is_err());
}

#[test]
fn altered_manifests_payloads_and_sizes_fail_closed_without_touching_source() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("points");
    let original = source(temp.path(), "a.exe", b"MZfixture-original");
    let point = create(&root, &original, "0.0.4.6").unwrap();
    let manifest = root.join(&point.sha256).join("point.json");
    for patch in [
        json!({"schemaVersion":2}),
        json!({"version":"bad"}),
        json!({"sha256":"b".repeat(64)}),
        json!({"bytes":0}),
        json!({"bytes":3}),
        json!({"createdAt":0}),
        json!({"unknown":"not accepted"}),
    ] {
        let mut changed = serde_json::to_value(&point).unwrap();
        for (key, value) in patch.as_object().unwrap() {
            changed[key] = value.clone();
        }
        fs::write(&manifest, changed.to_string()).unwrap();
        assert!(read(&root, &point.sha256).is_err());
    }
    fs::write(&manifest, b"{broken").unwrap();
    assert!(read(&root, &point.sha256).is_err());
    fs::write(&manifest, vec![b' '; 4097]).unwrap();
    assert!(read(&root, &point.sha256).is_err());
    fs::write(&manifest, serde_json::to_vec(&point).unwrap()).unwrap();
    fs::write(
        root.join(&point.sha256).join("package.exe"),
        b"MZfixture-altered!",
    )
    .unwrap();
    assert!(read(&root, &point.sha256).is_err());
    assert_eq!(fs::read(original).unwrap(), b"MZfixture-original");
}

#[test]
fn staging_refuses_overwrite_and_rollback_uses_the_existing_atomic_replacement() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("recovery-versions");
    let older = source(temp.path(), "old.exe", b"MZfixture-older");
    let point = create(&root, &older, "0.0.4.6").unwrap();
    let directory = temp.path().join("updates/update-rollback-fixture");
    fs::create_dir_all(&directory).unwrap();
    stage(&root, &point.sha256, &directory.join("package.exe")).unwrap();
    assert!(stage(&root, &point.sha256, &directory.join("package.exe")).is_err());
    let current = source(temp.path(), "current.exe", b"MZfixture-current");
    let current_point = create(&root, &current, "0.0.4.7").unwrap();
    copy_verified(
        &current,
        &directory.join("helper.exe"),
        &current_point.sha256,
    )
    .unwrap();
    let ticket = super::super::Ticket {
        release: super::super::Release {
            manifest_signature: None,
            version: point.version,
            sha256: point.sha256,
        },
        target: current.clone(),
        previous_sha256: current_point.sha256.clone(),
        launcher_pid: std::process::id(),
        launcher_created: 1,
    };
    super::super::verify_source(&directory, &ticket.release).unwrap();
    let mut changed = ticket.release.clone();
    changed.version = "9.9.9".into();
    assert!(super::super::verify_source(&directory, &changed).is_err());
    changed.sha256 = "f".repeat(64);
    assert!(super::super::verify_source(&directory, &changed).is_err());
    assert!(super::super::verify_source(&temp.path().join("update-rollback-fixture"), &ticket.release).is_err());
    super::super::apply_files(&ticket, &directory, |path| {
        assert_eq!(fs::read(path).unwrap(), b"MZfixture-older");
        Ok(())
    })
    .unwrap();
    assert_eq!(fs::read(current).unwrap(), b"MZfixture-older");
    assert_eq!(
        read(&root, &current_point.sha256).unwrap().version,
        "0.0.4.7"
    );
}

#[test]
fn excessive_or_invalid_catalogs_do_not_trigger_broad_cleanup() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("points");
    fs::create_dir(&root).unwrap();
    for index in 0..33 {
        fs::write(root.join(format!("unknown-{index}")), b"keep").unwrap();
    }
    assert!(list(&root).is_err());
    prune(&root, &"a".repeat(64));
    assert_eq!(fs::read_dir(&root).unwrap().count(), 33);
    let file = source(temp.path(), "not-directory", b"keep");
    assert!(list(&file).is_err());
}

#[test]
fn relative_roots_two_unknown_files_and_equal_timestamp_sort_are_handled() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("points");
    assert!(read(Path::new("relative"), &"a".repeat(64)).is_err());
    let a = source(temp.path(), "a.exe", b"MZfixture-a");
    let first = create(&root, &a, "0.0.4.6").unwrap();
    let b = source(temp.path(), "b.exe", b"MZfixture-b");
    let second = create(&root, &b, "0.0.4.7").unwrap();
    for point in [&first, &second] {
        let mut changed = point.clone();
        changed.created_at = 123;
        fs::write(
            root.join(&point.sha256).join("point.json"),
            serde_json::to_vec(&changed).unwrap(),
        )
        .unwrap();
    }
    let sorted = list(&root).unwrap();
    assert!(sorted.points[0].sha256 < sorted.points[1].sha256);
    fs::remove_file(root.join(&first.sha256).join("point.json")).unwrap();
    fs::write(root.join(&first.sha256).join("unknown.json"), b"preserve").unwrap();
    assert!(read(&root, &first.sha256).is_err());
}
