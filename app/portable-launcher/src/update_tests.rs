use super::*;
use serde_json::json;

fn release() -> serde_json::Value {
    json!({"code":0,"data":{"product":"codeghost","release":{"published":true,"version":"0.0.0.322","channel":"preview", "format":"portable-exe","signed":false,"download_url":DOWNLOAD_URL,"sha256":"a".repeat(64)}}})
}

struct Fixture {
    root: tempfile::TempDir,
    directory: PathBuf,
    ticket: Ticket,
}

impl Fixture {
    fn new() -> Self {
        let root = tempfile::tempdir().unwrap();
        let directory = root.path().join("独立更新 空格");
        fs::create_dir(&directory).unwrap();
        let target = root.path().join("自定义名称 CodeGhost.exe");
        fs::write(&target, b"MZfixture-old-only").unwrap();
        fs::write(directory.join("helper.exe"), b"MZfixture-old-only").unwrap();
        fs::write(directory.join("package.exe"), b"MZfixture-new-only").unwrap();
        let ticket = Ticket {
            release: Release {
                manifest_signature: None,
                version: "0.0.0.322".into(),
                sha256: hash_file(&directory.join("package.exe")).unwrap(),
            },
            previous_sha256: hash_file(&target).unwrap(),
            target,
            launcher_pid: std::process::id(),
            launcher_created: 1,
        };
        Self {
            root,
            directory,
            ticket,
        }
    }
}

#[test]
fn helper_progress_is_bounded_hash_bound_and_not_a_ready_signal() {
    let fixture = Fixture::new();
    let ready_path = fixture.directory.join("ready");
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&ready_path)
        .unwrap();
    verify_helper_inputs(
        &fixture.ticket,
        &fixture.directory.join("helper.exe"),
        &fixture.directory,
        &mut file,
    )
    .unwrap();
    let progress = read_readiness(&ready_path).unwrap();
    assert!(readiness_progress(&progress, &fixture.ticket.release.sha256).unwrap() > 0);
    assert_ne!(progress, fixture.ticket.release.sha256.as_bytes());
    assert_eq!(readiness_progress(&progress, &"b".repeat(64)), None);
    for marker in [
        "checking:a:1".to_owned(),
        format!("checking:{}:0", fixture.ticket.release.sha256),
        format!(
            "checking:{}:{}",
            fixture.ticket.release.sha256,
            MAX_UPDATE_BYTES * 3 + 1
        ),
        "invalid".to_owned(),
    ] {
        assert_eq!(
            readiness_progress(marker.as_bytes(), &fixture.ticket.release.sha256),
            None
        );
    }
    write_readiness(&mut file, &fixture.ticket.release.sha256).unwrap();
    assert_eq!(
        read_readiness(&ready_path).unwrap(),
        fixture.ticket.release.sha256.as_bytes()
    );
    assert!(read_readiness(&fixture.directory).is_err());
    assert!(read_readiness(&fixture.directory.join("missing")).is_err());
}

#[test]
fn helper_progress_never_skips_hashes_or_cancellation() {
    for mode in ["cancel", "tamper"] {
        let fixture = Fixture::new();
        if mode == "cancel" {
            fs::write(fixture.directory.join("cancel"), b"cancelled").unwrap();
        } else {
            fs::write(fixture.directory.join("package.exe"), b"MZtampered").unwrap();
        }
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(fixture.directory.join("ready"))
            .unwrap();
        assert!(verify_helper_inputs(
            &fixture.ticket,
            &fixture.directory.join("helper.exe"),
            &fixture.directory,
            &mut file
        )
        .is_err());
        assert_ne!(
            read_readiness(&fixture.directory.join("ready")).unwrap(),
            fixture.ticket.release.sha256.as_bytes()
        );
        verify_file(&fixture.ticket.target, &fixture.ticket.previous_sha256).unwrap();
    }
}

