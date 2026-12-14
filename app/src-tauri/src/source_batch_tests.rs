use super::{load_sources, SourceJob};
use std::{collections::HashSet, fs};

#[test]
fn bounded_parallel_load_preserves_every_source_and_reports_unreadable_entries() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    let mut jobs = Vec::new();
    for position in 0..20 {
        let relative = format!("feature{position}.ts");
        fs::write(root.join(&relative), format!("export function feature{position}() {{}}\n")).unwrap();
        jobs.push(SourceJob {
            metadata: fs::metadata(root.join(&relative)).unwrap(),
            relative,
            existed: false,
            expected_sha256: None,
        });
    }
    fs::remove_file(root.join("feature0.ts")).unwrap();
    fs::write(root.join("feature1.ts"), [0xff]).unwrap();
    let mut observed = HashSet::new();
    let mut failures = HashSet::new();
    load_sources(&root, &jobs, |job, source| {
        assert!(observed.insert(job.relative.clone()));
        match source {
            Ok(source) => assert_eq!(source.parsed.symbols.len(), 1),
            Err(_) => {
                failures.insert(job.relative.clone());
            }
        }
        Ok(())
    })
    .unwrap();
    assert_eq!(observed.len(), jobs.len());
    assert_eq!(failures, HashSet::from(["feature0.ts".to_string(), "feature1.ts".to_string()]));
}

#[test]
fn consumer_failure_cancels_bounded_workers_without_committing_or_hanging() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    fs::write(root.join("auth.ts"), "export function auth() {}\n").unwrap();
    let jobs: Vec<_> = (0..30)
        .map(|_| SourceJob {
            relative: "auth.ts".into(),
            metadata: fs::metadata(root.join("auth.ts")).unwrap(),
            existed: false,
            expected_sha256: None,
        })
        .collect();
    assert_eq!(load_sources(&root, &jobs, |_, _| Err("write rejected".into())).unwrap_err(), "write rejected");
    let mut calls = 0;
    load_sources(&root, &[], |_, _| {
        calls += 1;
        Ok(())
    })
    .unwrap();
    assert_eq!(calls, 0);
}

#[test]
fn single_source_load_detects_changes_after_scan() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    let path = root.join("auth.ts");
    fs::write(&path, "export function auth() {}\n").unwrap();
    let job = SourceJob {
        relative: "auth.ts".into(),
        metadata: fs::metadata(&path).unwrap(),
        existed: true,
        expected_sha256: None,
    };
    fs::write(&path, "export function updatedAuth() { return true; }\n").unwrap();
    load_sources(&root, &[job], |_, source| {
        assert!(source.is_err());
        Ok(())
    })
    .unwrap();
}

#[test]
fn single_source_load_rejects_same_metadata_content_drift_after_scan() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    let path = root.join("auth.ts");
    let original = "export function alpha() {}\n";
    fs::write(&path, original).unwrap();
    let metadata = fs::metadata(&path).unwrap();
    let modified = metadata.modified().unwrap();
    let job = SourceJob {
        relative: "auth.ts".into(),
        metadata,
        existed: true,
        expected_sha256: Some(super::super::source_identity::fingerprint(original)),
    };
    fs::write(&path, "export function bravo() {}\n").unwrap();
    fs::OpenOptions::new()
        .write(true)
        .open(&path)
        .unwrap()
        .set_times(fs::FileTimes::new().set_modified(modified))
        .unwrap();
    assert_eq!(job.metadata.len(), fs::metadata(&path).unwrap().len());
    assert_eq!(modified, fs::metadata(&path).unwrap().modified().unwrap());
    load_sources(&root, &[job], |_, source| {
        assert!(source.err().unwrap().contains("扫描后发生变更"));
        Ok(())
    })
    .unwrap();
}
