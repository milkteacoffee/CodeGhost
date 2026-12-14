use super::*;
use std::fs;

struct Fixture {
    directory: tempfile::TempDir,
    workspace: WorkspaceState,
    store: PersistentKvStore,
    leases: leases::Leases,
    resources: crate::system_resources::ResourceState,
}

impl Fixture {
    fn new() -> Self {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("workspace");
        fs::create_dir(&root).unwrap();
        fs::write(root.join("source.txt"), "before").unwrap();
        let data = directory.path().join("data");
        Self { directory, workspace: WorkspaceState::new(root),
            store: PersistentKvStore::from_app_data(&data).unwrap(),
            leases: leases::Leases::new(&data),
            resources: crate::system_resources::ResourceState::default() }
    }

    fn root(&self) -> std::path::PathBuf { self.directory.path().join("workspace") }

    fn call(&self, command: &str, mut args: Value, writable: bool) -> Result<Value, String> {
        if writable && crate::file_intent::protected(command) {
            args["fileTicket"]=json!(crate::file_intent::issue(&self.workspace,command,&args)?);
        }
        dispatch(&self.store, Some(&self.workspace), &self.leases, writable, None, &self.resources,
            command, &args.to_string())
    }

    fn capture(&self) -> Value {
        self.call("capture_task_snapshot", json!({"workspacePath": self.root(),
            "paths": ["source.txt", "new.bin"]}), false).unwrap()
    }

    fn edit(&self, snapshot: &Value, tool: &str, arguments: Value) -> Value {
        json!({"workspacePath": self.root(), "snapshot": snapshot, "allowedPaths": ["source.txt", "new.bin"],
            "tool": tool, "arguments": arguments})
    }
}

#[test]
fn plan_safety_runtime_writes_replaces_binary_deletes_and_verifies() {
    let fixture = Fixture::new();
    let original = fixture.capture();
    let written = fixture.call("guarded_task_edit", fixture.edit(&original, "write_file",
        json!({"path":"source.txt","content":"changed"})), true).unwrap();
    assert_ne!(original["files"][0]["fingerprint"], written["files"][0]["fingerprint"]);
    assert_eq!(fs::read_to_string(fixture.root().join("source.txt")).unwrap(), "changed");
    let replaced = fixture.call("guarded_task_edit", fixture.edit(&written, "replace_text",
        json!({"path":"source.txt","old_text":"changed","new_text":"final"})), true).unwrap();
    let binary = fixture.call("guarded_task_edit", fixture.edit(&replaced, "write_binary_file",
        json!({"path":"new.bin","content_base64":"AP+A"})), true).unwrap();
    assert_eq!(fs::read(fixture.root().join("new.bin")).unwrap(), [0, 255, 128]);
    let deleted = fixture.call("guarded_task_edit", fixture.edit(&binary, "delete_file",
        json!({"path":"new.bin"})), true).unwrap();
    assert_eq!(deleted["files"][1]["fingerprint"], "missing");
    assert_eq!(fixture.call("verify_task_snapshot", json!({"workspacePath":fixture.root(),
        "snapshot":deleted}), false).unwrap(), Value::Null);
    assert_eq!(fs::read_to_string(fixture.root().join("source.txt")).unwrap(), "final");
    assert!(!fixture.root().join("new.bin").exists());
}

#[test]
fn plan_safety_runtime_readonly_and_authority_cannot_be_elevated_by_arguments() {
    let fixture = Fixture::new();
    let snapshot = fixture.capture();
    let args = fixture.edit(&snapshot, "write_file", json!({"path":"source.txt","content":"unsafe"}));
    assert!(fixture.call("guarded_task_edit", args.clone(), false).is_err());
    assert!(dispatch(&fixture.store, None, &fixture.leases, true, None, &fixture.resources,
        "guarded_task_edit", &args.to_string()).is_err());
    let verify = json!({"workspacePath":fixture.root(),"snapshot":snapshot});
    assert_eq!(fixture.call("verify_task_snapshot", verify.clone(), false).unwrap(), Value::Null);
    let mut outside = args.clone();
    outside["workspacePath"] = json!(fixture.directory.path());
    assert!(fixture.call("guarded_task_edit", outside, true).is_err());
    for field in ["allowWrite", "workspace_path", "extra"] {
        let mut invalid = args.clone();
        invalid[field] = json!(true);
        assert!(fixture.call("guarded_task_edit", invalid, true).is_err());
    }
    fixture.workspace.revoke_root(&fixture.workspace.root().unwrap()).unwrap();
    assert!(fixture.call("verify_task_snapshot", verify, true).is_err());
    assert!(fixture.call("guarded_task_edit", args, true).is_err());
    assert_eq!(fs::read_to_string(fixture.root().join("source.txt")).unwrap(), "before");
}

