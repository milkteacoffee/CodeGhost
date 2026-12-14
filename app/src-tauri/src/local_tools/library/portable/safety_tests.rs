use super::*;
use super::tests::*;
use super::super::tests::fixture;
use crate::local_tools::{contract::*, files};

#[test]
fn incompatible_portable_inputs_explain_the_required_version_without_echoing_data() {
    let fixture = fixture();
    let valid = serde_json::to_value(package(&fixture, false)).unwrap();
    for (pointer, value, expected) in [
        ("/schemaVersion", serde_json::json!(2), "codeghost-open-tool-v1"),
        ("/format", serde_json::json!("fixture-private"), "codeghost-open-tool-v1"),
        ("/contract/schemaVersion", serde_json::json!(2), "csv-rules-v1"),
        ("/engine", serde_json::json!("fixture-private"), "csv-rules-v1"),
        ("/runtime", serde_json::json!("fixture-private"), "Node 22"),
        ("/license", serde_json::json!("fixture-private"), "许可"),
        ("/highWatermark", serde_json::json!(100), "版本序列"),
    ] {
        let mut invalid = valid.clone();
        *invalid.pointer_mut(pointer).unwrap() = value;
        let error = format::parse(&serde_json::to_vec(&invalid).unwrap()).unwrap_err();
        assert!(error.contains(expected) && !error.contains("fixture-private"), "{pointer}: {error}");
    }
}
#[test]
fn unknown_fields_executables_paths_digests_and_engine_are_rejected() {
    let fixture = fixture(); let source = package(&fixture, true); let base = serde_json::to_value(&source).unwrap();
    for (pointer, value) in [("/engine", serde_json::json!("javascript")), ("/schemaVersion", serde_json::json!(2)),
        ("/runtime", serde_json::json!("npm-install")), ("/license", serde_json::json!("unreviewed")),
        ("/blobs/0/name", serde_json::json!("../escape.csv")), ("/blobs/0/content", serde_json::json!("tampered")),
        ("/cases/0/inputs/0/sha256", serde_json::json!("0".repeat(64))), ("/highWatermark", serde_json::json!(0))] {
        let mut malicious = base.clone(); *malicious.pointer_mut(pointer).unwrap() = value;
        assert!(format::parse(&serde_json::to_vec(&malicious).unwrap()).is_err(), "{pointer}");
    }
    let mut unknown = base.clone(); unknown["script"] = serde_json::json!("process.exit()"); assert!(format::parse(&serde_json::to_vec(&unknown).unwrap()).is_err());
    let mut duplicate = source.clone(); duplicate.blobs.push(duplicate.blobs[0].clone()); assert!(format::validate(&duplicate).is_err());
    let text = String::from_utf8(json_bytes(&source).unwrap()).unwrap().replacen("{", r#"{"schemaVersion":1,"#, 1); assert!(format::parse(text.as_bytes()).is_err());
}
#[test]
fn limits_independent_holdout_and_lineage_cycles_are_enforced() {
    let fixture = fixture(); let source = package(&fixture, false);
    let mut invalid = source.clone(); invalid.blobs[0].bytes = MAX_FILE_BYTES + 1; assert!(format::validate(&invalid).is_err());
    let mut invalid = source.clone(); invalid.cases[1].inputs = invalid.cases[0].inputs.clone(); assert!(format::validate(&invalid).is_err());
    let mut invalid = source.clone(); invalid.lineage[0].parent_id = Some(invalid.source_id.clone()); assert!(format::validate(&invalid).is_err());
    let mut invalid = source.clone(); invalid.lineage[0].payload_included = false; assert!(format::validate(&invalid).is_err());
    let mut invalid = source.clone(); invalid.cases = vec![invalid.cases[0].clone(); 17]; assert!(format::validate(&invalid).is_err());
    assert!(format::parse(&vec![b' '; MAX_PACKAGE + 1]).is_err());
}
#[test]
fn wrong_expected_never_activates_and_original_is_unchanged() {
    let fixture = fixture(); let mut source = package(&fixture, true); source.contract.filters.push(Filter { field:"quantity".into(), op:FilterOp::Gt, value:"0".into() });
    let mut imported = imported(&fixture, source); let destination = destination(&fixture); imported.verify(&destination, &mut op()).unwrap();
    assert!(imported.proofs.iter().any(|proof| !proof.passed)); assert!(imported.verification_id.is_none()); assert!(commit(&fixture, &imported, &destination).is_err());
    assert!(std::fs::read_dir(&destination.path).unwrap().next().is_none()); assert_eq!(Catalog(&fixture.store).active(&fixture.entry.tool_id).unwrap().id, fixture.entry.id);
}
#[test]
fn stale_catalog_conflicts_and_unconfirmed_commit_leave_no_files() {
    let fixture = fixture(); let mut imported = imported(&fixture, package(&fixture, true)); let destination = destination(&fixture);
    imported.verify(&destination, &mut op()).unwrap();
    let request = import::Commit { import: &imported, destination: &destination, verification_id: imported.verification_id.as_ref().unwrap(), confirmed: false };
    assert!(import::commit(&Catalog(&fixture.store), request, &mut op()).is_err());
    Catalog(&fixture.store).0.set(super::super::types::CATALOG_KEY, r#"{"schemaVersion":1,"tools":[],"runs":[]}"#).unwrap();
    assert!(commit(&fixture, &imported, &destination).is_err()); assert!(std::fs::read_dir(&destination.path).unwrap().next().is_none());
}
#[test]
fn identity_conflict_rolls_back_new_files_without_overwriting_existing_tool() {
    let fixture = fixture(); let mut imported = imported(&fixture, package(&fixture, true)); imported.contract = fixture.entry.contract.clone();
    let destination = destination(&fixture); imported.verify(&destination, &mut op()).unwrap(); assert!(commit(&fixture, &imported, &destination).is_err());
    assert!(std::fs::read_dir(&destination.path).unwrap().next().is_none());
}
#[test]
fn cancellation_timeout_source_and_quarantine_changes_cannot_publish() {
    let fixture = fixture(); let mut imported = imported(&fixture, package(&fixture, true)); let destination = destination(&fixture);
    let control = Arc::new(session::Session::default()); let mut operation = Operation::begin(control.clone()).unwrap(); control.cancel().unwrap();
    assert!(imported.verify(&destination, &mut operation).is_err()); drop(operation);
    let mut operation = op(); operation.expire(); assert!(imported.verify(&destination, &mut operation).is_err()); drop(operation);
    std::fs::write(&imported.quarantine.source.path, "{}").unwrap(); assert!(imported.verify(&destination, &mut op()).is_err()); assert!(std::fs::read_dir(&destination.path).unwrap().next().is_none());
}
#[test]
fn registered_import_rejects_post_activation_sample_tamper() {
    let fixture = fixture(); let mut imported = imported(&fixture, package(&fixture, true)); let destination = destination(&fixture);
    imported.verify(&destination, &mut op()).unwrap(); let (entry, _) = commit(&fixture, &imported, &destination).unwrap();
    let loaded = native::registered(&entry, &|| Ok(())).unwrap(); let source = loaded.manifest.sources.values().next().unwrap().clone(); drop(loaded);
    std::fs::write(&source.path, "corrupt").unwrap(); assert!(super::super::assets::registered(&entry, &|| Ok(())).is_err());
}
#[test]
fn high_watermark_and_reexport_preserve_source_chain_without_old_machine_paths() {
    let fixture = fixture(); let mut source = package(&fixture, true); source.high_watermark = 7;
    let mut imported = imported(&fixture, source); let destination = destination(&fixture); imported.verify(&destination, &mut op()).unwrap(); let (entry, _) = commit(&fixture, &imported, &destination).unwrap();
    assert_eq!(Catalog(&fixture.store).next_version(&entry.tool_id).unwrap(), 8);
    let exported = export::prepare(&Catalog(&fixture.store), &entry, "UNLICENSED", &[], &|| Ok(())).unwrap();
    assert!(exported.lineage.iter().any(|node| node.source_id == fixture.entry.id && !node.payload_included));
    assert!(exported.lineage.iter().any(|node| node.source_id == entry.id && node.payload_included)); assert_eq!(exported.high_watermark, 7);
}
#[test]
fn quarantine_is_removed_on_discard_and_directory_paths_reject_links_or_existing_files() {
    let fixture = fixture(); let imported = imported(&fixture, package(&fixture, true)); let path = imported.quarantine.source.path.clone(); drop(imported); assert!(!std::path::Path::new(&path).exists());
    let destination = destination(&fixture); std::fs::write(std::path::Path::new(&destination.path).join("keep.txt"), "keep").unwrap();
    assert!(files::select_output(std::path::Path::new(&destination.path)).is_err());
}

#[test]
fn shared_format_spec_and_rust_limits_stay_in_sync() {
    let spec: serde_json::Value = serde_json::from_str(include_str!("runtime/format-spec.json")).unwrap();
    for (name, value) in [("packageBytes", MAX_PACKAGE), ("manifestBytes", MAX_MANIFEST), ("inputFiles", MAX_FILES),
        ("fileBytes", MAX_FILE_BYTES), ("sourceBytes", MAX_SOURCE_BYTES), ("rows", MAX_ROWS), ("columns", MAX_COLUMNS),
        ("fieldBytes", MAX_FIELD_BYTES), ("outputBytes", MAX_OUTPUT_BYTES)] { assert_eq!(spec[name], value); }
    assert_eq!(spec["format"], "codeghost-open-tool-v1"); assert_eq!(spec["engine"], ENGINE);
}
#[test]
fn nullable_fields_are_required_not_silently_defaulted() {
    let fixture = fixture(); let package = package(&fixture, false);
    let mut value = serde_json::to_value(&package).unwrap(); value["blobs"][0].as_object_mut().unwrap().remove("content");
    assert!(format::parse(&json_bytes(&value).unwrap()).is_err());
    let mut value = serde_json::to_value(&package).unwrap(); value["lineage"][0].as_object_mut().unwrap().remove("parentId");
    assert!(format::parse(&json_bytes(&value).unwrap()).is_err());
    assert!(format::parse(&json_bytes(&package).unwrap()).is_ok());
}
#[test]
fn expectation_history_and_same_content_different_identity_are_preserved() {
    let fixture = fixture(); let mut source = package(&fixture, true);
    let previous = source.cases[1].expected.clone();
    source.cases[0].revisions.push(Revision { previous, reason: "用户曾独立修订".into(), at: 123 });
    let mut imported = imported(&fixture, source); let destination = destination(&fixture); imported.verify(&destination, &mut op()).unwrap();
    let (entry, _) = commit(&fixture, &imported, &destination).unwrap(); let loaded = native::registered(&entry, &|| Ok(())).unwrap();
    let cases = loaded.cases().unwrap(); assert_eq!(cases[0].revisions.len(), 1); assert_eq!(cases[0].revisions[0].reason, "用户曾独立修订");
    let expected = match &cases[1].expected { super::super::maintenance::types::Expectation::Output { source } => source, _ => panic!("output") };
    assert_ne!(expected.identity, cases[1].inputs[0].identity); assert_eq!(expected.sha256, cases[1].inputs[0].sha256);
}
#[test]
fn partial_manifest_write_and_commit_cancellation_remove_only_new_files() {
    let fixture = fixture(); let mut imported = imported(&fixture, package(&fixture, true)); let destination = destination(&fixture); imported.verify(&destination, &mut op()).unwrap();
    let control = Arc::new(session::Session::default()); let mut operation = Operation::begin(control.clone()).unwrap(); control.cancel().unwrap();
    let request = import::Commit { import: &imported, destination: &destination, verification_id: imported.verification_id.as_ref().unwrap(), confirmed: true };
    assert!(import::commit(&Catalog(&fixture.store), request, &mut operation).is_err()); assert!(std::fs::read_dir(&destination.path).unwrap().next().is_none());
    let root = files::output_root(&destination).unwrap();
    { let mut writer = files::Writer::new(&root); writer.write("new-partial.csv", b"partial").unwrap();
      assert!(op().commit(|| Catalog(&fixture.store).import_copy(&fixture.entry, "stale", 1)).is_err()); }
    assert!(std::fs::read_dir(&destination.path).unwrap().next().is_none()); assert!(super::super::assets::registered(&fixture.entry, &|| Ok(())).is_ok());
}
