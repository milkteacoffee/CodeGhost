use super::*;
use std::{fs, io::Cursor};

#[test]
fn skills_readonly_bridge_lists_then_reads_without_writes_or_path_escape() {
    let root = tempfile::tempdir().unwrap();
    let outside = tempfile::tempdir().unwrap();
    let skill = root.path().join(".agents/skills/fixture-skill");
    fs::create_dir_all(skill.join("references")).unwrap();
    let document = "---\nname: fixture-skill\ndescription: fixture metadata\n---\n\nfixture body";
    fs::write(skill.join("SKILL.md"), document).unwrap();
    fs::write(skill.join("references/check.md"), "fixture resource").unwrap();
    let list = call(root.path(), json!({"command":"list_project_skills","args":{"workspacePath":root.path()}}), false).unwrap();
    assert_eq!(list.as_array().unwrap().len(), 1);
    assert_eq!(list[0]["name"], "fixture-skill");
    assert!(!list.to_string().contains("fixture body"));
    let read = call(root.path(), json!({"command":"read_project_skill","args":{"workspacePath":root.path(),"name":"fixture-skill"}}), false).unwrap();
    assert_eq!(read, document);
    let resource = call(root.path(), json!({"command":"read_skill_resource","args":{"workspacePath":root.path(),"name":"fixture-skill","resource":"references/check.md"}}), false).unwrap();
    assert_eq!(resource, "fixture resource");
    for request in [
        json!({"command":"list_project_skills","args":{"workspacePath":outside.path()}}),
        json!({"command":"read_project_skill","args":{"workspacePath":root.path(),"name":"../escape"}}),
        json!({"command":"read_skill_resource","args":{"workspacePath":root.path(),"name":"fixture-skill","resource":"../../private"}}),
        json!({"command":"list_project_skills","args":{"workspacePath":root.path(),"allowWrite":true}})
    ] { assert!(call(root.path(), request, false).is_err()); }
    assert_eq!(fs::read_to_string(skill.join("SKILL.md")).unwrap(), document);
    assert_eq!(fs::read_dir(outside.path()).unwrap().count(), 0);
}

fn call(root: &Path, request: Value, writable: bool) -> Result<Value, String> {
    let mut args = vec!["--workspace".into(), root.to_string_lossy().into_owned()];
    if writable { args.push("--allow-write".into()); }
    cli_request(&args, Cursor::new(request.to_string()))
}

#[test]
fn task_safety_cli_preserves_direct_snapshots_and_read_only_verification() {
    let root = tempfile::tempdir().unwrap();
    fs::write(root.path().join("binary.bin"), [0, 255, 128]).unwrap();
    let snapshot = call(root.path(), json!({"command":"capture_task_snapshot", "args":{
        "workspacePath":root.path(),"paths":["binary.bin","absent"]}}), false).unwrap();
    assert_eq!(snapshot["files"][1]["fingerprint"], "missing");
    assert!(snapshot.get("success").is_none());
    assert_eq!(snapshot["files"][0]["fingerprint"],
        format!("sha256:{:x}", <sha2::Sha256 as sha2::Digest>::digest([0, 255, 128])));
    let verify = json!({"command":"verify_task_snapshot", "args":{
        "workspacePath":root.path(),"snapshot":snapshot}});
    assert_eq!(call(root.path(), verify.clone(), false).unwrap(), Value::Null);
    fs::write(root.path().join("binary.bin"), [1, 255, 128]).unwrap();
    assert!(call(root.path(), verify, false).is_err());
}

#[test]
fn task_safety_cli_requires_separate_host_write_permission_and_same_root() {
    let root = tempfile::tempdir().unwrap();
    let outside = tempfile::tempdir().unwrap();
    let snapshot = call(root.path(), json!({"command":"capture_task_snapshot", "args":{
        "workspacePath":root.path(),"paths":["new.txt"]}}), false).unwrap();
    let edit = json!({"command":"guarded_task_edit", "args":{"workspacePath":root.path(),
        "snapshot":snapshot,"allowedPaths":["new.txt"],"tool":"write_file",
        "arguments":{"path":"new.txt","content":"approved"}}});
    assert!(call(root.path(), edit.clone(), false).is_err());
    assert!(!root.path().join("new.txt").exists());
    let mut elevated = edit.clone();
    elevated["args"]["allowWrite"] = json!(true);
    assert!(call(root.path(), elevated, true).is_err());
    let mut escaped = edit.clone();
    escaped["args"]["workspacePath"] = json!(outside.path());
    assert!(call(root.path(), escaped, true).is_err());
    let updated = call(root.path(), edit, true).unwrap();
    assert_ne!(updated["files"][0]["fingerprint"], "missing");
    assert_eq!(fs::read_to_string(root.path().join("new.txt")).unwrap(), "approved");
    assert!(!outside.path().join("new.txt").exists());
}

#[test]
fn task_safety_cli_rejects_protocol_ambiguity_and_oversized_requests() {
    let root = tempfile::tempdir().unwrap();
    for request in [Value::Null, json!({"command":"write_file","args":{}}),
        json!({"command":"capture_task_snapshot","args":{"workspacePath":root.path(),"paths":[]},"extra":true}),
        json!({"command":"capture_task_snapshot","args":{"workspacePath":root.path(),"paths":[],"extra":true}}),
        json!({"command":"capture_task_snapshot","args":{"workspacePath":root.path(),"paths":["../private"]}})] {
        assert!(call(root.path(), request, true).is_err());
    }
    for args in [vec![], vec!["--workspace".into()], vec!["--workspace".into(),"relative".into()],
        vec!["--workspace".into(),root.path().to_string_lossy().into_owned(),"--allow-write".into(),"extra".into()]] {
        assert!(cli_request(&args, Cursor::new("{}")).is_err());
    }
    let args = vec!["--workspace".into(),root.path().to_string_lossy().into_owned()];
    assert!(cli_request(&args, Cursor::new(vec![b' '; MAX_REQUEST_BYTES + 1])).is_err());
    assert!(cli_request(&args, Cursor::new("{invalid}")).is_err());
}
