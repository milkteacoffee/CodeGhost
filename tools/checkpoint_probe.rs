#[test]
#[ignore]
fn native_checkpoint_bridge() {
    let root = std::path::PathBuf::from(std::env::var_os("CG_TEST_CHECKPOINT_ROOT").unwrap());
    let input: serde_json::Value = serde_json::from_reader(std::io::stdin()).unwrap();
    let key = input["key"].as_str().unwrap();
    assert!(key.starts_with("codeghost.continuation."));
    let store = PersistentKvStore::from_app_data(&root).unwrap();
    let reply = match input["op"].as_str().unwrap() {
        "read" => serde_json::json!(store.get(key).unwrap()),
        "exchange" => serde_json::json!(store.compare_exchange(key, input["before"].as_str(),
            Some(input["after"].as_str().unwrap())).unwrap()),
        _ => panic!("unknown fixture operation"),
    };
    println!("CG_REPLY={}", reply);
}

#[test]
fn native_checkpoint_typescript_roundtrip() {
    let temp = tempfile::tempdir().unwrap();
    for phase in ["save", "interrupt", "restore", "verify-retry"] {
        let mut cmd = std::process::Command::new("node");
        cmd.current_dir(std::env::var_os("CG_TEST_APP_DIR").unwrap())
            .args(["--import", "tsx", "../tools/checkpoint-native.worker.mjs", phase])
            .env("CG_TEST_CHECKPOINT_ROOT", temp.path())
            .env("CG_TEST_CHECKPOINT_EXE", std::env::current_exe().unwrap());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000);
        }
        let mut child = cmd.stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped()).spawn().unwrap();
        if phase == "interrupt" {
            let ready = temp.path().join("archive-ready");
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(20);
            while !ready.exists() && std::time::Instant::now() < deadline {
                if child.try_wait().unwrap().is_some() { break; }
                std::thread::sleep(std::time::Duration::from_millis(15));
            }
            let reached = ready.exists();
            let killed = child.kill().is_ok();
            let output = child.wait_with_output().unwrap();
            assert!(reached && killed && !output.status.success(), "{}",
                String::from_utf8_lossy(&output.stderr));
            continue;
        }
        let output = child.wait_with_output().unwrap();
        assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
    }
}

#[test]
#[ignore]
fn native_checkpoint_child() {
    let root = std::path::PathBuf::from(std::env::var_os("CG_TEST_CHECKPOINT_ROOT").unwrap());
    let role = std::env::var("CG_TEST_CHECKPOINT_ROLE").unwrap();
    let store = PersistentKvStore::from_app_data(&root).unwrap();
    let key = format!("codeghost.continuation.{}", "a".repeat(64));
    let current = store.get(&key).unwrap().unwrap();
    if role == "verify" {
        let winner = std::fs::read_to_string(root.join("winner")).unwrap();
        assert_eq!(current, winner);
        assert_eq!(std::fs::read_to_string(root.join("conflict")).unwrap(), winner);
        return;
    }
    assert_eq!(current, "seed");
    let other = if role == "left" { "right" } else { "left" };
    std::fs::write(root.join(&role), "ready").unwrap();
    let start = std::time::Instant::now();
    while !root.join(other).exists() {
        assert!(start.elapsed().as_secs() < 10);
        std::thread::sleep(std::time::Duration::from_millis(10));
    }
    let result = store.compare_exchange(&key, Some("seed"), Some(&role)).unwrap();
    if result.swapped {
        std::fs::write(root.join("winner"), role).unwrap();
    } else {
        assert_eq!(result.current_value.as_deref(), Some(other));
        std::fs::write(root.join("conflict"), other).unwrap();
    }
}

#[test]
fn native_checkpoint_process_race() {
    let temp = tempfile::tempdir().unwrap();
    let store = PersistentKvStore::from_app_data(temp.path()).unwrap();
    let key = format!("codeghost.continuation.{}", "a".repeat(64));
    assert!(store.compare_exchange(&key, None, Some("seed")).unwrap().swapped);
    drop(store);
    let spawn = |role: &str| {
        let mut cmd = std::process::Command::new(std::env::current_exe().unwrap());
        cmd.args(["persistent_kv::tests::native_checkpoint_child", "--ignored", "--exact"])
            .env("CG_TEST_CHECKPOINT_ROOT", temp.path())
            .env("CG_TEST_CHECKPOINT_ROLE", role)
            .stdout(std::process::Stdio::piped());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000);
        }
        cmd.spawn().unwrap()
    };
    let check = |child: std::process::Child| {
        let output = child.wait_with_output().unwrap();
        assert!(output.status.success() && String::from_utf8_lossy(&output.stdout).contains("1 passed"),
            "{}", String::from_utf8_lossy(&output.stdout));
    };
    let writers = [spawn("left"), spawn("right")];
    for writer in writers { check(writer); }
    check(spawn("verify"));
}
