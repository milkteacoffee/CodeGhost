use super::*;
use crate::{guard, model, test_support};
use std::io::Cursor;

fn quiet(_phase: &str, _done: u64, _total: u64) -> Result<()> {
    Ok(())
}

#[test]
fn first_prepare_second_verified_reuse_and_live_write_protection() {
    let root = tempfile::tempdir().unwrap();
    let (bytes, manifest) = test_support::fixture();
    let payload = test_support::payload(&bytes, &manifest);
    let parent = root.path().join("中文 空格");
    fs::create_dir(&parent).unwrap();
    let first = prepare(
        &payload,
        guard::directory(&parent, &["portable"]).unwrap(),
        &mut quiet,
    )
    .unwrap();
    assert!(!first.reused && !first.recovered);
    assert_eq!(
        fs::read(first.directory.join("CodeGhost.exe")).unwrap(),
        b"MZfixture-only"
    );
    #[cfg(windows)]
    {
        assert!(fs::write(first.directory.join("CodeGhost.exe"), b"mutate").is_err());
        assert!(fs::rename(&first.directory, root.path().join("moved")).is_err());
    }
    let next = prepare(
        &payload,
        guard::directory(&parent, &["portable"]).unwrap(),
        &mut quiet,
    )
    .unwrap();
    assert!(next.reused && !next.recovered);
    assert_eq!(first.directory, next.directory);
    assert_eq!(first.archive_sha256, manifest.archive_sha256);
    assert_eq!(next.archive_sha256, manifest.archive_sha256);
}

#[test]
fn warm_start_verifies_and_reuses_without_extracting_or_opening_each_file_twice() {
    let root = tempfile::tempdir().unwrap();
    let (bytes, manifest) = test_support::fixture();
    let payload = test_support::payload(&bytes, &manifest);
    let initial = prepare(
        &payload,
        guard::directory(root.path(), &[]).unwrap(),
        &mut quiet,
    )
    .unwrap();
    let destination = initial.directory.clone();
    let modified = fs::metadata(destination.join("CodeGhost.exe"))
        .unwrap()
        .modified()
        .unwrap();
    drop(initial);
    let handles = archive::verify(&destination, &manifest, &mut quiet).unwrap();
    assert_eq!(handles.len(), 9);
    drop(handles);
    let mut phases = Vec::new();
    let reused = prepare(
        &payload,
        guard::directory(root.path(), &[]).unwrap(),
        &mut |phase, _, _| {
            phases.push(phase.to_owned());
            Ok(())
        },
    )
    .unwrap();
    assert!(reused.reused && !reused.recovered);
    assert!(phases.iter().any(|phase| phase == "正在检查运行目录"));
    assert!(phases.iter().any(|phase| phase == "正在验证运行文件"));
    assert!(!phases
        .iter()
        .any(|phase| phase.contains("准备运行文件") || phase.contains("恢复")));
    assert_eq!(
        fs::metadata(destination.join("CodeGhost.exe"))
            .unwrap()
            .modified()
            .unwrap(),
        modified
    );
}

#[test]
fn warm_verification_rejects_same_length_tampering_and_unknown_manifest_paths() {
    for mutation in ["same-length", "unknown-path"] {
        let root = tempfile::tempdir().unwrap();
        let (bytes, mut manifest) = test_support::fixture();
        let payload = test_support::payload(&bytes, &manifest);
        let initial = prepare(
            &payload,
            guard::directory(root.path(), &[]).unwrap(),
            &mut quiet,
        )
        .unwrap();
        let destination = initial.directory.clone();
        drop(initial);
        if mutation == "same-length" {
            let target = destination.join("CodeGhost.exe");
            let length = fs::metadata(&target).unwrap().len() as usize;
            fs::write(target, vec![b'x'; length]).unwrap();
        } else {
            manifest.files[1].path = "not-in-cache.json".into();
        }
        assert!(archive::verify(&destination, &manifest, &mut quiet).is_err());
    }
}

