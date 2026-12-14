use super::*;

struct Fixture {
    root: tempfile::TempDir,
    target: PathBuf,
    stage: PathBuf,
    receipt: CompletedStage,
}

impl Fixture {
    fn new() -> Self {
        let root = tempfile::tempdir().unwrap();
        let target = root.path().join("CodeGhost.exe");
        let stage = root.path().join(".codeghost-update-fixture");
        fs::create_dir(&stage).unwrap();
        fs::write(&target, b"MZnew-fixture").unwrap();
        fs::write(stage.join(PREVIOUS), b"MZold-fixture").unwrap();
        let receipt = CompletedStage {
            target: target.clone(),
            previous_sha256: hash_file(&stage.join(PREVIOUS)).unwrap(),
            sha256: hash_file(&target).unwrap(),
        };
        write_receipt(&stage, &receipt).unwrap();
        Self {
            root,
            target,
            stage,
            receipt,
        }
    }
}

#[test]
fn completed_stage_cleans_only_verified_backup_and_receipt() {
    let fixture = Fixture::new();
    let unrelated = fixture.root.path().join("user.txt");
    fs::write(&unrelated, b"keep").unwrap();
    cleanup_staging(&fixture.target);
    assert!(!fixture.stage.exists());
    assert_eq!(fs::read(unrelated).unwrap(), b"keep");
    verify_file(&fixture.target, &fixture.receipt.sha256).unwrap();
    cleanup_staging(&fixture.target);
    cleanup_staging(Path::new("relative.exe"));
    cleanup_staging(&fixture.root.path().join("missing/CodeGhost.exe"));
}

#[test]
fn interrupted_cleanup_with_only_receipt_can_finish() {
    let fixture = Fixture::new();
    fs::remove_file(fixture.stage.join(PREVIOUS)).unwrap();
    cleanup_staging(&fixture.target);
    assert!(!fixture.stage.exists());
}

#[test]
fn cleanup_preserves_legacy_failed_changed_unknown_and_unrelated_content() {
    for mode in [
        "legacy",
        "json",
        "large",
        "target",
        "old",
        "hash",
        "other-target",
        "unknown",
        "nested",
    ] {
        let fixture = Fixture::new();
        let receipt_path = fixture.stage.join(RECEIPT);
        match mode {
            "legacy" => fs::remove_file(&receipt_path).unwrap(),
            "json" => fs::write(&receipt_path, b"not-json").unwrap(),
            "large" => {
                fs::write(&receipt_path, vec![b' '; MAX_RECEIPT_BYTES as usize + 1]).unwrap()
            }
            "target" => fs::write(&fixture.target, b"MZunknown-current").unwrap(),
            "old" => fs::write(fixture.stage.join(PREVIOUS), b"MZunknown-previous").unwrap(),
            "hash" | "other-target" => {
                let mut receipt = fixture.receipt;
                if mode == "hash" {
                    receipt.sha256 = "invalid".into();
                } else {
                    receipt.target = fixture.root.path().join("other.exe");
                }
                fs::write(&receipt_path, serde_json::to_vec(&receipt).unwrap()).unwrap();
            }
            "unknown" => fs::write(fixture.stage.join("user.txt"), b"keep").unwrap(),
            "nested" => {
                fs::remove_file(fixture.stage.join(PREVIOUS)).unwrap();
                fs::create_dir(fixture.stage.join(PREVIOUS)).unwrap();
            }
            _ => unreachable!(),
        }
        cleanup_staging(&fixture.target);
        assert!(fixture.stage.exists(), "{mode}");
        assert!(fixture.stage.join(PREVIOUS).exists(), "{mode}");
    }
}

#[cfg(windows)]
#[test]
fn locked_backup_retains_receipt_and_retries_after_release() {
    let fixture = Fixture::new();
    let lock = checked_open(&fixture.stage.join(PREVIOUS), false).unwrap();
    cleanup_staging(&fixture.target);
    assert!(fixture.stage.join(RECEIPT).exists());
    assert!(fixture.stage.join(PREVIOUS).exists());
    drop(lock);
    cleanup_staging(&fixture.target);
    assert!(!fixture.stage.exists());
}

#[cfg(windows)]
#[test]
fn directory_junctions_are_never_traversed() {
    let fixture = Fixture::new();
    let link = fixture.root.path().join(".codeghost-update-link");
    let output = std::process::Command::new("cmd")
        .args(["/c", "mklink", "/J"])
        .arg(&link)
        .arg(&fixture.stage)
        .output()
        .unwrap();
    assert!(output.status.success());
    cleanup_staging(&fixture.target);
    assert!(fs::symlink_metadata(&link).is_ok());
    fs::remove_dir(link).unwrap();
}
