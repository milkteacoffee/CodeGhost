use super::*;
use super::super::{tests::{fixture, Fixture}, assets, types::CATALOG_KEY};
use crate::local_tools::{contract::*, files, session::Session as Control};

pub(super) fn op() -> Operation { Operation::begin(Arc::new(Control::default())).unwrap() }
pub(super) fn source(fixture: &Fixture, name: &str, text: &str) -> Source {
    let path = fixture.temp.path().join(name); std::fs::write(&path, text).unwrap();
    files::load(&path, MAX_FILE_BYTES).unwrap().source
}
pub(super) fn ready() -> (Fixture, Data) {
    let fixture = fixture();
    let mut data = candidate::start(&Catalog(&fixture.store), &fixture.entry.id, &|| Ok(())).unwrap();
    data.intent = Intent { category: Category::BusinessRule, notes: "更新可读工具名；保持旧业务行为".into(), allowed: vec![ChangeScope::Name], compatibility: Compatibility::Preserve };
    data.contract.name = "库存整理维护版".into();
    for (role, id, text, reject) in [
        (CaseRole::NewRule, "new", "sku,warehouse,quantity\n0020,A,6\n", false),
        (CaseRole::HistoryError, "error", "sku,warehouse,quantity\n0021,A,-1\n", true),
        (CaseRole::Holdout, "reserved", "sku,warehouse,quantity\n0022,B,9\n", false),
    ] {
        let input = source(&fixture, &format!("{id}-input.csv"), text);
        let expected = if reject { Expectation::Reject } else { Expectation::Output { source: source(&fixture, &format!("{id}-expected.csv"), text) } };
        data.cases.push(Case { id: id.into(), label: id.into(), role, inherited: false, origin_version: String::new(), inputs: vec![input], expected, revisions: vec![], privacy: Privacy::SanitizedByUser });
    }
    let root = fixture.temp.path().join("maintained"); std::fs::create_dir(&root).unwrap(); data.destination = Some(files::select_output(&root).unwrap());
    (fixture, data)
}
pub(super) fn freeze_and_regress(fixture: &Fixture, data: &mut Data) {
    data.candidate = Some(candidate::freeze(&Catalog(&fixture.store), data).unwrap());
    let id = data.candidate.as_ref().unwrap().id.clone();
    publish::regress(&Catalog(&fixture.store), data, &id, &mut op()).unwrap();
}
pub(super) fn activate(fixture: &Fixture, data: &mut Data) -> super::super::types::Registration {
    let candidate = data.candidate.as_ref().unwrap().id.clone(); let verification = data.regression.as_ref().unwrap().verification_id.clone();
    publish::activate(&Catalog(&fixture.store), data, &candidate, &verification, true, &mut op()).unwrap()
}
#[test]
fn full_regression_activation_survives_restart_and_preserves_first_assets() {
    let (fixture, mut data) = ready(); let original = std::fs::read(&fixture.entry.manifest.path).unwrap();
    freeze_and_regress(&fixture, &mut data);
    assert!(data.regression.as_ref().unwrap().passed); assert_eq!(data.regression.as_ref().unwrap().cases.len(), 5);
    assert!(Catalog(&fixture.store).0.get(CATALOG_KEY).unwrap().unwrap().contains("\"schemaVersion\": 1"));
    let entry = activate(&fixture, &mut data); assert_eq!(entry.version, 2);
    let validated = assets::registered(&entry, &|| Ok(())).unwrap(); assert_eq!(validated.cases().unwrap().len(), 5); drop(validated);
    let restarted = crate::persistent_kv::PersistentKvStore::from_app_data(&fixture.temp.path().join("app-data")).unwrap();
    assert_eq!(Catalog(&restarted).active(&entry.tool_id).unwrap().id, entry.id);
    assert_eq!(Catalog(&restarted).changes(&entry.tool_id).unwrap().len(), 1);
    assert_eq!(std::fs::read(&fixture.entry.manifest.path).unwrap(), original);
    assert!(!data.artifacts.is_empty());
}
#[test]
fn failing_old_sample_keeps_active_version_without_changing_expected() {
    let (fixture, mut data) = ready(); let expected = data.cases[0].expected.clone();
    data.intent.allowed.push(ChangeScope::Filters);
    data.contract.filters = vec![Filter { field: "quantity".into(), op: FilterOp::Gt, value: "0".into() }];
    freeze_and_regress(&fixture, &mut data); assert!(!data.regression.as_ref().unwrap().passed);
    let candidate = data.candidate.as_ref().unwrap().id.clone(); let verification = data.regression.as_ref().unwrap().verification_id.clone();
    assert!(publish::activate(&Catalog(&fixture.store), &mut data, &candidate, &verification, true, &mut op()).is_err());
    assert_eq!(Catalog(&fixture.store).active(&fixture.entry.tool_id).unwrap().id, fixture.entry.id);
    assert_eq!(data.cases[0].expected, expected); assert_eq!(std::fs::read_dir(&data.destination.as_ref().unwrap().path).unwrap().count(), 0);
}
#[test]
fn explicit_expected_revision_requires_separate_authorization_and_preserves_previous() {
    let (fixture, mut data) = ready(); let old = data.cases[0].expected.clone();
    assert!(candidate::revise(&mut data, "initial-training", Expectation::Reject, "变更", true).is_err());
    data.intent.allowed.extend([ChangeScope::Fields, ChangeScope::Expectations]); data.intent.compatibility = Compatibility::ExplicitBreaking;
    assert!(candidate::revise(&mut data, "initial-training", Expectation::Reject, "", true).is_err());
    assert!(candidate::revise(&mut data, "initial-training", Expectation::Reject, "原因", false).is_err());
    candidate::revise(&mut data, "initial-training", Expectation::Reject, "新版不再接受旧结构，逐项确认", true).unwrap();
    assert_eq!(data.cases[0].revisions[0].previous, old);
    let copy = data.cases[0].clone(); assert!(candidate::revise(&mut data, "initial-training", Expectation::Reject, "重复", true).is_err()); assert_eq!(data.cases[0], copy);
    let draft = Draft { contract: data.contract.clone(), intent: Intent::default() }; assert!(candidate::update(&mut data, draft).is_err());
    assert!(candidate::freeze(&Catalog(&fixture.store), &data).is_ok());
}
#[test]
fn missing_new_holdout_or_history_and_reused_holdout_are_rejected() {
    for role in [CaseRole::NewRule, CaseRole::HistoryError, CaseRole::Holdout] {
        let (fixture, mut data) = ready(); data.cases.retain(|case| case.inherited || case.role != role);
        assert!(candidate::freeze(&Catalog(&fixture.store), &data).is_err());
    }
    let (fixture, mut data) = ready(); data.cases[4].inputs = data.cases[2].inputs.clone();
    assert!(candidate::freeze(&Catalog(&fixture.store), &data).is_err());
}
#[test]
fn inherited_cases_and_scope_are_protected_and_model_cannot_supply_expected() {
    let (fixture, mut data) = ready(); data.cases.remove(0); assert!(candidate::freeze(&Catalog(&fixture.store), &data).is_err());
    let (fixture, mut data) = ready(); data.cases[0].expected = Expectation::Reject;
    assert!(candidate::freeze(&Catalog(&fixture.store), &data).is_err());
    let (_, mut data) = ready(); let mut contract = data.contract.clone(); contract.delimiter = Delimiter::Tab;
    let intent = data.intent.clone(); assert!(candidate::update(&mut data, Draft { contract, intent }).is_err());
    let raw = serde_json::json!({"kind":"update","draft":{"contract":data.contract,"intent":data.intent,"expected":[]}});
    assert!(serde_json::from_value::<Action>(raw).is_err());
}
#[test]
fn diagnosis_distinguishes_format_structure_and_business_evidence() {
    let (fixture, mut data) = ready();
    data.cases[2].inputs = vec![source(&fixture, "format.csv", "sku,warehouse,quantity\n\"bad,A,1\n")];
    data.cases[3].inputs = vec![source(&fixture, "structure.csv", "sku,warehouse,extra\n1,A,1\n")];
    freeze_and_regress(&fixture, &mut data); let report = data.regression.unwrap();
    assert_eq!(report.cases[2].diagnostic, Category::FormatError); assert_eq!(report.cases[3].diagnostic, Category::InputStructure);
    assert!(report.cases[2].error.is_some()); assert!(report.cases[3].error.is_some());
}
#[test]
fn cancelled_expired_and_changed_source_do_not_activate() {
    let (fixture, mut data) = ready(); freeze_and_regress(&fixture, &mut data);
    let candidate = data.candidate.as_ref().unwrap().id.clone(); let verification = data.regression.as_ref().unwrap().verification_id.clone();
    let control = Arc::new(Control::default()); let mut operation = Operation::begin(control.clone()).unwrap(); control.cancel().unwrap();
    assert!(publish::activate(&Catalog(&fixture.store), &mut data, &candidate, &verification, true, &mut operation).is_err());
    let mut operation = op(); operation.expire(); assert!(publish::activate(&Catalog(&fixture.store), &mut data, &candidate, &verification, true, &mut operation).is_err());
    std::fs::write(&data.cases[2].inputs[0].path, "changed").unwrap();
    assert!(publish::activate(&Catalog(&fixture.store), &mut data, &candidate, &verification, true, &mut op()).is_err());
    assert_eq!(Catalog(&fixture.store).active(&fixture.entry.tool_id).unwrap().id, fixture.entry.id);
}
#[test]
fn rollback_revalidates_target_and_preserves_registered_versions() {
    let (fixture, mut data) = ready(); freeze_and_regress(&fixture, &mut data); let maintained = activate(&fixture, &mut data);
    let mut rollback = candidate::start(&Catalog(&fixture.store), &maintained.id, &|| Ok(())).unwrap();
    publish::review_version(&Catalog(&fixture.store), &mut rollback, &fixture.entry.id, &mut op()).unwrap();
    let review = rollback.review.as_ref().unwrap().id.clone();
    assert!(publish::switch(&Catalog(&fixture.store), &mut rollback, &review, "回退", false, &mut op()).is_err());
    publish::switch(&Catalog(&fixture.store), &mut rollback, &review, "恢复旧业务规则", true, &mut op()).unwrap();
    assert_eq!(Catalog(&fixture.store).active(&fixture.entry.tool_id).unwrap().id, fixture.entry.id);
    assert_eq!(Catalog(&fixture.store).versions(&fixture.entry.tool_id).unwrap().len(), 2);
    assert_eq!(Catalog(&fixture.store).next_version(&fixture.entry.tool_id).unwrap(), 3);
}
#[test]
fn selected_model_preview_excludes_inherited_holdout_paths_and_other_samples() {
    let (_fixture, data) = ready();
    let preview = selection::preview(&data, &["new".into()], &|| Ok(())).unwrap();
    let text = preview.to_string(); assert!(!text.contains("path")); assert!(!text.contains("0099")); assert!(!text.contains("0022"));
    assert!(selection::preview(&data, &["initial-training".into()], &|| Ok(())).is_err());
    assert!(selection::preview(&data, &["reserved".into()], &|| Ok(())).is_err());
    assert!(selection::preview(&data, &["new".into(), "new".into()], &|| Ok(())).is_err());
}
