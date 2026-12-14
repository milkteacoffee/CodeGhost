use super::*;
use std::{fs, process::{Command, Stdio}, time::{Duration, Instant}};

const BALANCE: &str = "codeghost.guard-test.balance";
const LIMIT: &str = "codeghost.guard-test.limit";
const LEDGER: &str = "codeghost.guard-test.ledger";

#[test]
fn changed_config_or_ledger_rejects_unchanged_balance_snapshot() {
    let directory = tempfile::tempdir().unwrap();
    let store = PersistentKvStore::from_app_data(directory.path()).unwrap();
    store.set(BALANCE, "0").unwrap();
    store.set(LIMIT, "1").unwrap();
    store.set(LEDGER, "0").unwrap();
    let guards = vec![SnapshotGuard { key: LIMIT.into(), expected: Some("1".into()) }, SnapshotGuard { key: LEDGER.into(), expected: Some("0".into()) }];
    store.set(LIMIT, "0.5").unwrap();
    assert!(!store.compare_exchange_guarded(BALANCE, Some("0"), Some("0.6"), &guards).unwrap().swapped);
    store.set(LIMIT, "1").unwrap();
    store.set(LEDGER, "0.5").unwrap();
    assert!(!store.compare_exchange_guarded(BALANCE, Some("0"), Some("0.6"), &guards).unwrap().swapped);
    assert_eq!(store.get(BALANCE).unwrap().as_deref(), Some("0"));
    assert!(store.compare_exchange_guarded(BALANCE, Some("0"), Some("0.6"), &[SnapshotGuard { key: "codeghost.key.forbidden".into(), expected: None }]).is_err());
    assert!(store.compare_exchange_guarded(BALANCE, Some("0"), Some("0.6"), &[SnapshotGuard { key: BALANCE.into(), expected: None }]).is_err());
}

#[test]
#[ignore = "仅供隔离跨进程测试启动"]
fn child_reservation() {
    let root = std::path::PathBuf::from(std::env::var_os("CODEGHOST_GUARDED_TEST_ROOT").unwrap());
    let index = std::env::var("CODEGHOST_GUARDED_TEST_INDEX").unwrap();
    let store = PersistentKvStore::from_app_data(&root).unwrap();
    let first = store.get(BALANCE).unwrap();
    fs::write(root.join(format!("ready-{index}")), "ready").unwrap();
    let deadline = Instant::now() + Duration::from_secs(20);
    while !root.join("go").exists() {
        assert!(Instant::now() < deadline);
        std::thread::sleep(Duration::from_millis(5));
    }
    let mut balance = first;
    for _ in 0..32 {
        let limit = store.get(LIMIT).unwrap();
        let ledger = store.get(LEDGER).unwrap();
        let occupied: f64 = balance.as_deref().unwrap().parse().unwrap();
        if occupied + 0.6 > limit.as_deref().unwrap().parse::<f64>().unwrap() {
            fs::write(root.join(format!("result-{index}")), "denied").unwrap();
            return;
        }
        let result = store.compare_exchange_guarded(BALANCE, balance.as_deref(), Some(&(occupied + 0.6).to_string()), &[
            SnapshotGuard { key: LIMIT.into(), expected: limit }, SnapshotGuard { key: LEDGER.into(), expected: ledger },
        ]).unwrap();
        if result.swapped {
            fs::write(root.join(format!("result-{index}")), "reserved").unwrap();
            return;
        }
        balance = result.current_value;
    }
    panic!("跨进程预约未能收敛");
}

#[test]
fn separate_processes_cannot_both_reserve_the_same_balance() {
    let directory = tempfile::tempdir().unwrap();
    let store = PersistentKvStore::from_app_data(directory.path()).unwrap();
    store.set(BALANCE, "0").unwrap();
    store.set(LIMIT, "1").unwrap();
    store.set(LEDGER, "0").unwrap();
    let executable = std::env::current_exe().unwrap();
    let mut children: Vec<_> = (0..3).map(|index| Command::new(&executable)
        .args(["--exact", "persistent_kv::guarded::tests::child_reservation", "--ignored", "--nocapture"])
        .env("CODEGHOST_GUARDED_TEST_ROOT", directory.path()).env("CODEGHOST_GUARDED_TEST_INDEX", index.to_string())
        .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::piped()).spawn().unwrap()).collect();
    let deadline = Instant::now() + Duration::from_secs(20);
    while !(0..3).all(|index| directory.path().join(format!("ready-{index}")).exists()) {
        if Instant::now() >= deadline {
            for child in &mut children { let _ = child.kill(); }
            panic!("隔离子进程未就绪");
        }
        std::thread::sleep(Duration::from_millis(5));
    }
    fs::write(directory.path().join("go"), "go").unwrap();
    for child in children { let output = child.wait_with_output().unwrap(); assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr)); }
    let accepted = (0..3).filter(|index| fs::read_to_string(directory.path().join(format!("result-{index}"))).unwrap() == "reserved").count();
    assert_eq!(accepted, 1);
    let restarted = PersistentKvStore::from_app_data(directory.path()).unwrap();
    assert_eq!(restarted.get(BALANCE).unwrap().as_deref(), Some("0.6"));
}
