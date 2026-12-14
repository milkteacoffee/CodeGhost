use super::{candidate, regression::{self, LoadedCases}, types::*};
use super::super::{assets::same_path, types::{now, Registration}};
use crate::local_tools::{contract::*, files};
use std::collections::{BTreeMap, HashSet};
use std::path::Path;

pub struct Validated { pub manifest: files::Loaded, pub version: Manifest, pub root: files::OutputRoot, _assets: Vec<files::Loaded> }
pub fn transform(cases: &[Case], mut map: impl FnMut(&Source, &str) -> Result<Source, String>) -> Result<Vec<Case>, String> {
    let mut copies = cases.to_vec();
    for (index, case) in copies.iter_mut().enumerate() {
        for (number, source) in case.inputs.iter_mut().enumerate() { *source = map(source, &format!("case-{index}-input-{number}.csv"))?; }
        if let Expectation::Output { source } = &mut case.expected { *source = map(source, &format!("case-{index}-expected.csv"))?; }
        for (number, revision) in case.revisions.iter_mut().enumerate() {
            if let Expectation::Output { source } = &mut revision.previous { *source = map(source, &format!("case-{index}-previous-{number}.csv"))?; }
        }
    }
    Ok(copies)
}
pub fn read(path: &Path, check: &dyn Fn() -> Result<(), String>) -> Result<Validated, String> {
    check()?;
    let manifest = files::load(path, MAX_MANIFEST_BYTES)?;
    let version: Manifest = serde_json::from_slice(&manifest.bytes).map_err(|error| format!("维护版本清单结构无效：{error}"))?;
    let candidate = &version.candidate;
    if version.schema_version != 1 || version.kind != "maintained-csv-v1" || version.engine != ENGINE
        || !(2..=MAX_VERSIONS).contains(&version.version) || candidate.version != version.version
        || version.tool_id != candidate.contract.tool_id || version.baseline_id != candidate.baseline_id
        || version.candidate_id != candidate.id || candidate::identity(candidate)? != candidate.id
        || candidate.baseline_version >= version.version || candidate.baseline_contract.tool_id != version.tool_id
        || version.regression.candidate_id != candidate.id || !version.regression.passed
        || version.regression.verification_id != version.verification_id
        || regression::identity(&version.regression)? != version.verification_id
        || !same_path(Path::new(&version.manifest_path), path) || version.destination != candidate.destination {
        return Err("维护版本、候选、基线或回归身份不符".into());
    }
    let differences = candidate::differences(&candidate.baseline_contract, &candidate.contract)?;
    if differences != candidate.differences || differences.iter().any(|item| !candidate.intent.allowed.contains(&item.scope)) {
        return Err("规则差异超出授权或被改写".into());
    }
    candidate::validate_cases(&candidate.cases)?;
    let root = files::output_root(&version.destination)?;
    let parent = path.parent().ok_or("清单目录无效")?;
    if !same_path(parent, Path::new(&root.destination.path)) { return Err("版本清单不在授权资产目录".into()); }
    let prefix = format!("tool-{}-v{}-{}", version.tool_id, version.version, &candidate.id[..12]);
    if manifest.source.name != format!("{prefix}.version.json") { return Err("版本清单文件名与身份不符".into()); }
    let mut expected = HashSet::from(["contract.json".to_string(), "regression.json".into(), "rules.md".into()]);
    transform(&candidate.cases, |source, suffix| { expected.insert(suffix.into()); Ok(source.clone()) })?;
    for (index, report) in version.regression.cases.iter().enumerate() {
        if report.output_sha256.is_some() { expected.insert(format!("case-{index}-result.csv")); }
    }
    if version.artifacts.len() != expected.len() || expected.len() > 256 { return Err("资产数量超限或缺失".into()); }
    let mut assets = BTreeMap::new(); let mut total = manifest.bytes.len();
    for artifact in &version.artifacts {
        check()?;
        let artifact_path = Path::new(&artifact.path); files::validate_path(artifact_path)?;
        if !artifact_path.parent().is_some_and(|directory| same_path(directory, parent)) { return Err("维护资产越界".into()); }
        let suffix = artifact_path.file_name().and_then(|name| name.to_str()).and_then(|name| name.strip_prefix(&format!("{prefix}.")))
            .ok_or("维护资产前缀不符")?;
        if !expected.contains(suffix) || assets.contains_key(suffix) { return Err("维护资产包含未知文件或重复项，读取前拒绝".into()); }
        let limit = if suffix.ends_with(".csv") { MAX_OUTPUT_BYTES } else { MAX_MANIFEST_BYTES };
        let loaded = files::load(artifact_path, limit)?;
        total = total.checked_add(loaded.source.bytes).ok_or("资产总大小溢出")?;
        if total > MAX_ASSET_BYTES || artifact.bytes != loaded.source.bytes || artifact.sha256 != loaded.source.sha256 {
            return Err("维护资产超限或散列改变".into());
        }
        assets.insert(suffix.to_string(), loaded);
    }
    if assets.keys().cloned().collect::<HashSet<_>>() != expected { return Err("维护资产清单不完整".into()); }
    let copies = transform(&candidate.cases, |source, suffix| {
        let loaded = assets.get(suffix).ok_or("缺少保存的案例")?;
        if loaded.source.sha256 != source.sha256 || loaded.source.bytes != source.bytes { return Err("样本副本不符原冻结身份".into()); }
        Ok(loaded.source.clone())
    })?;
    if copies != version.cases || assets["contract.json"].bytes != json_bytes(candidate)?
        || assets["regression.json"].bytes != json_bytes(&version.regression)?
        || assets["rules.md"].bytes != readable_rules(candidate, &version.regression)?.as_bytes() {
        return Err("案例、规则或回归记录被改写".into());
    }
    let loaded = LoadedCases::load(&copies, check)?;
    let (report, outputs) = regression::run(candidate, &copies, &loaded, check)?;
    if report != version.regression { return Err("维护版本独立重验不符原回归".into()); }
    for (index, output) in outputs.iter().enumerate() {
        if let Some(output) = output {
            if assets.get(&format!("case-{index}-result.csv")).map(|file| file.bytes.as_slice()) != Some(output.as_slice()) {
                return Err("保存的回归输出与重验不一致".into());
            }
        }
    }
    check()?;
    Ok(Validated { manifest, version, root, _assets: assets.into_values().collect() })
}
pub fn readable_rules(candidate: &Candidate, report: &Regression) -> Result<String, String> {
    Ok(format!("# {} · v{}\n\n修改目标：{}\n\n允许变化：{:?}\n兼容政策：{:?}\n\n## 可读规则合同\n\n{}\n\n## 旧新差异\n\n{}\n\n## 回归案例与例外\n\n{}\n\n案例中的期望拒绝是明确规则，只有用户能修订预期。全部样本只在本地保存，未自动上传。\n\n未覆盖：{}\n",
        candidate.contract.name, candidate.version, candidate.intent.notes, candidate.intent.allowed, candidate.intent.compatibility,
        String::from_utf8(json_bytes(&candidate.contract)?).map_err(|_| "规则编码失败")?,
        String::from_utf8(json_bytes(&candidate.differences)?).map_err(|_| "差异编码失败")?,
        String::from_utf8(json_bytes(report)?).map_err(|_| "报告编码失败")?, report.uncovered.join("；")))
}
impl Validated {
    pub fn registration(&self) -> Registration {
        Registration { id: self.manifest.source.sha256.clone(), manifest: self.manifest.source.clone(), root: self.root.destination.clone(),
            tool_id: self.version.tool_id.clone(), version: self.version.version, candidate_id: self.version.candidate_id.clone(),
            verification_id: self.version.verification_id.clone(), contract: self.version.candidate.contract.clone(), registered_at: now() }
    }
    pub fn inherited_cases(&self) -> Vec<Case> {
        self.version.cases.iter().cloned().map(|mut case| {
            if !case.inherited { case.origin_version = self.manifest.source.sha256.clone(); }
            case.inherited = true; case
        }).collect()
    }
}
pub fn registered(entry: &Registration, check: &dyn Fn() -> Result<(), String>) -> Result<Validated, String> {
    let loaded = read(Path::new(&entry.manifest.path), check)?;
    let mut current = loaded.registration(); current.registered_at = entry.registered_at;
    if !candidate::same_registration(entry, &current)? { return Err("已登记维护版本身份变化".into()); }
    Ok(loaded)
}
