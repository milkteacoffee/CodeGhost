use super::{format, types::*};
use super::super::maintenance::types as maintained;
use crate::local_tools::{contract::{hash, Contract, Source}, engine};
use std::collections::BTreeMap;

pub fn run(package: &Package, contract: &Contract, bytes: &BTreeMap<String, Vec<u8>>, check: &dyn Fn() -> Result<(), String>) -> Result<Vec<Proof>, String> {
    format::validate(package)?; contract.validate()?;
    let mut proofs = Vec::new();
    for case in &package.cases {
        check()?;
        let inputs = case.inputs.iter().map(|source| bytes.get(&source.sha256).cloned().ok_or("案例内容尚未本机重绑".to_string())).collect::<Result<Vec<_>, _>>()?;
        let result = engine::execute(contract, &inputs, check); check()?;
        let proof = match (&case.expected, result) {
            (Expected::Reject, Err(_)) => Proof { case_id: case.id.clone(), passed: true, rejected: true, output_sha256: None, difference_count: 0 },
            (Expected::Reject, Ok(result)) => Proof { case_id: case.id.clone(), passed: result.output.is_none(), rejected: result.output.is_none(),
                output_sha256: result.output.as_ref().map(|output| hash(output)), difference_count: 0 },
            (Expected::Output { blob }, Ok(result)) => {
                let report = engine::verify(contract, &result, bytes.get(&blob.sha256).ok_or("缺少独立期望")?)?;
                Proof { case_id: case.id.clone(), passed: report.passed, rejected: result.output.is_none(), output_sha256: report.output_sha256, difference_count: report.difference_count }
            }
            (Expected::Output { .. }, Err(_)) => Proof { case_id: case.id.clone(), passed: false, rejected: true, output_sha256: None, difference_count: 0 },
        };
        proofs.push(proof);
    }
    check()?; Ok(proofs)
}
pub fn cases(package: &Package, sources: &BTreeMap<String, Source>) -> Result<Vec<maintained::Case>, String> {
    package.cases.iter().enumerate().map(|(index, case)| Ok(maintained::Case {
        id: case.id.clone(), label: case.label.clone(), role: case.role, inherited: true, origin_version: case.origin_version.clone(),
        inputs: case.inputs.iter().enumerate().map(|(input, _)| sources.get(&format!("case-{index}-input-{input}")).cloned().ok_or("缺少本机样本身份".to_string())).collect::<Result<Vec<_>, _>>()?,
        expected: expectation(&case.expected, sources, &format!("case-{index}-expected"))?, revisions: case.revisions.iter().enumerate().map(|(revision, item)| Ok(maintained::ExpectedRevision {
            previous: expectation(&item.previous, sources, &format!("case-{index}-previous-{revision}"))?, reason: item.reason.clone(), at: item.at,
        })).collect::<Result<Vec<_>, String>>()?, privacy: maintained::Privacy::ApprovedLocal,
    })).collect()
}
fn expectation(expected: &Expected, sources: &BTreeMap<String, Source>, key: &str) -> Result<maintained::Expectation, String> {
    match expected { Expected::Reject => Ok(maintained::Expectation::Reject), Expected::Output { .. } =>
        Ok(maintained::Expectation::Output { source: sources.get(key).cloned().ok_or("缺少本机预期身份")? }) }
}
pub fn source_keys(package: &Package) -> Vec<(String, &BlobRef)> {
    let mut result = Vec::new();
    for (index, case) in package.cases.iter().enumerate() {
        for (input, blob) in case.inputs.iter().enumerate() { result.push((format!("case-{index}-input-{input}"), blob)); }
        if let Expected::Output { blob } = &case.expected { result.push((format!("case-{index}-expected"), blob)); }
        for (revision, item) in case.revisions.iter().enumerate() {
            if let Expected::Output { blob } = &item.previous { result.push((format!("case-{index}-previous-{revision}"), blob)); }
        }
    }
    result
}
