use super::{bundle, candidate, regression::{self, LoadedCases}, types::*};
use super::super::{assets, catalog::Catalog, types::{now, Registration}};
use crate::local_tools::{contract::*, files, session::Operation};
use std::path::Path;

pub fn regress(catalog: &Catalog<'_>, data: &mut Data, id: &str, operation: &mut Operation) -> Result<(), String> {
    data.regression = None; data.review = None;
    candidate::current(catalog, data)?;
    let frozen = data.candidate.as_ref().filter(|candidate| candidate.id == id).ok_or("候选已变化，请重新冻结")?;
    if data.trials >= 3 { return Err("单次维护最多 3 次回归，请关闭后重新审阅；不会自动付费修复".into()); }
    data.trials += 1;
    let loaded = LoadedCases::load(&frozen.cases, &|| operation.check())?;
    let (report, _) = regression::run(frozen, &frozen.cases, &loaded, &|| operation.check())?;
    operation.finish()?; data.regression = Some(report); Ok(())
}
pub fn activate(catalog: &Catalog<'_>, data: &mut Data, candidate_id: &str, verification_id: &str,
    confirmed: bool, operation: &mut Operation) -> Result<Registration, String> {
    if !confirmed { return Err("请独立确认规则、范围、样本影响、费用及未覆盖风险后切换".into()); }
    candidate::current(catalog, data)?;
    let frozen = data.candidate.clone().filter(|item| item.id == candidate_id).ok_or("候选身份已变化")?;
    let accepted = data.regression.as_ref().filter(|item| item.candidate_id == candidate_id
        && item.verification_id == verification_id && item.passed).ok_or("当前完整回归未通过或确认已变化")?;
    if candidate::freeze(catalog, data)?.id != frozen.id { return Err("冻结合同不符当前草稿".into()); }
    let _baseline = assets::registered(&data.baseline, &|| operation.check())?;
    let loaded = LoadedCases::load(&frozen.cases, &|| operation.check())?;
    let (report, outputs) = regression::run(&frozen, &frozen.cases, &loaded, &|| operation.check())?;
    if &report != accepted { return Err("激活前重新回归不符原确认".into()); }
    let root = files::output_root(&frozen.destination)?;
    if files::select_output(Path::new(&frozen.destination.path))? != frozen.destination { return Err("资产目录身份改变".into()); }
    let prefix = format!("tool-{}-v{}-{}", frozen.contract.tool_id, frozen.version, &frozen.id[..12]);
    let mut writer = files::Writer::new(&root);
    let copies = bundle::transform(&frozen.cases, |source, suffix| {
        operation.check()?; writer.write(&format!("{prefix}.{suffix}"), loaded.bytes(source)?)?;
        writer.sources()?.last().cloned().ok_or("写入样本身份丢失".into())
    })?;
    for (index, output) in outputs.iter().enumerate() {
        operation.check()?;
        if let Some(output) = output { writer.write(&format!("{prefix}.case-{index}-result.csv"), output)?; }
    }
    writer.write(&format!("{prefix}.contract.json"), &json_bytes(&frozen)?)?;
    writer.write(&format!("{prefix}.regression.json"), &json_bytes(&report)?)?;
    writer.write(&format!("{prefix}.rules.md"), bundle::readable_rules(&frozen, &report)?.as_bytes())?;
    let path = Path::new(&root.destination.path).join(format!("{prefix}.version.json")).to_string_lossy().to_string();
    let version = Manifest { schema_version: 1, kind: "maintained-csv-v1".into(), engine: ENGINE.into(),
        tool_id: frozen.contract.tool_id.clone(), version: frozen.version, baseline_id: frozen.baseline_id.clone(),
        candidate_id: frozen.id.clone(), verification_id: report.verification_id.clone(), candidate: frozen.clone(),
        cases: copies, regression: report, manifest_path: path, destination: root.destination.clone(), artifacts: writer.artifacts.clone() };
    let manifest_bytes = json_bytes(&version)?;
    if manifest_bytes.len() > MAX_MANIFEST_BYTES || writer.artifacts.iter().map(|item| item.bytes).sum::<usize>()
        .checked_add(manifest_bytes.len()).is_none_or(|size| size > MAX_ASSET_BYTES) { return Err("维护版本资产超限".into()); }
    writer.write(&format!("{prefix}.version.json"), &manifest_bytes)?;
    writer.verify()?;
    let manifest = writer.sources()?.last().cloned().ok_or("清单身份丢失")?;
    let entry = Registration { id: manifest.sha256.clone(), manifest, root: root.destination.clone(), tool_id: version.tool_id,
        version: version.version, candidate_id: version.candidate_id, verification_id: version.verification_id,
        contract: frozen.contract, registered_at: now() };
    operation.commit(|| catalog.activate_version(&data.baseline, &data.catalog_revision, &entry, &data.intent.notes, true))?;
    data.artifacts = writer.commit(); data.activated = Some(entry.clone());
    data.notice = Some("新版本已事务激活，旧资产及运行记录保留。关闭并重新打开后可继续维护。".into());
    Ok(entry)
}
pub fn review_version(catalog: &Catalog<'_>, data: &mut Data, id: &str, operation: &mut Operation) -> Result<(), String> {
    data.review = None;
    candidate::current(catalog, data)?;
    let target = catalog.registration(id)?;
    if target.tool_id != data.baseline.tool_id || target.id == data.baseline.id { return Err("目标须是同工具的另一个登记版本".into()); }
    let validated = assets::registered(&target, &|| operation.check())?;
    let case_count = validated.cases()?.len();
    let warning = "已按目标版本自身保存的全部样本独立重验；不是对当前新业务的兼容承诺。回退不撤销已生成文件，历史仍固定原版本。".to_string();
    let id = hash(&json_bytes(&(&data.baseline.id, &target, &data.catalog_revision, case_count, &warning))?);
    operation.finish()?;
    data.review = Some(VersionReview { id, baseline_id: data.baseline.id.clone(), target, catalog_revision: data.catalog_revision.clone(), case_count, warning });
    Ok(())
}
pub fn switch(catalog: &Catalog<'_>, data: &mut Data, id: &str, reason: &str, confirmed: bool, operation: &mut Operation) -> Result<(), String> {
    if !confirmed { return Err("切换/回退必须单独确认".into()); }
    candidate::current(catalog, data)?;
    let review = data.review.clone().filter(|review| review.id == id).ok_or("版本审阅已失效")?;
    let _target = assets::registered(&review.target, &|| operation.check())?;
    operation.commit(|| catalog.activate_version(&data.baseline, &review.catalog_revision, &review.target, reason, false))?;
    data.activated = Some(review.target);
    data.notice = Some("已切换活动版本；旧成果没有撤销，已有运行仍固定原版本。".into()); Ok(())
}
