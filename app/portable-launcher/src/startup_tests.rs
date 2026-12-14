use super::*;
use std::sync::atomic::AtomicUsize;

const TEST_TIMEOUT: Duration = Duration::from_secs(2);

#[test]
fn preparation_runs_on_a_named_worker_and_delivers_its_value() {
    let caller = thread::current().id();
    let result = wait(
        move |progress| {
            assert_ne!(thread::current().id(), caller);
            assert_eq!(thread::current().name(), Some("codeghost-portable-prepare"));
            progress("已核验", 4, 4)?;
            Ok(42)
        },
        &mut |_| Ok(()),
        TEST_TIMEOUT,
    );
    assert_eq!(result.unwrap(), 42);
}

#[test]
fn worker_errors_and_panics_fail_closed() {
    let failure = wait::<()>(|_| Err("磁盘不可读".into()), &mut |_| Ok(()), TEST_TIMEOUT);
    assert_eq!(failure.unwrap_err(), "磁盘不可读");
    let panic = wait::<()>(
        |_| panic!("合成工作线程故障"),
        &mut |_| Ok(()),
        TEST_TIMEOUT,
    );
    assert!(panic.unwrap_err().contains("异常退出"));
}

#[test]
fn progress_is_a_single_latest_snapshot_not_an_unbounded_queue() {
    let mut last = Status::default();
    wait(
        |progress| {
            for done in 0..100_000 {
                progress("校验文件", done, 100_000)?;
            }
            Ok(())
        },
        &mut |frame| {
            last = frame.status.clone();
            Ok(())
        },
        TEST_TIMEOUT,
    )
    .unwrap();
    assert_eq!(last.phase, "校验文件");
    assert_eq!(last.done, 99_999);
    assert_eq!(last.total, 100_000);
}

#[test]
fn observer_cancellation_returns_before_blocked_work_and_rejects_late_progress() {
    let (release, blocked) = mpsc::sync_channel(1);
    let (reported, report) = mpsc::sync_channel(1);
    let started = Arc::new(AtomicBool::new(false));
    let worker_started = Arc::clone(&started);
    let result = wait(
        move |progress| {
            worker_started.store(true, Ordering::Release);
            blocked.recv_timeout(TEST_TIMEOUT).unwrap();
            let cancelled = progress("迟到结果", 1, 1);
            reported.send(cancelled).unwrap();
            Ok(42)
        },
        &mut |_| {
            if started.load(Ordering::Acquire) {
                Err(CANCELLED.into())
            } else {
                Ok(())
            }
        },
        TEST_TIMEOUT,
    );
    assert_eq!(result.unwrap_err(), CANCELLED);
    release.send(()).unwrap();
    assert_eq!(
        report.recv_timeout(TEST_TIMEOUT).unwrap().unwrap_err(),
        CANCELLED
    );
}

#[test]
fn timeout_does_not_wait_for_io_and_late_work_cannot_be_accepted() {
    let (release, blocked) = mpsc::sync_channel(1);
    let (reported, report) = mpsc::sync_channel(1);
    let started = Instant::now();
    let result = wait(
        move |progress| {
            blocked.recv_timeout(TEST_TIMEOUT).unwrap();
            reported.send(progress("迟到进度", 1, 1)).unwrap();
            Ok(42)
        },
        &mut |_| Ok(()),
        Duration::from_millis(40),
    );
    assert!(result.unwrap_err().contains("未启动应用"));
    assert!(started.elapsed() < Duration::from_secs(1));
    release.send(()).unwrap();
    assert_eq!(
        report.recv_timeout(TEST_TIMEOUT).unwrap().unwrap_err(),
        CANCELLED
    );
}

#[test]
fn window_error_beats_a_ready_success() {
    let result = wait(
        |_| Ok(42),
        &mut |frame| {
            if frame.finished {
                Err("窗口已关闭".into())
            } else {
                Ok(())
            }
        },
        TEST_TIMEOUT,
    );
    assert_eq!(result.unwrap_err(), "窗口已关闭");
}

