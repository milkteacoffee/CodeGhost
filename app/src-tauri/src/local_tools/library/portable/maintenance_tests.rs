use super::*;
use super::super::{portable::{export, tests as transfer}, assets};
use crate::local_tools::{contract::*, files};

#[test]
fn maintained_package_imports_to_a_separate_store_after_source_fixture_is_gone() {
    let (package, source_root) = {
        let (fixture, mut data) = tests::ready(); tests::freeze_and_regress(&fixture, &mut data);
        let entry = tests::activate(&fixture, &mut data);
        let ids = data.cases.iter().map(|case| case.id.clone()).collect::<Vec<_>>();
        let package = export::prepare(&Catalog(&fixture.store), &entry, "UNLICENSED", &ids, &|| Ok(())).unwrap();
        (package, fixture.temp.path().to_owned())
    };
    assert!(!source_root.exists());
    let target = super::super::tests::fixture();
    let mut imported = transfer::imported(&target, package); let destination = transfer::destination(&target);
    imported.verify(&destination, &mut tests::op()).unwrap();
    let (entry, _) = transfer::commit(&target, &imported, &destination).unwrap();
    let loaded = assets::registered(&entry, &|| Ok(())).unwrap();
    assert_eq!(loaded.cases().unwrap().len(), 5); assert!(entry.root.path.starts_with(target.temp.path().to_str().unwrap()));
    assert_eq!(Catalog(&target.store).active(&entry.tool_id).unwrap().id, entry.id);
}

#[test]
fn maintained_asset_migrates_then_maintains_and_rolls_back_without_old_paths() {
    let (fixture, mut maintained) = tests::ready();
    tests::freeze_and_regress(&fixture, &mut maintained);
    let source = tests::activate(&fixture, &mut maintained);
    let before = std::fs::read(&source.manifest.path).unwrap();
    let ids = maintained.cases.iter().map(|case| case.id.clone()).collect::<Vec<_>>();
    let package = export::prepare(&Catalog(&fixture.store), &source, "UNLICENSED", &ids, &|| Ok(())).unwrap();
    assert_eq!(package.version, 2); assert_eq!(package.cases.len(), 5);
    assert!(!String::from_utf8(json_bytes(&package).unwrap()).unwrap().contains(fixture.temp.path().to_str().unwrap()));
    let mut imported = transfer::imported(&fixture, package);
    let destination = transfer::destination(&fixture);
    imported.verify(&destination, &mut tests::op()).unwrap();
    let (copy, _) = transfer::commit(&fixture, &imported, &destination).unwrap();
    assert_eq!(copy.version, 2); assert_eq!(assets::registered(&copy, &|| Ok(())).unwrap().cases().unwrap().len(), 5);
    let mut next = candidate::start(&Catalog(&fixture.store), &copy.id, &|| Ok(())).unwrap();
    next.intent = Intent { category: Category::BusinessRule, notes: "迁移后只改名称，不改旧样本预期".into(), allowed: vec![ChangeScope::Name], compatibility: Compatibility::Preserve };
    next.contract.name = "迁移后维护".into();
    for (role, id, text, reject) in [
        (CaseRole::NewRule, "copy-new", "sku,warehouse,quantity\n0030,A,6\n", false),
        (CaseRole::HistoryError, "copy-error", "sku,warehouse,quantity\n0031,A,-1\n", true),
        (CaseRole::Holdout, "copy-holdout", "sku,warehouse,quantity\n0032,B,9\n", false),
    ] {
        let input = tests::source(&fixture, &format!("{id}-input.csv"), text);
        let expected = if reject { Expectation::Reject } else { Expectation::Output { source: tests::source(&fixture, &format!("{id}-expected.csv"), text) } };
        next.cases.push(Case { id: id.into(), label: id.into(), role, inherited: false, origin_version: String::new(), inputs: vec![input], expected, revisions: vec![], privacy: Privacy::SanitizedByUser });
    }
    next.destination = Some(transfer::destination(&fixture));
    tests::freeze_and_regress(&fixture, &mut next);
    let updated = tests::activate(&fixture, &mut next);
    assert_eq!(updated.version, 3); assert_eq!(assets::registered(&updated, &|| Ok(())).unwrap().cases().unwrap().len(), 8);
    let mut rollback = candidate::start(&Catalog(&fixture.store), &updated.id, &|| Ok(())).unwrap();
    assert!(privacy::review(&Catalog(&fixture.store), &mut rollback, &copy.id, &mut tests::op()).unwrap_err().contains("非活动 W"));
    publish::review_version(&Catalog(&fixture.store), &mut rollback, &copy.id, &mut tests::op()).unwrap();
    let review = rollback.review.as_ref().unwrap().id.clone();
    publish::switch(&Catalog(&fixture.store), &mut rollback, &review, "回到导入版本验证旧业务", true, &mut tests::op()).unwrap();
    assert_eq!(Catalog(&fixture.store).active(&copy.tool_id).unwrap().id, copy.id);
    assert_eq!(Catalog(&fixture.store).active(&source.tool_id).unwrap().id, source.id);
    let exported = export::prepare(&Catalog(&fixture.store), &copy, "UNLICENSED", &[], &|| Ok(())).unwrap();
    assert_eq!(exported.high_watermark, 3); assert!(exported.lineage.iter().any(|node| node.source_id == source.id));
    assert!(exported.lineage.iter().any(|node| node.source_id == copy.id && node.payload_included));
    assert_eq!(std::fs::read(&source.manifest.path).unwrap(), before);
    assert!(files::load(std::path::Path::new(&copy.manifest.path), MAX_OUTPUT_BYTES).is_ok());
}
