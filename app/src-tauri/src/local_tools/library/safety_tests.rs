use super::{assets, catalog::Catalog, daily, tests::*, types::*};
use super::super::{files, session::{Operation, Session}};
use std::path::Path;
use std::sync::Arc;
use super::super::contract::*;

#[test]
fn cancelled_daily_run_is_durable_and_cannot_reuse_consumed_confirmation() {
    let fixture = fixture(); let mut selection = batch(&fixture, "cancelled", NEW); prepare(&fixture, &mut selection);
    let request = selection.preflight.as_ref().unwrap().id.clone();
    let control = Arc::new(Session::default()); let mut operation = Operation::begin(control.clone()).unwrap();
    assert!(control.cancel().unwrap());
    let view = daily::execute(&Catalog(&fixture.store), &mut selection,
        daily::RunRequest { preflight_id: &request, owner: "cancel" }, &mut operation).unwrap();
    assert_eq!(view.record.status, RunStatus::Cancelled); assert!(view.record.artifacts.is_empty());
    assert!(selection.preflight.is_none()); assert_eq!(std::fs::read_dir(&view.record.destination.path).unwrap().count(), 0);
    assert_eq!(Catalog(&fixture.store).snapshot(None).unwrap().runs[0].record.status, RunStatus::Cancelled);
}

#[test]
fn serial_gate_and_operation_guards_refuse_concurrent_or_double_execution() {
    let runtime = super::Runtime::default(); let guard = super::gate(&runtime).unwrap();
    assert!(super::gate(&runtime).is_err()); drop(guard); assert!(super::gate(&runtime).is_ok());
    let control = Arc::new(Session::default()); let operation = Operation::begin(control.clone()).unwrap();
    assert!(Operation::begin(control.clone()).is_err()); drop(operation); assert!(Operation::begin(control).is_ok());
    { let active = super::Active::begin(&runtime).unwrap(); assert_eq!(*runtime.active.lock().unwrap(), Some(active.id.clone())); }
    assert!(runtime.active.lock().unwrap().is_none());
}

#[test]
fn tampered_or_cross_root_version_assets_are_rejected_before_execution() {
    let fixture = fixture();
    let manifest = std::fs::read(&fixture.entry.manifest.path).unwrap();
    let mut value: serde_json::Value = serde_json::from_slice(&manifest).unwrap();
    value["artifacts"][0]["path"] = serde_json::json!(fixture.temp.path().join("outside.json"));
    std::fs::write(&fixture.entry.manifest.path, value.to_string()).unwrap();
    assert!(assets::load(Path::new(&fixture.entry.manifest.path), &|| Ok(())).err().unwrap().contains("越界"));
    assert!(Catalog(&fixture.store).snapshot(None).unwrap().tools[0].error.is_some());
    std::fs::write(&fixture.entry.manifest.path, manifest).unwrap();
    assert!(assets::registered(&fixture.entry, &|| Ok(())).is_ok());
    let mut value: serde_json::Value = serde_json::from_slice(&std::fs::read(&fixture.entry.manifest.path).unwrap()).unwrap();
    value["version"] = serde_json::json!(99);
    std::fs::write(&fixture.entry.manifest.path, value.to_string()).unwrap();
    assert!(assets::registered(&fixture.entry, &|| Ok(())).is_err());
}

#[test]
fn partial_writes_are_owned_readback_verified_and_rolled_back_on_cancel_or_error() {
    let fixture = fixture(); let selection = batch(&fixture, "partial", NEW);
    let root = files::output_root(selection.destination.as_ref().unwrap()).unwrap();
    {
        let mut writer = files::Writer::new(&root); writer.write("first.csv", b"data").unwrap(); writer.verify().unwrap();
        writer.artifacts[0].sha256 = "bad".into(); assert!(writer.verify().is_err());
    }
    assert_eq!(std::fs::read_dir(&root.destination.path).unwrap().count(), 0);
    let control = Arc::new(Session::default()); let mut operation = Operation::begin(control.clone()).unwrap();
    let mut writer = files::Writer::new(&root); writer.write("partial.csv", b"data").unwrap(); control.cancel().unwrap();
    assert!(operation.commit(|| { writer.commit(); Ok(()) }).is_err());
    assert_eq!(std::fs::read_dir(&root.destination.path).unwrap().count(), 0);
    assert!(files::reload(&selection.inputs[0]).is_ok());
}