#[test]
fn cancellation_during_warm_hashing_does_not_quarantine_or_reextract() {
    let root = tempfile::tempdir().unwrap();
    let (bytes, manifest) = test_support::fixture();
    let payload = test_support::payload(&bytes, &manifest);
    drop(
        prepare(
            &payload,
            guard::directory(root.path(), &[]).unwrap(),
            &mut quiet,
        )
        .unwrap(),
    );
    let result = prepare(
        &payload,
        guard::directory(root.path(), &[]).unwrap(),
        &mut |phase, _, _| {
            if phase == "正在验证运行文件" {
                Err("已取消散列检查".into())
            } else {
                Ok(())
            }
        },
    );
    assert_eq!(result.err().unwrap(), "已取消散列检查");
    assert!(!fs::read_dir(root.path()).unwrap().any(|entry| entry
        .unwrap()
        .file_name()
        .to_string_lossy()
        .contains("quarantine")));
}

#[test]
fn missing_tampered_or_unexpected_files_are_repaired_from_embedded_archive() {
    for mutation in ["tamper", "missing", "extra", "directory"] {
        let root = tempfile::tempdir().unwrap();
        let (bytes, manifest) = test_support::fixture();
        let payload = test_support::payload(&bytes, &manifest);
        let initial = prepare(
            &payload,
            guard::directory(root.path(), &[]).unwrap(),
            &mut quiet,
        )
        .unwrap();
        let target = initial.directory.clone();
        drop(initial);
        match mutation {
            "tamper" => fs::write(target.join("CodeGhost.exe"), b"corrupted").unwrap(),
            "missing" => fs::remove_file(target.join("portable-runtime.json")).unwrap(),
            "directory" => fs::create_dir(target.join("foreign-directory")).unwrap(),
            _ => fs::write(target.join("foreign.dll"), b"not trusted").unwrap(),
        }
        let repaired = prepare(
            &payload,
            guard::directory(root.path(), &[]).unwrap(),
            &mut quiet,
        )
        .unwrap();
        assert!(repaired.recovered && !repaired.reused);
        assert_eq!(
            fs::read(repaired.directory.join("CodeGhost.exe")).unwrap(),
            b"MZfixture-only"
        );
        assert!(!repaired.directory.join("foreign.dll").exists());
        assert!(fs::read_dir(root.path()).unwrap().any(|entry| entry
            .unwrap()
            .file_name()
            .to_string_lossy()
            .contains("quarantine")));
    }
}

#[test]
fn cancelling_cached_validation_does_not_trigger_recovery_or_run_a_child() {
    let root = tempfile::tempdir().unwrap();
    let (bytes, manifest) = test_support::fixture();
    let payload = test_support::payload(&bytes, &manifest);
    drop(
        prepare(
            &payload,
            guard::directory(root.path(), &[]).unwrap(),
            &mut quiet,
        )
        .unwrap(),
    );
    let mut calls = 0;
    let result = prepare(
        &payload,
        guard::directory(root.path(), &[]).unwrap(),
        &mut |_, _, _| {
            calls += 1;
            if calls == 1 {
                Err("已取消".into())
            } else {
                Ok(())
            }
        },
    );
    assert_eq!(result.err().unwrap(), "已取消");
    assert_eq!(calls, 1);
    assert!(!fs::read_dir(root.path()).unwrap().any(|entry| entry
        .unwrap()
        .file_name()
        .to_string_lossy()
        .contains("quarantine")));
}

#[test]
fn cancellation_and_interrupted_prepare_never_activate_partial_files() {
    let root = tempfile::tempdir().unwrap();
    let (bytes, manifest) = test_support::fixture();
    let payload = test_support::payload(&bytes, &manifest);
    let failure = prepare(
        &payload,
        guard::directory(root.path(), &[]).unwrap(),
        &mut |_phase, done, _total| {
            if done > 0 {
                Err("已取消".into())
            } else {
                Ok(())
            }
        },
    );
    assert!(failure.is_err());
    assert!(!root.path().join(&manifest.archive_sha256).exists());
    let completed = prepare(
        &payload,
        guard::directory(root.path(), &[]).unwrap(),
        &mut quiet,
    )
    .unwrap();
    assert!(!completed.reused && !completed.recovered);
}