#[test]
fn invalid_test_payload_fails_before_resolving_or_touching_the_user_cache() {
    assert!(embedded().is_err(), "本测试必须使用构建器的空测试载荷");
    assert!(!prepare(false).err().unwrap().is_empty());
}

#[test]
fn fast_or_headless_startup_never_creates_a_progress_window() {
    for (visible, elapsed, finished) in [
        (true, WINDOW_DELAY - Duration::from_millis(1), false),
        (true, WINDOW_DELAY * 2, true),
        (false, WINDOW_DELAY * 2, false),
    ] {
        let mut view = StartupView {
            visible,
            window: None,
        };
        view.update(&Frame {
            status: Status::default(),
            elapsed,
            finished,
        })
        .unwrap();
        assert!(view.window.is_none());
    }
}

#[test]
fn slow_startup_creates_one_window_and_keeps_updating_it() {
    let mut view = StartupView {
        visible: true,
        window: None,
    };
    for finished in [false, false, true] {
        view.update(&Frame {
            status: Status {
                phase: "正在验证运行文件".into(),
                done: 1,
                total: 2,
            },
            elapsed: WINDOW_DELAY,
            finished,
        })
        .unwrap();
        assert!(view.window.is_some());
    }
}

#[test]
fn cancellation_and_poisoned_progress_are_explicit_errors() {
    let control = Arc::new(Control {
        cancelled: AtomicBool::new(true),
        latest: Mutex::new(Status::default()),
        last_progress: Mutex::new(Instant::now()),
    });
    assert_eq!(control.publish("不应记录", 1, 1).unwrap_err(), CANCELLED);
    control.cancelled.store(false, Ordering::Release);
    let poisoned = Arc::clone(&control);
    assert!(thread::spawn(move || {
        let _lock = poisoned.latest.lock().unwrap();
        panic!("合成进度锁故障");
    })
    .join()
    .is_err());
    assert_eq!(
        control.publish("不可用", 0, 0).unwrap_err(),
        "启动进度状态不可用"
    );
}

#[test]
fn polling_continues_while_work_has_no_progress_callbacks() {
    let calls = Arc::new(AtomicUsize::new(0));
    let count = Arc::clone(&calls);
    let (release, blocked) = mpsc::sync_channel(1);
    wait(
        move |_| {
            blocked.recv_timeout(TEST_TIMEOUT).unwrap();
            assert!(count.load(Ordering::Acquire) >= 3);
            Ok(())
        },
        &mut |_| {
            if calls.fetch_add(1, Ordering::Release) == 2 {
                release.send(()).unwrap();
            }
            Ok(())
        },
        TEST_TIMEOUT,
    )
    .unwrap();
}

#[test]
fn completed_work_survives_delayed_window_observation() {
    for success in [true, false] {
        let (release, blocked) = mpsc::sync_channel(1);
        let (completed, completion) = mpsc::sync_channel(1);
        let mut delayed = false;
        let result = wait(
            move |_| {
                blocked.recv_timeout(TEST_TIMEOUT).unwrap();
                completed.send(()).unwrap();
                if success {
                    Ok(42)
                } else {
                    Err("合成磁盘故障".into())
                }
            },
            &mut |_| {
                if !delayed {
                    delayed = true;
                    release.send(()).unwrap();
                    completion.recv_timeout(TEST_TIMEOUT).unwrap();
                    thread::sleep(Duration::from_millis(450));
                }
                Ok(())
            },
            Duration::from_millis(300),
        );
        if success {
            assert_eq!(result.unwrap(), 42);
        } else {
            assert_eq!(result.unwrap_err(), "合成磁盘故障");
        }
    }
}