#[test]
fn helper_progress_handles_large_files_invalid_hashes_and_read_only_markers() {
    let mut fixture = Fixture::new();
    let package = fixture.directory.join("package.exe");
    let mut bytes = vec![b'a'; 3 * 1024 * 1024];
    bytes[..2].copy_from_slice(b"MZ");
    fs::write(&package, bytes).unwrap();
    fixture.ticket.release.sha256 = hash_file(&package).unwrap();
    let marker = fixture.directory.join("ready");
    let mut ready = File::create(&marker).unwrap();
    verify_helper_inputs(
        &fixture.ticket,
        &fixture.directory.join("helper.exe"),
        &fixture.directory,
        &mut ready,
    )
    .unwrap();
    let progress = read_readiness(&marker).unwrap();
    assert!(
        readiness_progress(&progress, &fixture.ticket.release.sha256).unwrap() >= 2 * 1024 * 1024
    );
    fixture.ticket.previous_sha256 = "invalid".into();
    assert!(verify_helper_inputs(
        &fixture.ticket,
        &fixture.directory.join("helper.exe"),
        &fixture.directory,
        &mut ready,
    )
    .unwrap_err()
    .contains("SHA-256"));
    assert_eq!(readiness_progress(b"checking:invalid:1", "invalid"), None);
    drop(ready);
    assert!(write_readiness(&mut File::open(&marker).unwrap(), "cannot-write").is_err());
    fs::write(&marker, vec![b'x'; 1024]).unwrap();
    assert_eq!(read_readiness(&marker).unwrap().len(), 256);
}

#[test]
fn update_version_and_hash_validation_are_strict() {
    assert!(newer_version("0.0.4.16", "0.0.4.15"));
    assert!(!newer_version("0.0.4.15", "0.0.4.15"));
    assert!(!newer_version("0.0.4.9", "0.0.4.15"));
    assert!(!newer_version("1.2.3", "1.2.3.0"));
    assert!(newer_version("1.2.3.1", "1.2.3"));
    for value in ["0.0.0.321", "v1.2.3", "1.2.3.400", "4294967295.0.1"] {
        assert!(valid_version(value), "{value}");
    }
    for value in [
        "",
        "1",
        "1.2",
        "1.2.3.4.5",
        "1.2.no",
        "1.2.-3",
        "1.2.3-preview",
        "4294967296.0.0",
        "1.2. 3",
    ] {
        assert!(!valid_version(value), "{value}");
    }
    assert!(valid_hash(&"a".repeat(64)));
    for value in [
        "A".repeat(64),
        "g".repeat(64),
        "a".repeat(63),
        String::new(),
    ] {
        assert!(!valid_hash(&value));
    }
}

#[test]
fn preview_cannot_silently_discard_an_untrusted_manifest_signature() {
    for bad in [json!(null), json!({}), json!({"publicKey":"00".repeat(32),"signature":"00".repeat(64)})] {
        let mut value = release();
        value["data"]["release"]["manifest_signature"] = bad;
        assert!(published_release(&value).is_err());
    }
}

#[test]
fn public_manifest_rejects_wrong_product_unpublished_hash_and_url() {
    assert_eq!(published_release(&release()).unwrap().version, "0.0.0.322");
    for (field, value) in [
        ("published", json!(false)),
        ("version", json!("0.0.bad")),
        ("sha256", json!("bad")),
        ("channel", json!("stable")),
        ("format", json!("zip")),
        ("signed", json!(true)),
        ("download_url", json!("https://evil.invalid/CodeGhost.exe")),
        ("download_url", json!(format!("{DOWNLOAD_URL}?redirect=1"))),
    ] {
        let mut data = release();
        data["data"]["release"][field] = value;
        assert!(published_release(&data).is_err(), "{field}");
    }
    let mut data = release();
    data["code"] = json!(500);
    assert!(published_release(&data).is_err());
    let mut data = release();
    data["data"]["product"] = json!("other");
    assert!(published_release(&data).is_err());
    let mut data = release();
    data["data"]["release"]["sha256"] = json!("A".repeat(64));
    assert_eq!(published_release(&data).unwrap().sha256, "a".repeat(64));
}

