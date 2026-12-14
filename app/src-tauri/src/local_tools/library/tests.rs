use super::{assets, catalog::Catalog, daily, metrics, types::*};
use super::super::{contract::*, execution, files, session::{freeze, Operation, Role, Session}};
use crate::persistent_kv::PersistentKvStore;
use std::path::Path;
use std::sync::Arc;

pub(super) struct Fixture { pub temp: tempfile::TempDir, pub store: PersistentKvStore, pub entry: Registration }
pub(super) fn fixture() -> Fixture {
    let temp = tempfile::tempdir().unwrap();
    let control = Arc::new(Session::default());
    let mut data = control.data.lock().unwrap();
    for (role, name, text) in [
        (Role::Inputs, "a.csv", "sku,warehouse,quantity\n0007,A,3\n0010,A,0\n"),
        (Role::Inputs, "b.csv", "sku,warehouse,quantity\n0008,B,5\n"),
        (Role::Expected, "expected.csv", "sku,warehouse,quantity\n0007,A,3\n0010,A,0\n0008,B,5\n"),
        (Role::Holdout, "c.csv", "sku,warehouse,quantity\n0099,C,7\n"),
        (Role::HoldoutExpected, "ce.csv", "sku,warehouse,quantity\n0099,C,7\n"),
    ] {
        let path = temp.path().join(name);
        std::fs::write(&path, text).unwrap();
        data.selection.samples.entry(role).or_default().push(files::load(&path, MAX_FILE_BYTES).unwrap().source);
    }
    let root = temp.path().join("version"); std::fs::create_dir(&root).unwrap();
    data.selection.destination = Some(files::select_output(&root).unwrap());
    data.frozen = Some(freeze(&data, crate::local_tools::tests::contract()).unwrap());
    let candidate = hash(&json_bytes(data.frozen.as_ref().unwrap()).unwrap());
    let mut operation = Operation::begin(control.clone()).unwrap();
    let trial = execution::trial(&mut data, &candidate, &mut operation).unwrap();
    drop(operation);
    let mut operation = Operation::begin(control.clone()).unwrap();
    let version = execution::activate(&mut data, (&candidate, &trial.verification_id), &mut operation).unwrap();
    drop(data); drop(operation);
    let loaded = assets::load(Path::new(&version.manifest_path), &|| Ok(())).unwrap();
    let entry = loaded.registration();
    drop(loaded);
    let store = PersistentKvStore::from_app_data(&temp.path().join("app-data")).unwrap();
    Catalog(&store).register(&entry).unwrap();
    Fixture { temp, store, entry }
}
pub(super) fn batch(fixture: &Fixture, name: &str, text: &str) -> Selection {
    let path = fixture.temp.path().join(format!("{name}.csv")); std::fs::write(&path, text).unwrap();
    let root = fixture.temp.path().join(name); std::fs::create_dir(&root).unwrap();
    Selection { registration_id: Some(fixture.entry.id.clone()),
        inputs: vec![files::load(&path, MAX_FILE_BYTES).unwrap().source],
        destination: Some(files::select_output(&root).unwrap()), preflight: None }
}
pub(super) fn prepare(fixture: &Fixture, selection: &mut Selection) {
    let mut operation = Operation::begin(Arc::new(Session::default())).unwrap();
    selection.preflight = Some(daily::preflight(&Catalog(&fixture.store), selection, &mut operation).unwrap());
}
pub(super) fn run(fixture: &Fixture, selection: &mut Selection) -> RunView {
    let request = selection.preflight.as_ref().unwrap().id.clone();
    let mut operation = Operation::begin(Arc::new(Session::default())).unwrap();
    daily::execute(&Catalog(&fixture.store), selection,
        daily::RunRequest { preflight_id: &request, owner: "test-owner" }, &mut operation).unwrap()
}
pub(super) const NEW: &str = "sku,warehouse,quantity\n0005,D,0\n0088,D,12\n";

