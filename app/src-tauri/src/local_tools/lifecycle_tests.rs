use super::{contract::*, execution, files, preview, session::*, tests::contract};
use std::sync::Arc;

struct Fixture { _temp: tempfile::TempDir, session: Arc<Session> }

fn fixture(expected: &str) -> Fixture {
    let temp = tempfile::tempdir().unwrap();
    let session = Arc::new(Session::default());
    let mut data = session.data.lock().unwrap();
    for (role, name, text) in [
        (Role::Inputs, "a.csv", "sku,warehouse,quantity\n0007,A,3\n0010,A,0\n"),
        (Role::Inputs, "b.csv", "sku,warehouse,quantity\n0008,B,5\n"),
        (Role::Expected, "expected.csv", expected),
        (Role::Holdout, "c.csv", "sku,warehouse,quantity\n0099,HOLDOUT_ONLY,7\n"),
        (Role::HoldoutExpected, "holdout-expected.csv", "sku,warehouse,quantity\n0099,HOLDOUT_ONLY,7\n"),
    ] {
        let path = temp.path().join(name); std::fs::write(&path, text).unwrap();
        data.selection.samples.entry(role).or_default().push(files::load(&path, MAX_FILE_BYTES).unwrap().source);
    }
    let output = temp.path().join("new-output"); std::fs::create_dir(&output).unwrap();
    data.selection.destination = Some(files::select_output(&output).unwrap());
    let frozen = freeze(&data, contract()).unwrap(); data.frozen = Some(frozen);
    drop(data);
    Fixture { _temp: temp, session }
}

const EXPECTED: &str = "sku,warehouse,quantity\n0007,A,3\n0010,A,0\n0008,B,5\n";
fn candidate(data: &Data) -> String { hash(&json_bytes(data.frozen.as_ref().unwrap()).unwrap()) }
fn trial(fixture: &Fixture) -> execution::Trial {
    let mut operation = Operation::begin(fixture.session.clone()).unwrap();
    let mut data = fixture.session.data.lock().unwrap();
    let candidate = candidate(&data);
    execution::trial(&mut data, &candidate, &mut operation).unwrap()
}

#[test]
fn full_local_tool_lifecycle_creates_readable_assets_without_touching_sources() {
    let fixture = fixture(EXPECTED); let result = trial(&fixture);
    assert!(result.passed); assert_eq!(result.training.counts.accepted, 3); assert_eq!(result.holdout.counts.accepted, 1);
    let mut operation = Operation::begin(fixture.session.clone()).unwrap();
    let mut data = fixture.session.data.lock().unwrap();
    let activation = execution::activate(&mut data, (&result.candidate_id, &result.verification_id), &mut operation).unwrap();
    assert_eq!(activation.version, 1); assert!(std::path::Path::new(&activation.manifest_path).exists());
    assert!(activation.artifacts.iter().any(|item| item.path.ends_with(".contract.json")));
    assert!(activation.artifacts.iter().any(|item| item.path.ends_with(".expected.csv")));
    for source in data.selection.samples.values().flatten() { assert!(files::reload(source).is_ok()); }
    assert!(freeze(&data, contract()).is_err());
    assert!(data.activated.is_some());
}

#[test]
fn preview_never_contains_heldout_or_local_paths_and_does_not_send_anything() {
    let fixture = fixture(EXPECTED); let operation = Operation::begin(fixture.session.clone()).unwrap();
    let data = fixture.session.data.lock().unwrap();
    let result = preview::preview(&data.selection, Delimiter::Comma, &operation).unwrap();
    let json = String::from_utf8(json_bytes(&result).unwrap()).unwrap();
    assert!(!json.contains("HOLDOUT_ONLY")); assert!(!json.contains(&fixture._temp.path().to_string_lossy().to_string()));
    assert!(json.contains("0007")); assert!(json.contains("0008")); assert_eq!(result.inputs[0].total_rows, 2);
}