#[test]
fn bad_zip_names_counts_or_content_never_activate() {
    for mode in ["path", "size", "hash", "count", "structure"] {
        let root = tempfile::tempdir().unwrap();
        let (mut bytes, mut manifest) = test_support::fixture();
        match mode {
            "path" => manifest.files[3].path = "resources/app/other.txt".into(),
            "size" => manifest.files[3].bytes += 1,
            "hash" => manifest.files[3].sha256 = "f".repeat(64),
            "count" => {
                manifest.files.pop();
            }
            _ => {
                bytes = b"invalid zip".to_vec();
                manifest.archive_bytes = bytes.len() as u64;
                manifest.archive_sha256 = model::hash(&bytes);
            }
        }
        let payload = test_support::payload(&bytes, &manifest);
        assert!(
            prepare(
                &payload,
                guard::directory(root.path(), &[]).unwrap(),
                &mut quiet
            )
            .is_err(),
            "mode {mode}"
        );
        assert!(!root.path().join(&manifest.archive_sha256).exists());
    }
}

#[test]
fn archive_symlinks_are_rejected_without_following_targets() {
    let root = tempfile::tempdir().unwrap();
    let (_, mut manifest) = test_support::fixture();
    let mut writer = zip::ZipWriter::new(Cursor::new(Vec::new()));
    for asset in &manifest.files {
        writer
            .add_symlink(
                format!("CodeGhost/{}", asset.path),
                "../escape",
                zip::write::SimpleFileOptions::default(),
            )
            .unwrap();
    }
    let bytes = writer.finish().unwrap().into_inner();
    manifest.archive_bytes = bytes.len() as u64;
    manifest.archive_sha256 = model::hash(&bytes);
    let payload = test_support::payload(&bytes, &manifest);
    assert!(prepare(
        &payload,
        guard::directory(root.path(), &[]).unwrap(),
        &mut quiet
    )
    .is_err());
    assert!(!root.path().join(&manifest.archive_sha256).exists());
}

#[test]
fn contention_has_timeout_and_can_be_cancelled() {
    let root = tempfile::tempdir().unwrap();
    let owner = guard::transaction_lock(root.path()).unwrap();
    owner.try_lock_exclusive().unwrap();
    let waiter = guard::transaction_lock(root.path()).unwrap();
    assert!(wait_lock(&waiter, Duration::from_millis(1), &mut quiet)
        .unwrap_err()
        .contains("超时"));
    assert_eq!(
        wait_lock(&waiter, Duration::from_secs(1), &mut |_, _, _| Err(
            "已取消".into()
        ))
        .unwrap_err(),
        "已取消"
    );
    drop(owner);
    assert!(wait_lock(&waiter, Duration::from_millis(1), &mut quiet).is_ok());
}

#[test]
fn concurrent_preparations_share_one_fully_verified_cache() {
    let root = tempfile::tempdir().unwrap();
    let (bytes, manifest) = test_support::fixture();
    let gate = std::sync::Barrier::new(2);
    let results = std::thread::scope(|scope| {
        let worker = || {
            gate.wait();
            let payload = test_support::payload(&bytes, &manifest);
            let prepared = prepare(
                &payload,
                guard::directory(root.path(), &[]).unwrap(),
                &mut quiet,
            )
            .unwrap();
            prepared.reused
        };
        let first = scope.spawn(worker);
        let second = scope.spawn(worker);
        [first.join().unwrap(), second.join().unwrap()]
    });
    assert_eq!(results.iter().filter(|reused| **reused).count(), 1);
}

#[test]
fn guard_rejects_invalid_root_names_and_type_mismatch() {
    let root = tempfile::tempdir().unwrap();
    assert!(guard::ancestors(std::path::Path::new("relative")).is_err());
    assert!(guard::directory(root.path(), &[".."]).is_err());
    assert!(guard::directory(root.path(), &["a/b"]).is_err());
    fs::write(root.path().join("file"), b"file").unwrap();
    assert!(guard::directory(root.path(), &["file"]).is_err());
    assert!(guard::open(root.path(), false).is_err());
    assert!(guard::open(&root.path().join("missing"), false).is_err());
    fs::create_dir(root.path().join(".prepare.lock")).unwrap();
    assert!(guard::transaction_lock(root.path()).is_err());
}
