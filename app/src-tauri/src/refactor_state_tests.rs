use super::*;

#[test]
fn stopped_host_cancels_active_and_rejects_future_refactors() {
    let state = RefactorState::default();
    let operation = state.begin("active".into(), "workspace-a".into()).unwrap();
    state.stop().unwrap();
    assert!(operation.check_cancelled().is_err());
    assert!(state.begin("later".into(), "workspace-a".into()).is_err());
    let rollback = BatchProgress { id: "batch".into(), label: "回退".into(), phase: "rolling_back".into(), completed: 0, total: 1, path: None };
    assert!(operation.observe(&rollback).is_ok());
}

#[test]
fn cancellation_cannot_be_overwritten_by_another_workspace() {
    let state = RefactorState::default();
    state.request_cancel("shared-id".into(), "workspace-a".into()).unwrap();
    assert!(state.request_cancel("shared-id".into(), "workspace-b".into()).is_err());
    assert_eq!(state.pending.lock().unwrap()["shared-id"].0, "workspace-a");
}

#[test]
fn wrong_workspace_registration_cannot_consume_pending_cancellation() {
    let state = RefactorState::default();
    state.request_cancel("shared-id".into(), "workspace-a".into()).unwrap();
    assert!(state.register("shared-id", "workspace-b".into(), Arc::new(AtomicBool::new(false))).is_err());
    assert!(state.register("shared-id", "workspace-a".into(), Arc::new(AtomicBool::new(false))).is_err());
    assert!(state.active.lock().unwrap().is_empty());
}

#[test]
fn full_pending_registry_accepts_idempotent_cancellation() {
    let state = RefactorState::default();
    for number in 0..1024 { state.request_cancel(format!("operation-{number}"), "workspace-a".into()).unwrap(); }
    assert!(state.request_cancel("overflow".into(), "workspace-a".into()).is_err());
    assert_eq!(state.request_cancel("operation-0".into(), "workspace-a".into()), Ok(true));
    assert_eq!(state.pending.lock().unwrap().len(), 1024);
}

#[test]
fn cancellation_before_start_stays_effective_until_expiration() {
    let state = RefactorState::default();
    state.request_cancel("cancelled".into(), "workspace-a".into()).unwrap();
    for _ in 0..3 { assert!(state.begin("cancelled".into(), "workspace-a".into()).is_err()); }
    state.pending.lock().unwrap().get_mut("cancelled").unwrap().1 = Instant::now()
        - std::time::Duration::from_secs(CANCELLATION_LIFETIME_SECONDS + 1);
    let operation = state.begin("cancelled".into(), "workspace-a".into()).unwrap();
    assert!(operation.check_cancelled().is_ok());
    assert!(state.pending.lock().unwrap().is_empty());
    drop(operation);
    assert!(state.active.lock().unwrap().is_empty());
}

#[test]
fn active_cancellation_preserves_owner_and_allows_rollback_progress() {
    let state = RefactorState::default();
    let operation = state.begin("active".into(), "workspace-a".into()).unwrap();
    assert!(state.begin("active".into(), "workspace-a".into()).is_err());
    assert!(state.request_cancel("active".into(), "workspace-b".into()).is_err());
    assert!(operation.check_cancelled().is_ok());
    state.request_cancel("active".into(), "workspace-a".into()).unwrap();
    assert!(operation.check_cancelled().is_err());
    for phase in ["applying", "rolling_back", "committed"] {
        let progress = BatchProgress { id: "batch".into(), label: "测试".into(), phase: phase.into(),
            completed: 1, total: 2, path: None };
        assert_eq!(operation.observe(&progress).is_err(), phase == "applying");
    }
    drop(operation);
    assert!(state.active.lock().unwrap().is_empty());
}

#[test]
fn worker_unwind_releases_registration_without_waiting_for_caller() {
    let state = RefactorState::default();
    let operation = state.begin("panic".into(), "workspace-a".into()).unwrap();
    let outcome = std::panic::catch_unwind(move || { let _operation = operation; panic!("模拟工作线程异常"); });
    assert!(outcome.is_err());
    assert!(state.active.lock().unwrap().is_empty());
    assert!(state.begin("panic".into(), "workspace-a".into()).is_ok());
}

#[test]
fn dropped_caller_does_not_unregister_a_running_worker() {
    let state = RefactorState::default();
    let operation = state.begin("worker".into(), "workspace-a".into()).unwrap();
    let (release, proceed) = std::sync::mpsc::channel();
    let (complete, completed) = std::sync::mpsc::channel();
    let worker = tauri::async_runtime::spawn_blocking(move || {
        proceed.recv_timeout(std::time::Duration::from_secs(5)).unwrap();
        let result = operation.check_cancelled();
        drop(operation);
        complete.send(result).unwrap();
    });
    drop(worker);
    assert!(state.active.lock().unwrap().contains_key("worker"));
    state.request_cancel("worker".into(), "workspace-a".into()).unwrap();
    release.send(()).unwrap();
    assert!(completed.recv_timeout(std::time::Duration::from_secs(5)).unwrap().is_err());
    assert!(state.active.lock().unwrap().is_empty());
}

#[test]
fn poisoned_registry_fails_closed_and_guard_still_releases_its_entry() {
    let state = RefactorState::default();
    let operation = state.begin("poison".into(), "workspace-a".into()).unwrap();
    let active = state.active.clone();
    assert!(std::thread::spawn(move || { let _lock = active.lock().unwrap(); panic!("模拟登记锁损坏"); }).join().is_err());
    assert!(state.begin("blocked".into(), "workspace-a".into()).is_err());
    assert!(state.request_cancel("poison".into(), "workspace-a".into()).is_err());
    drop(operation);
    assert!(state.active.lock().unwrap_err().into_inner().is_empty());
}

#[test]
fn invalid_ids_and_expired_pending_entries_do_not_consume_capacity() {
    let state = RefactorState::default();
    assert!(state.begin("../outside".into(), "workspace-a".into()).is_err());
    assert!(state.request_cancel("../outside".into(), "workspace-a".into()).is_err());
    state.pending.lock().unwrap().insert("expired".into(), ("workspace-a".into(), Instant::now()
        - std::time::Duration::from_secs(CANCELLATION_LIFETIME_SECONDS + 1)));
    state.request_cancel("fresh".into(), "workspace-a".into()).unwrap();
    assert_eq!(state.pending.lock().unwrap().len(), 1);
    assert!(state.pending.lock().unwrap().contains_key("fresh"));
}
