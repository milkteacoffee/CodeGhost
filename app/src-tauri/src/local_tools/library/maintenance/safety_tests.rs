use super::*;
use super::tests::*;
use super::super::{assets, tests::{fixture, batch, prepare, run}, types::*};
use crate::local_tools::files;

#[test]
fn stale_catalog_baseline_and_cross_tool_candidates_are_refused() {
    let (fixture, mut data) = ready(); freeze_and_regress(&fixture, &mut data);
    let unrelated = super::super::tests::fixture(); Catalog(&fixture.store).register(&unrelated.entry).unwrap();
    assert!(candidate::current(&Catalog(&fixture.store), &data).is_err());
    let mut contract = data.contract.clone(); contract.tool_id = "other-tool".into();
    assert!(candidate::differences(&data.baseline.contract, &contract).is_err());
}
#[test]
fn legacy_schema_is_not_silently_upgraded_and_malformed_schema2_is_isolated() {
    let fixture = fixture(); let catalog = Catalog(&fixture.store);
    let raw = fixture.store.get(CATALOG_KEY).unwrap().unwrap(); assert_eq!(serde_json::from_str::<serde_json::Value>(&raw).unwrap()["schemaVersion"], 1);
    let mut value: serde_json::Value = serde_json::from_str(&raw).unwrap(); value["schemaVersion"] = 2.into();
    fixture.store.set(CATALOG_KEY, &value.to_string()).unwrap(); assert!(catalog.snapshot(None).unwrap().error.is_some());
}
#[test]
fn an_existing_run_stays_on_its_fixed_version_after_activation() {
    let (fixture, mut data) = ready(); let mut selection = batch(&fixture, "fixed-batch", super::super::tests::NEW); prepare(&fixture, &mut selection);
    freeze_and_regress(&fixture, &mut data); let maintained = activate(&fixture, &mut data);
    let view = run(&fixture, &mut selection); assert_eq!(view.record.version, 1); assert_eq!(view.record.registration_id, fixture.entry.id);
    assert_eq!(Catalog(&fixture.store).active(&fixture.entry.tool_id).unwrap().id, maintained.id); assert_eq!(view.record.cost.model_requests, 0);
}
#[test]
fn maintained_asset_validation_does_not_read_original_paths_and_rejects_tampering() {
    let (fixture, mut data) = ready(); freeze_and_regress(&fixture, &mut data); let maintained = activate(&fixture, &mut data);
    for case in data.cases.iter().filter(|case| !case.inherited) { for source in candidate::sources(case) { std::fs::remove_file(&source.path).unwrap(); } }
    assert!(assets::registered(&maintained, &|| Ok(())).is_ok());
    let version = bundle::registered(&maintained, &|| Ok(())).unwrap().version;
    std::fs::write(&version.cases[2].inputs[0].path, "tampered").unwrap(); assert!(assets::registered(&maintained, &|| Ok(())).is_err());
}
#[test]
fn audit_cleanup_and_active_registration_protection_are_exact() {
    let (fixture, mut data) = ready(); freeze_and_regress(&fixture, &mut data); let maintained = activate(&fixture, &mut data); let catalog = Catalog(&fixture.store);
    assert!(catalog.cleanup(&Cleanup { scope: "tool".into(), key: maintained.id.clone(), revision: catalog.current_revision().unwrap(), confirmed: true }).is_err());
    let change = catalog.changes(&maintained.tool_id).unwrap()[0].clone(); let revision = catalog.current_revision().unwrap();
    assert!(catalog.clear_change(&change.id, "stale", true).is_err()); assert!(catalog.clear_change(&change.id, &revision, false).is_err());
    catalog.clear_change(&change.id, &revision, true).unwrap(); assert!(catalog.changes(&maintained.tool_id).unwrap().is_empty());
    assert!(catalog.clear_change(&change.id, &catalog.current_revision().unwrap(), true).is_err());
}
#[test]
fn purge_requires_inactive_version_exact_review_and_leaves_originals() {
    let (fixture, mut data) = ready(); freeze_and_regress(&fixture, &mut data); let maintained = activate(&fixture, &mut data);
    let mut current = candidate::start(&Catalog(&fixture.store), &maintained.id, &|| Ok(())).unwrap();
    assert!(privacy::review(&Catalog(&fixture.store), &mut current, &maintained.id, &mut op()).is_err());
    publish::review_version(&Catalog(&fixture.store), &mut current, &fixture.entry.id, &mut op()).unwrap();
    let review = current.review.as_ref().unwrap().id.clone(); publish::switch(&Catalog(&fixture.store), &mut current, &review, "回退以删除旧样本", true, &mut op()).unwrap();
    let mut current = candidate::start(&Catalog(&fixture.store), &fixture.entry.id, &|| Ok(())).unwrap();
    privacy::review(&Catalog(&fixture.store), &mut current, &maintained.id, &mut op()).unwrap();
    let purge = current.purge_review.clone().unwrap();
    assert!(privacy::purge(&Catalog(&fixture.store), &mut current, &purge.id, false, &mut op()).is_err());
    privacy::purge(&Catalog(&fixture.store), &mut current, &purge.id, true, &mut op()).unwrap();
    assert!(purge.sources.iter().all(|source| !std::path::Path::new(&source.path).exists()));
    assert!(std::path::Path::new(&data.cases[2].inputs[0].path).exists()); assert!(std::path::Path::new(&maintained.manifest.path).exists());
    assert!(assets::registered(&maintained, &|| Ok(())).is_err()); assert!(assets::registered(&fixture.entry, &|| Ok(())).is_ok());
    assert!(privacy::purge(&Catalog(&fixture.store), &mut current, &purge.id, true, &mut op()).is_err());
    assert!(Catalog(&fixture.store).changes(&maintained.tool_id).unwrap().iter().any(|entry| entry.kind == "purgeFinished"));
}