#[test]
fn three_new_batches_reuse_fixed_version_without_model_or_chat_and_survive_restart() {
    let fixture = fixture();
    let before = std::fs::read(fixture.temp.path().join("a.csv")).unwrap();
    let mut timing = Vec::new();
    for index in 0..3 {
        let mut selection = batch(&fixture, &format!("batch-{index}"), &NEW.replace("0088", &format!("008{index}")));
        let original = files::reload(&selection.inputs[0]).unwrap().bytes;
        prepare(&fixture, &mut selection); assert!(selection.preflight.as_ref().unwrap().passed);
        let view = run(&fixture, &mut selection);
        assert_eq!(view.record.status, RunStatus::Succeeded); assert_eq!(view.integrity, "verified");
        assert_eq!(view.record.counts.as_ref().unwrap().accepted, 2);
        assert_eq!(view.record.cost.model_requests, 0); assert_eq!(view.record.cost.input_tokens, 0);
        assert!(selection.preflight.is_none());
        assert_eq!(files::reload(&selection.inputs[0]).unwrap().bytes, original);
        assert_eq!(daily::inspect(&Catalog(&fixture.store), &view.record.id).unwrap().integrity, "verified");
        let output = std::fs::read(&view.record.artifacts[0].path).unwrap();
        assert!(String::from_utf8(output).unwrap().contains("0005,D,0"));
        timing.push(view.record.duration_ms);
    }
    let restarted = PersistentKvStore::from_app_data(&fixture.temp.path().join("app-data")).unwrap();
    let view = Catalog(&restarted).snapshot(None).unwrap();
    assert_eq!(view.tools.len(), 1); assert_eq!(view.runs.len(), 3); assert!(view.quarantined.is_empty());
    assert_eq!(std::fs::read(fixture.temp.path().join("a.csv")).unwrap(), before);
    println!("native fixture first/reuse ms={timing:?}; process tree={:?}; not a Tauri measurement", metrics::sample());
}

#[test]
fn preflight_explains_missing_extra_order_encoding_and_business_rule_failures_without_files() {
    let fixture = fixture();
    for (index, text) in ["sku,quantity\n0001,1\n", "sku,warehouse,quantity,other\n0001,A,1,x\n",
        "warehouse,sku,quantity\nA,0001,1\n", "sku,warehouse,quantity\n0001,A,\n",
        "sku,warehouse,quantity\n0001,A,1\n0001,A,2\n", "sku,warehouse,quantity\n=evil,A,1\n",
        "sku,warehouse,quantity\n\"unterminated,A,1\n"].iter().enumerate() {
        let mut selection = batch(&fixture, &format!("bad-{index}"), text); prepare(&fixture, &mut selection);
        assert!(!selection.preflight.as_ref().unwrap().passed); assert!(selection.preflight.as_ref().unwrap().error.is_some());
        assert_eq!(std::fs::read_dir(&selection.destination.as_ref().unwrap().path).unwrap().count(), 0);
        assert!(Catalog(&fixture.store).snapshot(None).unwrap().runs.is_empty());
        let mut operation = Operation::begin(Arc::new(Session::default())).unwrap();
        let request = selection.preflight.as_ref().unwrap().id.clone();
        assert!(daily::execute(&Catalog(&fixture.store), &mut selection,
            daily::RunRequest { preflight_id: &request, owner: "test" }, &mut operation).is_err());
    }
}

#[test]
fn changed_input_or_output_after_preflight_records_failure_without_overwriting() {
    let fixture = fixture();
    let mut selection = batch(&fixture, "changed-input", NEW); prepare(&fixture, &mut selection);
    std::fs::write(&selection.inputs[0].path, NEW.replace("12", "99")).unwrap();
    let view = run(&fixture, &mut selection); assert_eq!(view.record.status, RunStatus::Failed);
    assert!(view.record.artifacts.is_empty());
    let mut selection = batch(&fixture, "changed-output", NEW); prepare(&fixture, &mut selection);
    let existing = Path::new(&selection.destination.as_ref().unwrap().path).join("keep.txt");
    std::fs::write(&existing, "keep").unwrap();
    let view = run(&fixture, &mut selection); assert_eq!(view.record.status, RunStatus::Failed);
    assert_eq!(std::fs::read_to_string(existing).unwrap(), "keep");
    assert_eq!(Catalog(&fixture.store).snapshot(None).unwrap().runs.len(), 2);
}

#[test]
fn history_is_neutral_until_rechecked_and_tampering_or_missing_result_is_not_success() {
    let fixture = fixture(); let mut selection = batch(&fixture, "history", NEW);
    prepare(&fixture, &mut selection); let view = run(&fixture, &mut selection);
    assert_eq!(Catalog(&fixture.store).snapshot(None).unwrap().runs[0].integrity, "notChecked");
    std::fs::write(&view.record.artifacts[0].path, "modified").unwrap();
    let rechecked = daily::inspect(&Catalog(&fixture.store), &view.record.id).unwrap();
    assert_eq!(rechecked.integrity, "invalid"); assert!(rechecked.error.is_some());
    std::fs::remove_file(&view.record.artifacts[0].path).unwrap();
    assert_eq!(daily::inspect(&Catalog(&fixture.store), &view.record.id).unwrap().integrity, "invalid");
}