#[test]
fn plan_safety_runtime_conflicts_are_errors_without_overwrite() {
    let fixture = Fixture::new();
    let snapshot = fixture.capture();
    let metadata = fs::metadata(fixture.root().join("source.txt")).unwrap();
    fs::write(fixture.root().join("source.txt"), "others").unwrap();
    fs::OpenOptions::new().write(true).open(fixture.root().join("source.txt")).unwrap()
        .set_times(fs::FileTimes::new().set_modified(metadata.modified().unwrap())).unwrap();
    assert!(fixture.call("verify_task_snapshot", json!({"workspacePath":fixture.root(),
        "snapshot":snapshot}), false).is_err());
    assert!(fixture.call("guarded_task_edit", fixture.edit(&snapshot, "write_file",
        json!({"path":"source.txt","content":"overwrite"})), true).is_err());
    assert_eq!(fs::read_to_string(fixture.root().join("source.txt")).unwrap(), "others");
}

#[test]
fn plan_safety_runtime_rejects_invalid_snapshots_and_out_of_scope_targets() {
    let fixture = Fixture::new();
    let snapshot = fixture.capture();
    for invalid in [Value::Null, json!({"workspace_identity":"fake","files":[]}),
        json!({"workspaceIdentity":snapshot["workspaceIdentity"],"files":snapshot["files"],"extra":true}),
        json!({"workspaceIdentity":"fake","files":snapshot["files"]}),
        json!({"workspaceIdentity":snapshot["workspaceIdentity"],"files":[{"path":"source.txt","fingerprint":null}]})] {
        assert!(fixture.call("verify_task_snapshot", json!({"workspacePath":fixture.root(),
            "snapshot":invalid}), false).is_err());
    }
    for target in ["../outside.txt", ".git/config", "unapproved.txt"] {
        assert!(fixture.call("guarded_task_edit", fixture.edit(&snapshot, "write_file",
            json!({"path":target,"content":"unsafe"})), true).is_err());
    }
    let mut denied = fixture.edit(&snapshot, "write_file", json!({"path":"source.txt","content":"unsafe"}));
    denied["allowedPaths"] = json!(["new.bin"]);
    assert!(fixture.call("guarded_task_edit", denied, true).is_err());
    assert_eq!(fs::read_to_string(fixture.root().join("source.txt")).unwrap(), "before");
    assert!(!fixture.directory.path().join("outside.txt").exists());
    assert!(!fixture.root().join("unapproved.txt").exists());
}

#[test]
fn plan_safety_real_quickjs_bridge_checks_cancellation_and_permission() {
    let fixture = Fixture::new();
    let source = format!(r#"(async()=>{{
        const workspacePath = {root};
        const snapshot = await invoke('capture_task_snapshot',{{workspacePath,paths:['source.txt']}});
        await invoke('verify_task_snapshot',{{workspacePath,snapshot}});
        const parameters={{workspacePath,snapshot,allowedPaths:['source.txt'],
            tool:'write_file',arguments:{{path:'source.txt',content:'quickjs'}}}};
        const operation='guarded_task_edit';
        const fileTicket=await invoke('prepare_file_action',{{operation,parameters}});
        const updated=await invoke(operation,{{...parameters,fileTicket}});
        await invoke('verify_task_snapshot',{{workspacePath,snapshot:updated}});
        return JSON.stringify(updated);
    }})()"#, root = json!(fixture.root()));
    let data = fixture.directory.path().join("runtime-data");
    let execute = |allow_write, cancelled| tauri::async_runtime::block_on(evaluate_authorized(
        &source, &data, Some(&fixture.root()), allow_write, Arc::new(AtomicBool::new(cancelled)),
        Duration::from_secs(10)));
    assert!(execute(true, true).is_err());
    assert_eq!(fs::read_to_string(fixture.root().join("source.txt")).unwrap(), "before");
    assert!(execute(false, false).is_err());
    assert_eq!(fs::read_to_string(fixture.root().join("source.txt")).unwrap(), "before");
    let snapshot = execute(true, false).unwrap();
    assert!(snapshot["workspaceIdentity"].is_string());
    assert_eq!(fs::read_to_string(fixture.root().join("source.txt")).unwrap(), "quickjs");
}