#[test]
fn new_structure_requires_individually_revised_old_cases_and_can_then_activate() {
    let (fixture, mut data) = ready();
    data.intent.allowed.extend([ChangeScope::Delimiter, ChangeScope::Expectations]); data.intent.compatibility = Compatibility::ExplicitBreaking;
    data.contract.delimiter = crate::local_tools::contract::Delimiter::Semicolon;
    for id in ["initial-training", "initial-holdout"] {
        candidate::revise(&mut data, id, Expectation::Reject, "已确认新工具只接受分号；旧格式应明确拒绝", true).unwrap();
    }
    for index in [2, 4] {
        let text = if index == 2 { "sku;warehouse;quantity\n0020;A;6\n" } else { "sku;warehouse;quantity\n0022;B;9\n" };
        data.cases[index].inputs = vec![source(&fixture, &format!("structure-{index}.csv"), text)];
        data.cases[index].expected = Expectation::Output { source: source(&fixture, &format!("structure-expected-{index}.csv"), text) };
    }
    freeze_and_regress(&fixture, &mut data); assert!(data.regression.as_ref().unwrap().passed);
    let maintained = activate(&fixture, &mut data); let loaded = assets::registered(&maintained, &|| Ok(())).unwrap();
    let inherited = loaded.cases().unwrap(); assert_eq!(inherited[0].revisions.len(), 1); assert_eq!(inherited[0].expected, Expectation::Reject);
}

#[test]
fn successive_maintenance_inherits_all_cases_and_uses_monotonic_versions() {
    let (fixture, mut data) = ready(); freeze_and_regress(&fixture, &mut data); let maintained = activate(&fixture, &mut data);
    let mut next = candidate::start(&Catalog(&fixture.store), &maintained.id, &|| Ok(())).unwrap();
    assert!(next.cases.iter().all(|case| case.inherited)); assert_eq!(next.cases.len(), 5);
    next.intent = data.intent.clone(); next.contract.name = "第三版".into();
    for (index, role) in [CaseRole::NewRule, CaseRole::Holdout].into_iter().enumerate() {
        let text = format!("sku,warehouse,quantity\n003{index},C,10\n");
        let input = source(&fixture, &format!("third-input-{index}.csv"), &text);
        let expected = source(&fixture, &format!("third-expected-{index}.csv"), &text);
        next.cases.push(Case { id: format!("third-{index}"), label: format!("第三版案例 {index}"), role, inherited: false, origin_version: String::new(),
            inputs: vec![input], expected: Expectation::Output { source: expected }, revisions: vec![], privacy: Privacy::ApprovedLocal });
    }
    let root = fixture.temp.path().join("third"); std::fs::create_dir(&root).unwrap(); next.destination = Some(files::select_output(&root).unwrap());
    freeze_and_regress(&fixture, &mut next); let third = activate(&fixture, &mut next); assert_eq!(third.version, 3);
    assert_eq!(assets::registered(&third, &|| Ok(())).unwrap().cases().unwrap().len(), 7);
    assert!(assets::registered(&maintained, &|| Ok(())).is_ok());
}