#[test]
fn wrong_expected_and_wrong_verification_cannot_activate_or_rewrite_answers() {
    let fixture = fixture("sku,warehouse,quantity\n7,A,3\n"); let result = trial(&fixture);
    assert!(!result.passed); assert!(result.training.difference_count > 0);
    let mut operation = Operation::begin(fixture.session.clone()).unwrap(); let mut data = fixture.session.data.lock().unwrap();
    assert!(execution::activate(&mut data, (&result.candidate_id, &result.verification_id), &mut operation).is_err());
    assert!(data.activated.is_none());
    let source = &data.selection.samples[&Role::Expected][0]; assert!(files::reload(source).is_ok());
    drop(data); drop(operation);
    let fixture = super::lifecycle_tests::fixture(EXPECTED); let result = trial(&fixture);
    let mut operation = Operation::begin(fixture.session.clone()).unwrap(); let mut data = fixture.session.data.lock().unwrap();
    assert!(execution::activate(&mut data, (&result.candidate_id, "forged"), &mut operation).is_err());
    assert!(data.activated.is_none());
}

#[test]
fn edited_contract_sources_and_trial_artifacts_invalidate_prior_success() {
    for change in ["contract", "source", "artifact", "directory"] {
        let fixture = fixture(EXPECTED); let result = trial(&fixture);
        let mut data = fixture.session.data.lock().unwrap();
        match change {
            "contract" => data.frozen.as_mut().unwrap().contract.name = "不同候选".into(),
            "source" => { std::fs::write(&data.selection.samples[&Role::Inputs][0].path, "changed").unwrap(); }
            "artifact" => { std::fs::write(&result.artifacts[0].path, "changed").unwrap(); }
            "directory" => { data.selection.destination.as_mut().unwrap().identity = "different".into(); }
            _ => unreachable!(),
        }
        let mut operation = Operation::begin(fixture.session.clone()).unwrap();
        assert!(execution::activate(&mut data, (&result.candidate_id, &result.verification_id), &mut operation).is_err(), "{change}");
        assert!(data.activated.is_none()); assert!(data.trial.is_none());
    }
}

#[test]
fn cancellation_failure_and_session_disposal_never_mark_active_or_publish_partial_files() {
    let fixture = fixture(EXPECTED);
    let mut operation = Operation::begin(fixture.session.clone()).unwrap(); fixture.session.cancel().unwrap();
    let mut data = fixture.session.data.lock().unwrap(); let candidate = candidate(&data);
    assert!(execution::trial(&mut data, &candidate, &mut operation).is_err());
    assert!(data.activated.is_none()); assert!(data.trial.is_none());
    assert_eq!(std::fs::read_dir(&data.selection.destination.as_ref().unwrap().path).unwrap().count(), 0);
    drop(data); drop(operation);
    let state = LocalToolState::default(); let id = state.begin().unwrap(); let session = state.session(&id).unwrap();
    let operation = Operation::begin(session).unwrap(); state.close(&id).unwrap();
    assert!(operation.check().is_err()); assert!(state.session(&id).is_err());
}

#[test]
fn independent_samples_required_and_trial_limits_are_enforced() {
    let fixture = fixture(EXPECTED); let mut data = fixture.session.data.lock().unwrap();
    let inputs = data.selection.samples[&Role::Inputs].clone();
    data.selection.samples.insert(Role::Holdout, inputs);
    assert!(freeze(&data, contract()).is_err());
    drop(data);
    let fixture = super::lifecycle_tests::fixture(EXPECTED); let mut data = fixture.session.data.lock().unwrap();
    data.trials = execution::MAX_TRIALS; let candidate = candidate(&data);
    let mut operation = Operation::begin(fixture.session.clone()).unwrap();
    assert!(execution::trial(&mut data, &candidate, &mut operation).is_err());
    assert!(data.activated.is_none());
}

#[test]
fn timeout_and_busy_operations_cannot_publish_success() {
    let fixture = fixture(EXPECTED);
    let mut operation = Operation::begin(fixture.session.clone()).unwrap();
    assert!(Operation::begin(fixture.session.clone()).is_err());
    operation.expire();
    let mut data = fixture.session.data.lock().unwrap();
    let candidate = candidate(&data);
    assert!(execution::trial(&mut data, &candidate, &mut operation).unwrap_err().contains("10 秒"));
    assert!(data.trial.is_none());
    assert!(data.activated.is_none());
    assert_eq!(std::fs::read_dir(&data.selection.destination.as_ref().unwrap().path).unwrap().count(), 0);
}
