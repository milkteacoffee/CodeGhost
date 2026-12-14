use super::super::{
    assets,
    catalog::Catalog,
    tests::{batch, prepare, run, Fixture},
    types::RunStatus,
};
use super::{
    export,
    tests::{commit, destination, imported, op, package},
};
use crate::local_tools::{
    contract::*,
    csv, execution, files,
    session::{freeze, Operation, Role, Session},
};
use crate::persistent_kv::PersistentKvStore;
use std::path::Path;
use std::sync::Arc;

fn optional_fixture() -> Fixture {
    let temp = tempfile::tempdir().unwrap();
    let control = Arc::new(Session::default());
    let mut data = control.data.lock().unwrap();
    for (role, name, text) in [
        (Role::Inputs, "a.csv", "sku,warehouse,quantity\n0007,A,\n"),
        (
            Role::Inputs,
            "b.csv",
            "sku,warehouse,quantity\n0008,B,备注\n",
        ),
        (Role::Expected, "expected.csv", "quantity\n\"\"\n备注\n"),
        (Role::Holdout, "c.csv", "sku,warehouse,quantity\n0099,C,\n"),
        (Role::HoldoutExpected, "ce.csv", "quantity\n\"\"\n"),
    ] {
        let path = temp.path().join(name);
        std::fs::write(&path, text).unwrap();
        data.selection
            .samples
            .entry(role)
            .or_default()
            .push(files::load(&path, MAX_FILE_BYTES).unwrap().source);
    }
    let root = temp.path().join("version");
    std::fs::create_dir(&root).unwrap();
    data.selection.destination = Some(files::select_output(&root).unwrap());
    let mut contract = crate::local_tools::tests::contract();
    contract.fields[2].kind = FieldKind::String;
    contract.fields[2].required = false;
    contract.output = vec![Mapping {
        from: "quantity".into(),
        to: "quantity".into(),
    }];
    data.frozen = Some(freeze(&data, contract).unwrap());
    let candidate = hash(&json_bytes(data.frozen.as_ref().unwrap()).unwrap());
    let mut operation = Operation::begin(control.clone()).unwrap();
    let trial = execution::trial(&mut data, &candidate, &mut operation).unwrap();
    assert!(trial.passed);
    drop(operation);
    let mut operation = Operation::begin(control.clone()).unwrap();
    let version = execution::activate(
        &mut data,
        (&candidate, &trial.verification_id),
        &mut operation,
    )
    .unwrap();
    drop(data);
    drop(operation);
    let entry = assets::load(Path::new(&version.manifest_path), &|| Ok(()))
        .unwrap()
        .registration();
    let store = PersistentKvStore::from_app_data(&temp.path().join("app-data")).unwrap();
    Catalog(&store).register(&entry).unwrap();
    Fixture { temp, store, entry }
}

fn node_run(exported: &Path, input: &Path, output: &Path) -> serde_json::Value {
    let node = std::env::var("CODEGHOST_TEST_NODE").unwrap_or_else(|_| "node".into());
    let mut child = std::process::Command::new(node)
        .arg(exported.join("runner.mjs"))
        .arg("run")
        .arg(exported.join("tool.cgtool.json"))
        .arg("--allow-local")
        .arg("--input")
        .arg(input)
        .arg("--out")
        .arg(output)
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .spawn()
        .unwrap();
    let started = std::time::Instant::now();
    while child.try_wait().unwrap().is_none() {
        if started.elapsed() >= std::time::Duration::from_secs(10) {
            child.kill().unwrap();
            let result = child.wait_with_output().unwrap();
            panic!(
                "Node CSV regression exceeded 10 seconds: {}",
                String::from_utf8_lossy(&result.stderr)
            );
        }
        std::thread::sleep(std::time::Duration::from_millis(10));
    }
    let result = child.wait_with_output().unwrap();
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
    serde_json::from_slice(&result.stdout).unwrap()
}

#[test]
fn empty_csv_creation_reuse_and_restart_preserve_all_records() {
    let fixture = optional_fixture();
    let manifest_before = std::fs::read(&fixture.entry.manifest.path).unwrap();
    for index in 0..3 {
        let mut selection = batch(
            &fixture,
            &format!("empty-{index}"),
            &format!("sku,warehouse,quantity\n000{index},A,\n"),
        );
        let original = files::reload(&selection.inputs[0]).unwrap().bytes;
        prepare(&fixture, &mut selection);
        assert!(selection.preflight.as_ref().unwrap().passed);
        let view = run(&fixture, &mut selection);
        assert_eq!(view.record.status, RunStatus::Succeeded);
        assert_eq!(view.record.counts.as_ref().unwrap().accepted, 1);
        assert_eq!(view.record.cost.model_requests, 0);
        let bytes = std::fs::read(&view.record.artifacts[0].path).unwrap();
        assert_eq!(
            csv::parse(&bytes, Delimiter::Comma).unwrap(),
            vec![vec!["quantity".to_string()], vec![String::new()]]
        );
        assert_eq!(files::reload(&selection.inputs[0]).unwrap().bytes, original);
        assert_eq!(
            super::super::daily::inspect(&Catalog(&fixture.store), &view.record.id)
                .unwrap()
                .integrity,
            "verified"
        );
    }
    let restarted =
        PersistentKvStore::from_app_data(&fixture.temp.path().join("app-data")).unwrap();
    let view = Catalog(&restarted).snapshot(None).unwrap();
    assert_eq!(view.tools.len(), 1);
    assert_eq!(view.runs.len(), 3);
    assert!(view.quarantined.is_empty());
    assert_eq!(
        std::fs::read(&fixture.entry.manifest.path).unwrap(),
        manifest_before
    );
}

#[test]
fn empty_csv_export_import_and_actual_node_cli_preserve_the_same_output() {
    let fixture = optional_fixture();
    let package = package(&fixture, true);
    let mut imported = imported(&fixture, package.clone());
    let target = destination(&fixture);
    imported.verify(&target, &mut op()).unwrap();
    assert!(imported.proofs.iter().all(|proof| proof.passed));
    let (copy, _) = commit(&fixture, &imported, &target).unwrap();
    assert_ne!(copy.tool_id, fixture.entry.tool_id);
    let copied = assets::registered(&copy, &|| Ok(())).unwrap();
    assert_eq!(copy.contract.output.len(), 1);
    assert_eq!(copied.cases().unwrap().len(), 2);
    drop(copied);
    let exported = destination(&fixture);
    export::write(&files::output_root(&exported).unwrap(), &package, &mut op()).unwrap();
    let input = fixture.temp.path().join("node-input.csv");
    let source = b"sku,warehouse,quantity\n0050,A,\n";
    std::fs::write(&input, source).unwrap();
    let output = destination(&fixture);
    let receipt = node_run(Path::new(&exported.path), &input, Path::new(&output.path));
    assert_eq!(receipt["status"], "succeeded");
    assert_eq!(receipt["modelRequests"], 0);
    let bytes = std::fs::read(receipt["artifact"]["path"].as_str().unwrap()).unwrap();
    assert_eq!(
        csv::parse(&bytes, Delimiter::Comma).unwrap(),
        vec![vec!["quantity".to_string()], vec![String::new()]]
    );
    assert_eq!(
        hash(&bytes),
        receipt["artifact"]["sha256"].as_str().unwrap()
    );
    assert_eq!(std::fs::read(input).unwrap(), source);
}