#[test]
fn handshake_rechecks_the_exact_ticket_and_helper_before_spawn() {
    let fixture = Fixture::new();
    let dir = &fixture.directory;
    write_ticket(dir, &fixture.ticket).unwrap();
    drop(lock_helper_inputs(dir, &fixture.ticket).unwrap());
    let mut changed = fixture.ticket.clone();
    changed.release.version = "1.2.3.4".into();
    assert!(lock_helper_inputs(dir, &changed).is_err());
    fs::write(dir.join("helper.exe"), b"MZother").unwrap();
    assert!(lock_helper_inputs(dir, &fixture.ticket).is_err());
    assert_eq!(fs::read(&fixture.ticket.target).unwrap(), b"MZfixture-old-only");
}

#[test]
fn ticket_is_bounded_strict_and_never_overwrites_existing_requests() {
    let fixture = Fixture::new();
    let path = fixture.directory.join("request.json");
    write_ticket(&fixture.directory, &fixture.ticket).unwrap();
    assert!(write_ticket(&fixture.directory, &fixture.ticket).is_err());
    assert_eq!(read_ticket(&path).unwrap().target, fixture.ticket.target);
    for field in ["launcherPid", "launcherCreated"] {
        let mut value = serde_json::to_value(&fixture.ticket).unwrap();
        value[field] = json!(0);
        fs::write(&path, value.to_string()).unwrap();
        assert!(read_ticket(&path).is_err());
    }
    let mut value = serde_json::to_value(&fixture.ticket).unwrap();
    value["unknown"] = json!(true);
    fs::write(&path, value.to_string()).unwrap();
    assert!(read_ticket(&path).is_err());
    fs::write(&path, vec![b' '; 16385]).unwrap();
    assert!(read_ticket(&path).is_err());
    fs::write(&path, b"invalid").unwrap();
    assert!(read_ticket(&path).is_err());
}

#[test]
fn file_verification_rejects_empty_non_exe_hash_mismatch_and_bad_paths() {
    let fixture = Fixture::new();
    assert!(verify_file(&fixture.ticket.target, &fixture.ticket.previous_sha256).is_ok());
    assert!(verify_file(&fixture.ticket.target, "bad").is_err());
    assert!(verify_file(&fixture.ticket.target, &"0".repeat(64)).is_err());
    let path = fixture.root.path().join("empty.exe");
    for bytes in [b"".as_slice(), b"not-executable".as_slice()] {
        fs::write(&path, bytes).unwrap();
        assert!(hash_file(&path).is_err());
    }
    assert!(checked_open(fixture.root.path(), false).is_err());
    assert!(checked_open(&fixture.ticket.target, true).is_err());
    assert!(hash_file(&fixture.root.path().join("missing.exe")).is_err());
    assert!(lock_ancestors(Path::new("relative")).is_err());
    assert!(lock_ancestors(&fixture.root.path().join("..")).is_err());
    let output = fixture.directory.join("copy.exe");
    copy_verified(
        &fixture.ticket.target,
        &output,
        &fixture.ticket.previous_sha256,
    )
    .unwrap();
    assert!(copy_verified(
        &fixture.ticket.target,
        &output,
        &fixture.ticket.previous_sha256
    )
    .is_err());
    assert!(copy_verified(
        &fixture.ticket.target,
        &fixture.directory.join("missing/copy.exe"),
        &fixture.ticket.previous_sha256
    )
    .is_err());
}

#[test]
fn update_limits_reject_oversize_without_reading_the_contents() {
    let fixture = Fixture::new();
    let path = fixture.directory.join("large.exe");
    let file = File::create(&path).unwrap();
    file.set_len(MAX_UPDATE_BYTES + 1).unwrap();
    drop(file);
    assert!(hash_file(&path).unwrap_err().contains("大小异常"));
}