#[test]
fn cleanup_requires_current_scope_and_never_deletes_sources_assets_or_outputs() {
    let fixture = fixture(); let mut selection = batch(&fixture, "cleanup", NEW);
    prepare(&fixture, &mut selection); let run = run(&fixture, &mut selection);
    let snapshot = Catalog(&fixture.store).snapshot(None).unwrap();
    let mut request = Cleanup { scope: "run".into(), key: run.record.id.clone(), revision: snapshot.revision, confirmed: false };
    assert!(Catalog(&fixture.store).cleanup(&request).is_err());
    request.confirmed = true; request.revision = "stale".into(); assert!(Catalog(&fixture.store).cleanup(&request).is_err());
    request.revision = Catalog(&fixture.store).snapshot(None).unwrap().revision;
    Catalog(&fixture.store).cleanup(&request).unwrap();
    request.scope = "tool".into(); request.key = fixture.entry.id.clone();
    request.revision = Catalog(&fixture.store).snapshot(None).unwrap().revision;
    Catalog(&fixture.store).cleanup(&request).unwrap();
    assert!(Catalog(&fixture.store).snapshot(None).unwrap().tools.is_empty());
    for artifact in &run.record.artifacts { assert!(Path::new(&artifact.path).exists()); }
    assert!(Path::new(&fixture.entry.manifest.path).exists()); assert!(Path::new(&selection.inputs[0].path).exists());
}

#[test]
fn corrupted_entries_are_quarantined_without_discarding_good_records_and_root_reset_is_explicit() {
    let fixture = fixture();
    let mut document: serde_json::Value = serde_json::from_str(&fixture.store.get(CATALOG_KEY).unwrap().unwrap()).unwrap();
    document["runs"].as_array_mut().unwrap().push(serde_json::json!({"bad": "record"}));
    fixture.store.set(CATALOG_KEY, &document.to_string()).unwrap();
    let view = Catalog(&fixture.store).snapshot(None).unwrap(); assert_eq!(view.tools.len(), 1); assert_eq!(view.quarantined.len(), 1);
    assert!(Catalog(&fixture.store).registration(&fixture.entry.id).is_ok());
    Catalog(&fixture.store).cleanup(&Cleanup { scope: view.quarantined[0].scope.clone(), key: view.quarantined[0].key.clone(),
        revision: view.revision, confirmed: true }).unwrap();
    fixture.store.set(CATALOG_KEY, "broken JSON").unwrap();
    let view = Catalog(&fixture.store).snapshot(None).unwrap(); assert!(view.error.is_some());
    assert!(Catalog(&fixture.store).register(&fixture.entry).is_err());
    Catalog(&fixture.store).cleanup(&Cleanup { scope: "reset".into(), key: "catalog".into(), revision: view.revision, confirmed: true }).unwrap();
    assert!(fixture.store.get(CATALOG_KEY).unwrap().is_none()); assert!(Path::new(&fixture.entry.manifest.path).exists());
}

#[test]
fn restart_recovers_unsettled_runs_as_interrupted_and_active_run_is_not_relabelled() {
    let fixture = fixture(); let mut selection = batch(&fixture, "interrupted", NEW);
    prepare(&fixture, &mut selection); let mut record = run(&fixture, &mut selection).record;
    record.id = "interrupted-id".into(); record.status = RunStatus::Running; record.ended_at = None;
    record.artifacts.clear(); record.output_sha256 = None; record.owner = "alive-owner".into();
    Catalog(&fixture.store).append(&record).unwrap();
    let active = Catalog(&fixture.store).snapshot(Some("alive-owner")).unwrap();
    assert_eq!(active.runs[1].record.status, RunStatus::Running);
    let restarted = Catalog(&fixture.store).snapshot(None).unwrap();
    assert_eq!(restarted.runs[1].record.status, RunStatus::Interrupted);
    assert!(restarted.runs[1].record.artifacts.is_empty());
    assert_eq!(restarted.runs[0].record.status, RunStatus::Succeeded);
}