#[test]
fn diagnosis_reports_execution_fault_without_turning_it_into_maintenance_authority() {
    let (fixture, data) = ready(); std::fs::remove_file(&data.cases[2].inputs[0].path).unwrap();
    let diagnoses = regression::diagnose(&data, &|| Ok(())).unwrap(); assert_eq!(diagnoses[2].category, Category::ExecutionFault);
    assert!(!diagnoses[2].matches_expected); assert!(data.candidate.is_none());
    assert_eq!(Catalog(&fixture.store).active(&fixture.entry.tool_id).unwrap().id, fixture.entry.id);
}

#[test]
fn strict_candidate_and_limits_refuse_silent_rewrites() {
    let (fixture, mut data) = ready();
    data.cases[0].inputs[0] = data.cases[2].inputs[0].clone(); assert!(candidate::freeze(&Catalog(&fixture.store), &data).is_err());
    let (_, data) = ready(); let mut cases = data.cases.clone(); cases[0].revisions = (0..6).map(|_| ExpectedRevision { previous: Expectation::Reject, reason: "历史".into(), at: 1 }).collect();
    assert!(candidate::validate_cases(&cases).is_err());
    let mut cases = data.cases.clone(); cases[0].inputs[0].bytes = 2 * 1024 * 1024 + 1; assert!(candidate::validate_cases(&cases).is_err());
    let mut cases = data.cases.clone(); cases[0].id = cases[1].id.clone(); assert!(candidate::validate_cases(&cases).is_err());
}

#[test]
fn manifest_refuses_cross_root_unknown_artifacts_and_schema_before_loading_unsafe_path() {
    let (fixture, mut data) = ready(); freeze_and_regress(&fixture, &mut data); let maintained = activate(&fixture, &mut data);
    let original = std::fs::read(&maintained.manifest.path).unwrap();
    let mut raw: serde_json::Value = serde_json::from_slice(&original).unwrap(); raw["artifacts"][0]["path"] = serde_json::json!(fixture.temp.path().join("outside.csv"));
    std::fs::write(&maintained.manifest.path, raw.to_string()).unwrap(); assert!(bundle::read(std::path::Path::new(&maintained.manifest.path), &|| Ok(())).err().unwrap().contains("越界"));
    let mut raw: serde_json::Value = serde_json::from_slice(&original).unwrap(); raw["kind"] = "unknown".into();
    std::fs::write(&maintained.manifest.path, raw.to_string()).unwrap(); assert!(bundle::read(std::path::Path::new(&maintained.manifest.path), &|| Ok(())).is_err());
    std::fs::write(&maintained.manifest.path, original).unwrap(); assert!(assets::registered(&maintained, &|| Ok(())).is_ok());
}

#[test]
fn cas_and_cancelled_commit_clean_only_new_owned_files() {
    let (fixture, data) = ready(); let root = files::output_root(data.destination.as_ref().unwrap()).unwrap();
    {
        let mut writer = files::Writer::new(&root); writer.write("new-owned.csv", b"new").unwrap(); writer.verify().unwrap();
        assert_eq!(writer.sources().unwrap()[0].sha256, crate::local_tools::contract::hash(b"new"));
        let mut target = fixture.entry.clone(); target.id = "1".repeat(64); target.manifest.sha256 = target.id.clone(); target.version = 2;
        assert!(op().commit(|| Catalog(&fixture.store).activate_version(&fixture.entry, "stale", &target, "CAS failure", true)).is_err());
    }
    assert_eq!(std::fs::read_dir(&root.destination.path).unwrap().count(), 0);
    assert!(assets::registered(&fixture.entry, &|| Ok(())).is_ok());
}
