use super::*;
use serde_json::{json, Value};
use std::{fs, path::PathBuf};

fn content() -> Value {
    let mut total = serde_json::Map::new();
    for key in ["activities", "succeeded", "failed", "cancelled", "stopped", "running", "failures", "stopRequests", "ruleEdits",
        "versionSwitches", "observedMs", "unknownDurations", "humanMinutes", "helpMinutes", "unknownHuman", "unknownHelp",
        "correct", "incorrect", "unreviewed", "independentCorrectReuses", "modelRequests", "unknownAttempts", "actualCny",
        "estimatedCny", "unknownComponents", "estimatedComponents"] { total.insert(key.into(), json!(0)); }
    let period = json!({"from":0,"to":1000});
    json!({"format":"codeghost-local-tool-measurements","schemaVersion":1,"exportedAt":1000,
        "period":period,"scope":"local-instrumented-only","researchStatus":"not_run","notice":types::NOTICE,
        "journal":{"schemaVersion":1,"events":[{"kind":"start","id":"event-1","activityId":"activity-1","at":1,
            "phase":"reuse","sessionId":"session-1","toolId":"tool-1","registrationId":"registration-1","version":1}]},
        "summary":{"period":period,"phases":{"creation":total,"reuse":total,"maintenance":total},"total":total,
            "perCorrectReuse":{"status":"noSuccess","knownCny":null}}})
}
struct Fixture(PathBuf);
impl Fixture {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!("codeghost-y-export-{}", crate::local_tools::session::new_id()));
        fs::create_dir(&path).unwrap(); Self(path)
    }
}
impl Drop for Fixture { fn drop(&mut self) { fs::remove_dir_all(&self.0).unwrap(); } }
#[test]
fn exports_only_confirmed_content_and_verifies_hash_without_overwriting() {
    let fixture = Fixture::new(); let text = content().to_string();
    let destination = files::select_output(&fixture.0).unwrap();
    let mut operation = Operation::begin(Arc::new(Session::default())).unwrap();
    let artifact = write(&destination, &text, &mut operation).unwrap();
    assert_eq!(fs::read_to_string(&artifact.path).unwrap(), text);
    assert_eq!(artifact.sha256, crate::local_tools::contract::hash(text.as_bytes()));
    let mut second = Operation::begin(Arc::new(Session::default())).unwrap();
    assert!(write(&destination, &text, &mut second).is_err());
    assert_eq!(fs::read_to_string(&artifact.path).unwrap(), text);
}
#[test]
fn cancelled_export_keeps_directory_empty() {
    let fixture = Fixture::new(); let control = Arc::new(Session::default());
    let mut operation = Operation::begin(control.clone()).unwrap(); control.cancel().unwrap();
    assert!(write(&files::select_output(&fixture.0).unwrap(), &content().to_string(), &mut operation).is_err());
    assert_eq!(fs::read_dir(&fixture.0).unwrap().count(), 0);
}
#[test]
fn rejects_paths_bodies_unknown_fields_and_invalid_summary_without_writes() {
    let mut variants = Vec::new();
    let mut value = content(); value["journal"]["events"][0]["toolId"] = json!("D:/private/client.csv"); variants.push(value);
    let mut value = content(); value["journal"]["events"][0]["body"] = json!("PRIVATE"); variants.push(value);
    let mut value = content(); value["summary"]["total"]["humanMinutes"] = json!(-1); variants.push(value);
    let mut value = content(); value["summary"]["total"]["correct"] = json!(1); variants.push(value);
    let mut value = content(); value["summary"]["perCorrectReuse"]["knownCny"] = json!(0); variants.push(value);
    let mut value = content(); value["period"]["to"] = json!(0); variants.push(value);
    let mut value = content(); value["researchStatus"] = json!("passed"); variants.push(value);
    let mut value = content(); value["notice"] = json!("D:/SECRET"); variants.push(value);
    let mut value = content(); value["journal"]["events"][0]["kind"] = json!("runScript"); variants.push(value);
    let mut value = content(); value["journal"]["events"][0]["phase"] = json!("SECRET"); variants.push(value);
    for value in variants { assert!(types::validate(&value.to_string()).is_err(), "{value}"); }
    assert!(types::validate(&"x".repeat(types::MAX_EXPORT + 1)).is_err());
    assert!(types::validate("not-json").is_err());
}
#[test]
fn validates_each_exported_event_kind() {
    let mut value = content();
    value["journal"]["events"] = json!([
        {"id":"event-2","activityId":"activity-1","at":2,"kind":"finish","toolId":"tool-1","registrationId":null,
            "version":1,"status":"cancelled","durationMs":1,"sourceId":null},
        {"id":"event-3","activityId":"activity-1","at":3,"kind":"close","durationMs":2},
        {"id":"event-4","activityId":"activity-1","at":3,"kind":"action","action":"versionSwitch","sourceId":"source-1","fromId":"registration-1","toId":"registration-2"},
        {"id":"event-5","activityId":"activity-1","at":4,"kind":"modelAttempt"},
        {"id":"event-6","activityId":"activity-1","at":5,"kind":"request","attemptId":"event-5","requestId":"request-1",
            "outcome":"failure","durationMs":1,"inputTokens":null,"outputTokens":null,"estimatedCny":null,"usageSource":"unknown"},
        {"id":"event-7","activityId":"activity-1","at":6,"kind":"annotation","supersedes":null,"correctness":"incorrect","independence":"takeover",
            "humanMinutes":1.5,"helpMinutes":0,"source":"observerRecord","actorCode":"actor-1","referenceCode":"reference-1",
            "modelCny":0,"modelBasis":"invoice","otherCny":null,"otherBasis":"unknown"}]);
    assert!(types::validate(&value.to_string()).is_ok());
}