#[test]
fn work_completed_after_deadline_is_not_accepted_after_window_delay() {
    let (release, blocked) = mpsc::sync_channel(1);
    let (completed, completion) = mpsc::sync_channel(1);
    let mut delayed = false;
    let result = wait(
        move |_| {
            blocked.recv_timeout(TEST_TIMEOUT).unwrap();
            thread::sleep(Duration::from_millis(450));
            completed.send(()).unwrap();
            Ok(42)
        },
        &mut |_| {
            if !delayed {
                delayed = true;
                release.send(()).unwrap();
                completion.recv_timeout(TEST_TIMEOUT).unwrap();
                thread::sleep(Duration::from_millis(30));
            }
            Ok(())
        },
        Duration::from_millis(300),
    );
    assert!(result.unwrap_err().contains("超过"));
}

#[test]
fn window_cancellation_still_beats_timely_completion_after_a_delay() {
    let (release, blocked) = mpsc::sync_channel(1);
    let (completed, completion) = mpsc::sync_channel(1);
    let mut delayed = false;
    let result = wait(
        move |_| {
            blocked.recv_timeout(TEST_TIMEOUT).unwrap();
            completed.send(()).unwrap();
            Ok(42)
        },
        &mut |frame| {
            if frame.finished {
                return Err(CANCELLED.into());
            }
            if !delayed {
                delayed = true;
                release.send(()).unwrap();
                completion.recv_timeout(TEST_TIMEOUT).unwrap();
                thread::sleep(Duration::from_millis(450));
            }
            Ok(())
        },
        Duration::from_millis(300),
    );
    assert_eq!(result.unwrap_err(), CANCELLED);
}

#[test]
fn advancing_native_work_renews_idle_budget_but_not_absolute_limit() {
    let result = wait_with_limits(
        |progress| {
            for done in 0..8 {
                progress("后台核验", done, 8)?;
                thread::sleep(Duration::from_millis(40));
            }
            Ok(42)
        },
        &mut |_| Ok(()),
        Duration::from_millis(150),
        Duration::from_secs(2),
    );
    assert_eq!(result.unwrap(), 42);
    let result = wait_with_limits(
        |progress| {
            for done in 0..100 {
                progress("持续核验", done, 100)?;
                thread::sleep(Duration::from_millis(10));
            }
            Ok(42)
        },
        &mut |_| Ok(()),
        Duration::from_millis(150),
        Duration::from_millis(240),
    );
    assert!(result.unwrap_err().contains("未启动应用"));
}

#[test]
fn idle_timeout_reports_stalled_work_before_the_total_deadline() {
    let (release, blocked) = mpsc::sync_channel(1);
    let (finished, finish) = mpsc::sync_channel(1);
    let result = wait_with_limits(
        move |progress| {
            progress("后台核验", 1, 4)?;
            blocked.recv_timeout(TEST_TIMEOUT).unwrap();
            finished.send(()).unwrap();
            Ok(())
        },
        &mut |_| Ok(()),
        Duration::from_millis(100),
        TEST_TIMEOUT,
    );
    let error = result.unwrap_err();
    assert!(error.contains("长时间无进展"));
    assert!(error.contains("当前阶段：后台核验 · 25%"));
    release.send(()).unwrap();
    finish.recv_timeout(TEST_TIMEOUT).unwrap();
}

#[test]
fn real_timeout_reports_the_last_phase_and_percentage() {
    let (release, blocked) = mpsc::sync_channel(1);
    let (finished, finish) = mpsc::sync_channel(1);
    let result = wait(
        move |progress| {
            progress("正在验证运行文件", 1, 4)?;
            blocked.recv_timeout(TEST_TIMEOUT).unwrap();
            finished.send(()).unwrap();
            Ok(())
        },
        &mut |_| Ok(()),
        Duration::from_millis(160),
    );
    let error = result.unwrap_err();
    assert!(error.contains("未启动应用"));
    assert!(error.contains("当前阶段：正在验证运行文件 · 25%"));
    assert!(!error.contains("安全软件"));
    release.send(()).unwrap();
    finish.recv_timeout(TEST_TIMEOUT).unwrap();
}
