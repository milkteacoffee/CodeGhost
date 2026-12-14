use super::*;
use crate::test_support;
use std::time::Instant;

fn quiet(_phase: &str, _done: u64, _total: u64) -> Result<()> {
    Ok(())
}

#[test]
fn warm_inventory_validates_many_files_with_a_shared_read_buffer() {
    let root = tempfile::tempdir().unwrap();
    let (_, mut manifest) = test_support::fixture();
    manifest.files.clear();
    let content = vec![73u8; 1024];
    let checksum = crate::model::hash(&content);
    for index in 0..2500 {
        let relative = format!("runtime/{}/file-{index}.js", index / 100);
        let target = root.path().join(&relative);
        fs::create_dir_all(target.parent().unwrap()).unwrap();
        fs::write(target, &content).unwrap();
        manifest.files.push(crate::model::Asset {
            path: relative,
            bytes: content.len() as u64,
            sha256: checksum.clone(),
        });
    }
    let started = Instant::now();
    let mut verified = 0;
    let handles = archive::verify(root.path(), &manifest, &mut |phase, done, total| {
        if phase == "正在验证运行文件" {
            assert!(done <= total);
            verified = done;
        }
        Ok(())
    })
    .unwrap();
    eprintln!(
        "warm_validation_files=2500 bytes={verified} elapsed_ms={}",
        started.elapsed().as_millis()
    );
    assert_eq!(verified, 2500 * 1024);
    assert_eq!(handles.len(), 2527);
    drop(handles);
    fs::write(
        root.path().join(&manifest.files[1234].path),
        vec![74u8; 1024],
    )
    .unwrap();
    assert!(archive::verify(root.path(), &manifest, &mut quiet)
        .unwrap_err()
        .contains("被修改"));
}

#[test]
fn directory_inventory_reports_real_bounded_progress() {
    let root = tempfile::tempdir().unwrap();
    let (bytes, manifest) = test_support::fixture();
    let payload = test_support::payload(&bytes, &manifest);
    let prepared = prepare(
        &payload,
        guard::directory(root.path(), &[]).unwrap(),
        &mut quiet,
    )
    .unwrap();
    let mut inventory = Vec::new();
    archive::verify(&prepared.directory, &manifest, &mut |phase, done, total| {
        if phase == "正在检查运行目录" {
            inventory.push((done, total));
        }
        Ok(())
    })
    .unwrap();
    assert_eq!(inventory.first(), Some(&(0, 9)));
    assert_eq!(inventory.last(), Some(&(9, 9)));
    assert!(inventory.windows(2).all(|pair| pair[0].0 <= pair[1].0));
    assert!(inventory
        .iter()
        .all(|(done, total)| *total == 9 && done <= total));
}

#[test]
fn unexpected_paths_fail_before_traversing_or_opening_them() {
    for foreign in ["foreign.dll", "foreign-directory"] {
        let root = tempfile::tempdir().unwrap();
        let (bytes, manifest) = test_support::fixture();
        let payload = test_support::payload(&bytes, &manifest);
        let prepared = prepare(
            &payload,
            guard::directory(root.path(), &[]).unwrap(),
            &mut quiet,
        )
        .unwrap();
        let directory = prepared.directory.clone();
        drop(prepared);
        let path = directory.join(foreign);
        if foreign.ends_with(".dll") {
            fs::write(&path, b"not approved").unwrap();
        } else {
            fs::create_dir_all(path.join("nested/deeper")).unwrap();
            fs::write(path.join("nested/deeper/untouched.txt"), b"not approved").unwrap();
        }
        let error = archive::verify(&directory, &manifest, &mut quiet).unwrap_err();
        assert!(error.contains("未批准"), "{error}");
        assert!(path.exists());
    }
}

#[test]
fn cancelling_inventory_after_real_progress_preserves_the_cache() {
    let root = tempfile::tempdir().unwrap();
    let (bytes, manifest) = test_support::fixture();
    let payload = test_support::payload(&bytes, &manifest);
    let prepared = prepare(
        &payload,
        guard::directory(root.path(), &[]).unwrap(),
        &mut quiet,
    )
    .unwrap();
    drop(prepared);
    let result = prepare(
        &payload,
        guard::directory(root.path(), &[]).unwrap(),
        &mut |phase, done, _| {
            if phase == "正在检查运行目录" && done >= 2 {
                Err("已取消目录检查".into())
            } else {
                Ok(())
            }
        },
    );
    assert_eq!(result.err().unwrap(), "已取消目录检查");
    assert!(!fs::read_dir(root.path()).unwrap().any(|entry| entry
        .unwrap()
        .file_name()
        .to_string_lossy()
        .contains("quarantine")));
    let retry = prepare(
        &payload,
        guard::directory(root.path(), &[]).unwrap(),
        &mut quiet,
    )
    .unwrap();
    assert!(retry.reused && !retry.recovered);
}

#[test]
fn approved_paths_reject_file_directory_type_changes_before_recursing() {
    for directory_as_file in [true, false] {
        let root = tempfile::tempdir().unwrap();
        let (bytes, manifest) = test_support::fixture();
        let payload = test_support::payload(&bytes, &manifest);
        let prepared = prepare(
            &payload,
            guard::directory(root.path(), &[]).unwrap(),
            &mut quiet,
        )
        .unwrap();
        let destination = prepared.directory.clone();
        drop(prepared);
        if directory_as_file {
            fs::remove_file(destination.join("resources/app/使用说明.txt")).unwrap();
            fs::remove_dir(destination.join("resources/app")).unwrap();
            fs::write(destination.join("resources/app"), b"wrong type").unwrap();
        } else {
            fs::remove_file(destination.join("CodeGhost.exe")).unwrap();
            fs::create_dir(destination.join("CodeGhost.exe")).unwrap();
        }
        let error = archive::verify(&destination, &manifest, &mut quiet).unwrap_err();
        assert!(error.contains("类型与清单不符"), "{error}");
    }
}