#[test]
fn duplicate_and_malformed_metadata_fail_closed_and_unknown_cost_is_not_zeroed() {
    let fixture = fixture(); let mut selection = batch(&fixture, "bad-metadata", NEW);
    prepare(&fixture, &mut selection); let record = run(&fixture, &mut selection).record;
    let mut value = serde_json::to_value(&record).unwrap(); value["cost"]["modelRequests"] = serde_json::json!(1);
    let mut document: serde_json::Value = serde_json::from_str(&fixture.store.get(CATALOG_KEY).unwrap().unwrap()).unwrap();
    document["runs"].as_array_mut().unwrap().push(value);
    let duplicate = document["tools"][0].clone(); document["tools"].as_array_mut().unwrap().push(duplicate);
    fixture.store.set(CATALOG_KEY, &document.to_string()).unwrap();
    let view = Catalog(&fixture.store).snapshot(None).unwrap(); assert!(view.tools.is_empty());
    assert!(view.quarantined.iter().map(|entry| entry.count).sum::<usize>() >= 3);
    assert!(Catalog(&fixture.store).registration(&fixture.entry.id).is_err());
}

#[test]
fn metadata_limits_refuse_more_runs_without_silently_evicting_old_results() {
    let fixture = fixture(); let mut selection = batch(&fixture, "many-runs", NEW);
    prepare(&fixture, &mut selection); let record = run(&fixture, &mut selection).record;
    let mut document: serde_json::Value = serde_json::from_str(&fixture.store.get(CATALOG_KEY).unwrap().unwrap()).unwrap();
    let runs = document["runs"].as_array_mut().unwrap();
    for index in 1..MAX_RUNS {
        let mut copy = record.clone(); copy.id = format!("old-{index}"); runs.push(serde_json::to_value(copy).unwrap());
    }
    fixture.store.set(CATALOG_KEY, &document.to_string()).unwrap();
    let previous = fixture.store.get(CATALOG_KEY).unwrap();
    let mut selection = batch(&fixture, "over-limit", NEW); prepare(&fixture, &mut selection);
    let request = selection.preflight.as_ref().unwrap().id.clone();
    let mut operation = Operation::begin(Arc::new(Session::default())).unwrap();
    assert!(daily::execute(&Catalog(&fixture.store), &mut selection,
        daily::RunRequest { preflight_id: &request, owner: "full" }, &mut operation).is_err());
    assert_eq!(fixture.store.get(CATALOG_KEY).unwrap(), previous);
    assert_eq!(std::fs::read_dir(&selection.destination.as_ref().unwrap().path).unwrap().count(), 0);
    assert_eq!(Catalog(&fixture.store).snapshot(None).unwrap().runs.len(), MAX_RUNS);
}

#[test]
fn expiry_or_catalog_write_failure_cannot_leave_a_success_or_partial_result() {
    let fixture = fixture(); let mut selection = batch(&fixture, "expired", NEW); prepare(&fixture, &mut selection);
    let mut operation = Operation::begin(Arc::new(Session::default())).unwrap(); operation.expire();
    let request = selection.preflight.as_ref().unwrap().id.clone();
    let result = daily::execute(&Catalog(&fixture.store), &mut selection,
        daily::RunRequest { preflight_id: &request, owner: "expired" }, &mut operation).unwrap();
    assert_eq!(result.record.status, RunStatus::Failed); assert!(result.record.error.as_ref().unwrap().contains("10 秒"));
    assert!(result.record.artifacts.is_empty());
    let mut selection = batch(&fixture, "store-unavailable", NEW); prepare(&fixture, &mut selection);
    let catalog_directory = fixture.temp.path().join("app-data/persistent-kv");
    std::fs::rename(&catalog_directory, fixture.temp.path().join("saved-kv")).unwrap();
    std::fs::write(&catalog_directory, "not a directory").unwrap();
    let mut operation = Operation::begin(Arc::new(Session::default())).unwrap();
    let request = selection.preflight.as_ref().unwrap().id.clone();
    assert!(daily::execute(&Catalog(&fixture.store), &mut selection,
        daily::RunRequest { preflight_id: &request, owner: "write-failure" }, &mut operation).is_err());
    assert_eq!(std::fs::read_dir(&selection.destination.as_ref().unwrap().path).unwrap().count(), 0);
}

