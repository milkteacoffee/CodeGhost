use super::*;

const TEST_TIMEOUT: Duration = Duration::from_secs(2);

#[test]
fn repeated_or_regressing_status_does_not_renew_the_idle_deadline() {
    let control = Control {
        cancelled: AtomicBool::new(false),
        latest: Mutex::new(Status::default()),
        last_progress: Mutex::new(Instant::now()),
    };
    control.publish("正在检查运行目录", 3, 9).unwrap();
    let first = *control.last_progress.lock().unwrap();
    for (done, total) in [(3, 9), (3, 99), (2, 9), (3, 9)] {
        thread::sleep(Duration::from_millis(2));
        control.publish("正在检查运行目录", done, total).unwrap();
        assert_eq!(*control.last_progress.lock().unwrap(), first);
    }
    control.publish("正在检查运行目录", 4, 9).unwrap();
    assert!(*control.last_progress.lock().unwrap() > first);
    let advanced = *control.last_progress.lock().unwrap();
    thread::sleep(Duration::from_millis(2));
    control.publish("正在验证运行文件", 0, 100).unwrap();
    assert!(*control.last_progress.lock().unwrap() > advanced);
}

#[test]
fn repeated_callbacks_without_progress_still_timeout_and_reject_late_work() {
    let (reported, report) = mpsc::sync_channel(1);
    let result = wait_with_limits(
        move |progress| {
            for _ in 0..100 {
                if let Err(error) = progress("正在检查运行目录", 0, 9) {
                    reported.send(error.clone()).unwrap();
                    return Err(error);
                }
                thread::sleep(Duration::from_millis(10));
            }
            Ok(42)
        },
        &mut |_| Ok(()),
        Duration::from_millis(100),
        TEST_TIMEOUT,
    );
    assert!(result.unwrap_err().contains("长时间无进展"));
    assert_eq!(report.recv_timeout(TEST_TIMEOUT).unwrap(), CANCELLED);
}

#[test]
fn retry_is_explicit_and_never_restarts_cancelled_or_headless_work() {
    for (visible, error, accepted, expected_prompt, expected_restart) in [
        (false, "磁盘不可读", true, false, false),
        (true, "启动已取消，未启动应用", true, false, false),
        (true, "磁盘不可读", false, true, false),
        (true, "磁盘不可读", true, true, true),
    ] {
        let prompted = AtomicBool::new(false);
        let restarted = AtomicBool::new(false);
        offer_retry(
            error,
            visible,
            |reported| {
                assert_eq!(reported, error);
                prompted.store(true, Ordering::Release);
                accepted
            },
            || {
                restarted.store(true, Ordering::Release);
                Ok(())
            },
        )
        .unwrap();
        assert_eq!(prompted.load(Ordering::Acquire), expected_prompt);
        assert_eq!(restarted.load(Ordering::Acquire), expected_restart);
    }
    assert_eq!(
        offer_retry("检查失败", true, |_| true, || Err("重启失败".into())).unwrap_err(),
        "重启失败"
    );
}

#[test]
fn retry_spawn_failure_is_visible_and_does_not_modify_files() {
    let root = tempfile::tempdir().unwrap();
    let error = spawn_retry(&mut std::process::Command::new(
        root.path().join("missing.exe"),
    ))
    .unwrap_err();
    assert!(error.contains("无法重新启动"));
    assert_eq!(std::fs::read_dir(root.path()).unwrap().count(), 0);
}

#[test]
#[cfg(windows)]
fn successful_retry_launch_does_not_wait_for_the_new_process() {
    let shell = std::env::var_os("COMSPEC").unwrap();
    let mut command = std::process::Command::new(shell);
    command.args(["/d", "/c", "exit", "0"]);
    spawn_retry(&mut command).unwrap();
}
