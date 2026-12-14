use super::*;
use super::super::{tests::{fixture, Fixture}, assets, types::Selection, daily};
use crate::local_tools::{contract::*, files};
use std::collections::BTreeMap;

pub(super) fn op() -> Operation { Operation::begin(Arc::new(session::Session::default())).unwrap() }
pub(super) fn package(fixture: &Fixture, include: bool) -> Package {
    let included = if include { vec!["initial-training".into(), "initial-holdout".into()] } else { vec![] };
    export::prepare(&Catalog(&fixture.store), &fixture.entry, "UNLICENSED", &included, &|| Ok(())).unwrap()
}
pub(in crate::local_tools::library) fn imported(fixture: &Fixture, package: Package) -> import::Import {
    let bytes = json_bytes(&package).unwrap(); let root = fixture.temp.path().join(session::new_id()); std::fs::create_dir(&root).unwrap();
    import::Import { contract: native::local_contract(&package, "stock-copy", "独立副本").unwrap(), package, package_sha256: hash(&bytes),
        quarantine: quarantine::Quarantine::create(&root, &bytes).unwrap(), bindings: BTreeMap::new(), catalog_revision: Catalog(&fixture.store).current_revision().unwrap(), proofs: vec![], verification_id: None }
}
pub(in crate::local_tools::library) fn destination(fixture: &Fixture) -> Destination {
    let root = fixture.temp.path().join(session::new_id()); std::fs::create_dir(&root).unwrap(); files::select_output(&root).unwrap()
}
pub(in crate::local_tools::library) fn commit(fixture: &Fixture, imported: &import::Import, destination: &Destination) -> Result<(super::super::types::Registration, Vec<files::Artifact>), String> {
    import::commit(&Catalog(&fixture.store), import::Commit { import: imported, destination, verification_id: imported.verification_id.as_deref().unwrap_or("missing"), confirmed: true }, &mut op())
}
#[test]
fn default_export_roundtrip_excludes_machine_paths_and_csv_bytes() {
    let fixture = fixture(); let package = package(&fixture, false); let bytes = json_bytes(&package).unwrap();
    assert_eq!(format::parse(&bytes).unwrap(), package); assert!(package.blobs.iter().all(|blob| blob.content.is_none()));
    let text = String::from_utf8(bytes).unwrap(); assert!(!text.contains(fixture.temp.path().to_str().unwrap()));
    for forbidden in ["manifestPath", "destination", "identity", "apiKey", "messages", "registeredAt"] { assert!(!text.contains(forbidden)); }
}
#[test]
fn full_import_new_identity_survives_restart_and_runs_without_provider() {
    let fixture = fixture(); let before = std::fs::read(&fixture.entry.manifest.path).unwrap(); let mut imported = imported(&fixture, package(&fixture, true));
    let destination = destination(&fixture); imported.verify(&destination, &mut op()).unwrap();
    assert!(imported.proofs.iter().all(|proof| proof.passed)); let (entry, artifacts) = commit(&fixture, &imported, &destination).unwrap(); assert!(!artifacts.is_empty());
    let loaded = assets::registered(&entry, &|| Ok(())).unwrap(); let cases = loaded.cases().unwrap(); assert_ne!(cases[0].inputs[0].identity, cases[0].expected.clone().source().identity);
    drop(loaded); let restarted = crate::persistent_kv::PersistentKvStore::from_app_data(&fixture.temp.path().join("app-data")).unwrap();
    assert_eq!(Catalog(&restarted).active("stock-copy").unwrap().id, entry.id);
    let input = fixture.temp.path().join("new-batch.csv"); std::fs::write(&input, super::super::tests::NEW).unwrap();
    let mut selection = Selection { registration_id: Some(entry.id.clone()), inputs: vec![files::load(&input, MAX_FILE_BYTES).unwrap().source], destination: Some(self::destination(&fixture)), preflight: None };
    selection.preflight = Some(daily::preflight(&Catalog(&restarted), &selection, &mut op()).unwrap()); assert!(selection.preflight.as_ref().unwrap().passed);
    let preflight = selection.preflight.as_ref().unwrap().id.clone(); let run = daily::execute(&Catalog(&restarted), &mut selection, daily::RunRequest { preflight_id: &preflight, owner: "portable-test" }, &mut op()).unwrap();
    assert_eq!(run.record.cost.model_requests, 0); assert_eq!(run.record.counts.unwrap().accepted, 2);
    assert_eq!(std::fs::read(&fixture.entry.manifest.path).unwrap(), before);
}
#[test]
fn metadata_only_requires_explicit_matching_local_rebinding() {
    let fixture = fixture(); let mut imported = imported(&fixture, package(&fixture, false)); let destination = destination(&fixture);
    assert!(imported.verify(&destination, &mut op()).is_err());
    let with_data = package(&fixture, true);
    for blob in with_data.blobs { let path = fixture.temp.path().join(&blob.name); std::fs::write(&path, blob.content.unwrap()).unwrap(); imported.bindings.insert(blob.sha256, files::load(&path, MAX_FILE_BYTES).unwrap().source); }
    imported.verify(&destination, &mut op()).unwrap(); let (entry, _) = commit(&fixture, &imported, &destination).unwrap();
    let loaded = assets::registered(&entry, &|| Ok(())).unwrap(); assert_eq!(loaded.cases().unwrap().len(), 2);
}
#[test]
fn exported_static_runtime_and_native_outputs_match_on_samples() {
    let fixture = fixture(); let package = package(&fixture, true); let root = destination(&fixture); let root = files::output_root(&root).unwrap();
    export::write(&root, &package, &mut op()).unwrap();
    let node = std::env::var("CODEGHOST_TEST_NODE").unwrap_or_else(|_| "node".into());
    let mut child = std::process::Command::new(node).arg(std::path::Path::new(&root.destination.path).join("runner.mjs"))
        .arg("verify").arg(std::path::Path::new(&root.destination.path).join("tool.cgtool.json")).arg("--allow-local")
        .stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::piped()).spawn().unwrap();
    let started = std::time::Instant::now();
    while child.try_wait().unwrap().is_none() {
        if started.elapsed() >= std::time::Duration::from_secs(10) { child.kill().unwrap(); let output = child.wait_with_output().unwrap(); panic!("Node runner exceeded 10 seconds: {}", String::from_utf8_lossy(&output.stderr)); }
        std::thread::sleep(std::time::Duration::from_millis(10));
    }
    let output = child.wait_with_output().unwrap();
    assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
    let receipt: serde_json::Value = serde_json::from_slice(&output.stdout).unwrap();
    let bytes = package.blobs.iter().map(|blob| (blob.sha256.clone(), blob.content.as_ref().unwrap().as_bytes().to_vec())).collect();
    let native = verify::run(&package, &package.contract, &bytes, &|| Ok(())).unwrap();
    assert_eq!(receipt["proofs"], serde_json::to_value(native).unwrap());
}
trait OutputSource { fn source(&self) -> &Source; }
impl OutputSource for super::super::maintenance::types::Expectation {
    fn source(&self) -> &Source { match self { Self::Output { source } => source, Self::Reject => panic!("output expected") } }
}