#[test]
fn update_directory_creation_reuses_only_ordinary_absolute_paths() {
    let fixture = Fixture::new();
    assert!(check_target_writable(&fixture.ticket.target).is_ok());
    assert!(check_target_writable(&fixture.root.path().join("missing/target.exe")).is_err());
    assert!(check_target_writable(Path::new("relative.exe")).is_err());
    let nested = fixture.root.path().join("updates/nested");
    drop(ensure_directory(&nested).unwrap());
    drop(ensure_directory(&nested).unwrap());
    assert!(ensure_directory(&fixture.ticket.target).is_err());
    assert!(ensure_directory(&fixture.root.path().join("../outside")).is_err());
    assert!(ensure_directory(Path::new("relative-update-directory")).is_err());
}

fn completed_directory(fixture: &Fixture, name: &str) -> PathBuf {
    let directory = fixture.root.path().join(name);
    fs::create_dir(&directory).unwrap();
    fs::write(directory.join("helper.exe"), b"MZfixture-old-only").unwrap();
    fs::write(directory.join("result.json"), br#"{"outcome":"updated"}"#).unwrap();
    write_ticket(&directory, &fixture.ticket).unwrap();
    directory
}

#[test]
fn cleanup_deletes_only_completed_known_updates_and_keeps_current_candidate() {
    let fixture = Fixture::new();
    fs::write(&fixture.ticket.target, b"MZfixture-new-only").unwrap();
    let completed = completed_directory(&fixture, "update-completed");
    let keep = completed_directory(&fixture, "update-current");
    let unrelated = completed_directory(&fixture, "unrelated");
    let file = fixture.root.path().join("update-not-a-directory");
    fs::write(&file, b"untouched").unwrap();
    cleanup_completed(&fixture.root.path().join("absent"), &keep);
    cleanup_completed(fixture.root.path(), &keep);
    assert!(!completed.exists());
    for path in [keep, unrelated, file] {
        assert!(path.exists());
    }
    verify_file(&fixture.ticket.target, &fixture.ticket.release.sha256).unwrap();
}

#[test]
fn cleanup_preserves_failed_unknown_changed_and_unverified_backups() {
    for mode in [
        "failed",
        "oversize",
        "json",
        "ticket",
        "helper",
        "changed-target",
        "unknown",
        "directory",
        "excess",
    ] {
        let fixture = Fixture::new();
        fs::write(&fixture.ticket.target, b"MZfixture-new-only").unwrap();
        let directory = completed_directory(&fixture, "update-completed");
        match mode {
            "failed" => {
                fs::write(directory.join("result.json"), br#"{"outcome":"failed"}"#).unwrap()
            }
            "oversize" => fs::write(directory.join("result.json"), vec![b' '; 4097]).unwrap(),
            "json" => fs::write(directory.join("result.json"), b"not-json").unwrap(),
            "ticket" => fs::write(directory.join("request.json"), b"not-ticket").unwrap(),
            "helper" => fs::write(directory.join("helper.exe"), b"MZchanged").unwrap(),
            "changed-target" => {
                fs::write(&fixture.ticket.target, b"MZnewer-than-this-ticket").unwrap()
            }
            "unknown" => fs::write(directory.join("user-file.txt"), b"untouched").unwrap(),
            "directory" => fs::create_dir(directory.join("ready")).unwrap(),
            "excess" => {
                for index in 0..7 {
                    fs::write(directory.join(format!("extra-{index}")), b"untouched").unwrap();
                }
            }
            _ => unreachable!(),
        }
        cleanup_completed(fixture.root.path(), &fixture.directory);
        assert!(directory.join("helper.exe").exists(), "{mode}");
        assert!(directory.join("request.json").exists(), "{mode}");
    }
}

#[cfg(windows)]
#[test]
fn recovery_restores_missing_target_but_never_overwrites_unknown_files() {
    let fixture = Fixture::new();
    let staging = tempfile::tempdir_in(fixture.root.path()).unwrap();
    restore_original(&fixture.ticket, &fixture.directory, staging.path()).unwrap();
    fs::remove_file(&fixture.ticket.target).unwrap();
    restore_original(&fixture.ticket, &fixture.directory, staging.path()).unwrap();
    verify_file(&fixture.ticket.target, &fixture.ticket.previous_sha256).unwrap();
    let destination = fixture.root.path().join("already-present.exe");
    fs::write(&destination, b"do-not-overwrite").unwrap();
    assert!(move_new(&fixture.ticket.target, &destination).is_err());
    assert_eq!(fs::read(&destination).unwrap(), b"do-not-overwrite");
    fs::write(&fixture.ticket.target, b"MZunknown-user-file").unwrap();
    assert!(recovery_error(
        &fixture.ticket,
        &fixture.directory,
        staging.path(),
        "模拟替换失败"
    )
    .contains("自动恢复未完成"));
    assert_eq!(
        fs::read(&fixture.ticket.target).unwrap(),
        b"MZunknown-user-file"
    );
    verify_file(
        &fixture.directory.join("helper.exe"),
        &fixture.ticket.previous_sha256,
    )
    .unwrap();
}

#[cfg(windows)]
#[test]
fn atomic_apply_replaces_only_authorized_file_and_keeps_rollback_copy() {
    let fixture = Fixture::new();
    let unrelated = fixture.root.path().join("项目与配置.txt");
    fs::write(&unrelated, b"untouched").unwrap();
    apply_files(&fixture.ticket, &fixture.directory, |target| {
        assert_eq!(hash_file(target).unwrap(), fixture.ticket.release.sha256);
        Ok(())
    })
    .unwrap();
    verify_file(&fixture.ticket.target, &fixture.ticket.release.sha256).unwrap();
    verify_file(
        &fixture.directory.join("helper.exe"),
        &fixture.ticket.previous_sha256,
    )
    .unwrap();
    assert_eq!(fs::read(unrelated).unwrap(), b"untouched");
    assert_eq!(fs::read_dir(fixture.root.path()).unwrap().count(), 3);
}

#[cfg(windows)]
#[test]
fn launch_failure_restores_original_bytes_without_executing_fixture() {
    let fixture = Fixture::new();
    let error = apply_files(&fixture.ticket, &fixture.directory, |_| {
        Err("模拟启动失败".into())
    })
    .unwrap_err();
    assert!(error.contains("已恢复"));
    verify_file(&fixture.ticket.target, &fixture.ticket.previous_sha256).unwrap();
}

#[cfg(windows)]
#[test]
fn changed_original_payload_helper_or_file_lock_never_activate() {
    for path in ["target", "package.exe", "helper.exe"] {
        let fixture = Fixture::new();
        let changed = if path == "target" {
            fixture.ticket.target.clone()
        } else {
            fixture.directory.join(path)
        };
        fs::write(&changed, b"MZchanged").unwrap();
        assert!(apply_files(&fixture.ticket, &fixture.directory, |_| panic!("不应启动")).is_err());
        if path != "target" {
            verify_file(&fixture.ticket.target, &fixture.ticket.previous_sha256).unwrap();
        } else {
            assert_eq!(fs::read(&changed).unwrap(), b"MZchanged");
        }
    }
    let fixture = Fixture::new();
    let _busy = checked_open(&fixture.ticket.target, false).unwrap();
    assert!(apply_files(&fixture.ticket, &fixture.directory, |_| panic!("不应启动")).is_err());
    verify_file(&fixture.ticket.target, &fixture.ticket.previous_sha256).unwrap();
}

#[cfg(windows)]
#[test]
fn process_identity_binds_the_actual_image_and_wait_is_bounded() {
    assert!(LauncherProcess::open(0).is_err());
    let process = LauncherProcess::open(std::process::id()).unwrap();
    assert!(process.identity(&std::env::current_exe().unwrap()).unwrap() > 0);
    let fixture = Fixture::new();
    assert!(process.identity(&fixture.ticket.target).is_err());
    assert!(process.wait(1).unwrap_err().contains("超时"));
    assert!(apply_request(&fixture.directory.join("request.json"))
        .unwrap_err()
        .contains("请求位置"));
}