#[test]
fn rehashed_changed_samples_still_require_real_reverification_and_cannot_change_answers() {
    let fixture = fixture();
    let mut manifest: serde_json::Value = serde_json::from_slice(&std::fs::read(&fixture.entry.manifest.path).unwrap()).unwrap();
    let artifact = manifest["artifacts"].as_array_mut().unwrap().iter_mut().find(|item|
        item["path"].as_str().unwrap().ends_with(".expected.csv")).unwrap();
    let path = artifact["path"].as_str().unwrap().to_string();
    let changed = b"sku,warehouse,quantity\nBAD,A,999\n";
    std::fs::write(&path, changed).unwrap(); artifact["sha256"] = serde_json::json!(hash(changed)); artifact["bytes"] = serde_json::json!(changed.len());
    std::fs::write(&fixture.entry.manifest.path, manifest.to_string()).unwrap();
    assert!(assets::load(Path::new(&fixture.entry.manifest.path), &|| Ok(())).is_err());
    assert_eq!(std::fs::read(&path).unwrap(), changed);
}

#[test]
fn invalid_running_quarantine_can_be_explicitly_cleared_and_stale_cleanup_is_rejected() {
    let fixture = fixture();
    let mut document: serde_json::Value = serde_json::from_str(&fixture.store.get(CATALOG_KEY).unwrap().unwrap()).unwrap();
    document["runs"] = serde_json::json!([{"id":"broken","status":"running"}]);
    fixture.store.set(CATALOG_KEY, &document.to_string()).unwrap();
    let view = Catalog(&fixture.store).snapshot(None).unwrap();
    let request = Cleanup { scope: view.quarantined[0].scope.clone(), key: view.quarantined[0].key.clone(), revision: view.revision, confirmed: true };
    Catalog(&fixture.store).cleanup(&request).unwrap(); assert!(Catalog(&fixture.store).cleanup(&request).is_err());
    assert!(Catalog(&fixture.store).snapshot(None).unwrap().quarantined.is_empty());
}

#[test]
fn overflowing_counts_and_unsupported_catalog_version_are_isolated_not_panics_or_success() {
    let fixture = fixture(); let mut selection = batch(&fixture, "overflow-counts", NEW);
    prepare(&fixture, &mut selection); let mut record = run(&fixture, &mut selection).record;
    record.counts.as_mut().unwrap().accepted = usize::MAX;
    record.counts.as_mut().unwrap().rejected = 1;
    assert!(record.validate().is_err());
    let mut document: serde_json::Value = serde_json::from_str(&fixture.store.get(CATALOG_KEY).unwrap().unwrap()).unwrap();
    document["runs"][0] = serde_json::to_value(&record).unwrap();
    fixture.store.set(CATALOG_KEY, &document.to_string()).unwrap();
    let view = Catalog(&fixture.store).snapshot(None).unwrap(); assert!(view.runs.is_empty()); assert_eq!(view.tools.len(), 1);
    document["schemaVersion"] = serde_json::json!(2); fixture.store.set(CATALOG_KEY, &document.to_string()).unwrap();
    assert!(Catalog(&fixture.store).snapshot(None).unwrap().error.is_some());
}

#[test]
fn registration_capacity_does_not_auto_evict_existing_tools_or_read_unselected_files() {
    let fixture = fixture();
    for index in 1..MAX_TOOLS {
        let mut entry = fixture.entry.clone(); entry.id = format!("{index:064x}"); entry.manifest.sha256 = entry.id.clone();
        Catalog(&fixture.store).register(&entry).unwrap();
    }
    let before = fixture.store.get(CATALOG_KEY).unwrap();
    let mut extra = fixture.entry.clone(); extra.id = format!("{:064x}", MAX_TOOLS); extra.manifest.sha256 = extra.id.clone();
    assert!(Catalog(&fixture.store).register(&extra).is_err()); assert_eq!(fixture.store.get(CATALOG_KEY).unwrap(), before);
    assert_eq!(Catalog(&fixture.store).snapshot(None).unwrap().tools.len(), MAX_TOOLS);
    assert!(Catalog(&fixture.store).register(&fixture.entry).is_err());
}
