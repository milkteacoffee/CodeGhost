use super::types::*;
use super::super::{assets, catalog::Catalog, types::{now, Registration}};
use crate::local_tools::{contract::*, files};
use std::collections::HashSet;

pub fn start(catalog: &Catalog<'_>, id: &str, check: &dyn Fn() -> Result<(), String>) -> Result<Data, String> {
    let baseline = catalog.registration(id)?;
    if catalog.active(&baseline.tool_id)?.id != id { return Err("请从当前活动版本开始维护".into()); }
    let loaded = assets::registered(&baseline, check)?;
    let cases = loaded.cases()?;
    Ok(Data { contract: baseline.contract.clone(), baseline_cases: cases.clone(), cases, baseline,
        catalog_revision: catalog.current_revision()?, intent: Intent::default(), destination: None,
        candidate: None, regression: None, review: None, activated: None, trials: 0,
        preview: None, purge_review: None, notice: None, artifacts: vec![], diagnoses: vec![] })
}
pub fn current(catalog: &Catalog<'_>, data: &Data) -> Result<(), String> {
    if catalog.current_revision()? != data.catalog_revision || catalog.active(&data.baseline.tool_id)?.id != data.baseline.id {
        return Err("索引或活动基线已变化，请重新打开维护并重新审阅".into());
    }
    Ok(())
}
pub fn differences(before: &Contract, after: &Contract) -> Result<Vec<RuleDiff>, String> {
    before.validate()?; after.validate()?;
    if before.tool_id != after.tool_id || before.schema_version != after.schema_version || before.policies != after.policies {
        return Err("维护不能更换工具标识、引擎或拒绝政策".into());
    }
    let left = serde_json::to_value(before).map_err(|_| "合同序列化失败")?;
    let right = serde_json::to_value(after).map_err(|_| "合同序列化失败")?;
    Ok([("name", ChangeScope::Name), ("delimiter", ChangeScope::Delimiter), ("fields", ChangeScope::Fields),
        ("output", ChangeScope::Output), ("filters", ChangeScope::Filters), ("uniqueKey", ChangeScope::UniqueKey)]
        .into_iter().filter(|(key, _)| left[key] != right[key]).map(|(key, scope)|
            RuleDiff { scope, before: left[key].clone(), after: right[key].clone() }).collect())
}
pub fn validate_cases(cases: &[Case]) -> Result<(), String> {
    if cases.is_empty() || cases.len() > MAX_CASES { return Err("案例数量必须为 1～16".into()); }
    let mut ids = HashSet::new(); let mut total = 0_usize;
    for case in cases {
        if case.id.is_empty() || case.id.len() > 128 || !ids.insert(&case.id) || case.label.trim().is_empty()
            || case.label.len() > 160 || case.inputs.is_empty() || case.inputs.len() > MAX_FILES || case.revisions.len() > MAX_REVISIONS {
            return Err("案例身份、名称、输入数量或预期历史无效".into());
        }
        let mut identities = HashSet::new();
        for source in sources(case) {
            if source.bytes > MAX_FILE_BYTES || source.path.len() > 4096 || source.sha256.len() != 64 {
                return Err("样本超过 2 MiB 或来源无效".into());
            }
            total = total.checked_add(source.bytes).ok_or("案例总字节数溢出")?;
        }
        for source in case.inputs.iter().chain(expected_source(&case.expected)) {
            if !identities.insert(&source.identity) { return Err("同案例输入/预期必须是不同文件".into()); }
        }
        for revision in &case.revisions {
            if revision.reason.trim().is_empty() || revision.reason.len() > 4000 { return Err("预期历史缺少修改原因".into()); }
        }
    }
    if total > MAX_SOURCE_BYTES { return Err("输入、独立预期及历史预期合计超过 12 MiB".into()); }
    for case in cases.iter().filter(|case| case.role == CaseRole::Holdout) {
        if case.inputs.iter().any(|source| cases.iter().filter(|other| other.id != case.id)
            .any(|other| other.inputs.iter().any(|item| item.sha256 == source.sha256))) {
            return Err("保留样本内容与其他案例相同，不能充当独立验证".into());
        }
    }
    Ok(())
}
pub fn expected_source(expected: &Expectation) -> Option<&Source> {
    match expected { Expectation::Output { source } => Some(source), Expectation::Reject => None }
}
pub fn sources(case: &Case) -> Vec<&Source> {
    case.inputs.iter().chain(expected_source(&case.expected)).chain(case.revisions.iter()
        .filter_map(|revision| expected_source(&revision.previous))).collect()
}
pub fn update(data: &mut Data, draft: Draft) -> Result<(), String> {
    let changes = differences(&data.baseline.contract, &draft.contract)?;
    if draft.intent.notes.len() > 4000 || draft.intent.allowed.len() > 7
        || draft.intent.allowed.iter().enumerate().any(|(index, scope)| draft.intent.allowed[..index].contains(scope)) {
        return Err("变更授权说明或范围无效".into());
    }
    if changes.iter().any(|change| !draft.intent.allowed.contains(&change.scope)) { return Err("草稿改动超出用户明确允许的范围，未采用".into()); }
    if data.cases.iter().any(|case| case.revisions.len() > data.baseline_cases.iter().find(|old| old.id == case.id).map_or(0, |old| old.revisions.len())) &&
        (!draft.intent.allowed.contains(&ChangeScope::Expectations) || draft.intent.compatibility != Compatibility::ExplicitBreaking) {
        return Err("本次已有明确预期修订，不能撤回对应授权而保留修改后的答案".into());
    }
    data.invalidate(); data.contract = draft.contract; data.intent = draft.intent; Ok(())
}
pub fn revise(data: &mut Data, id: &str, expected: Expectation, reason: &str, confirmed: bool) -> Result<(), String> {
    if !confirmed || reason.trim().is_empty() || reason.len() > 4000 || !data.intent.allowed.contains(&ChangeScope::Expectations)
        || data.intent.compatibility != Compatibility::ExplicitBreaking { return Err("预期修订需独立确认、原因和显式不兼容授权".into()); }
    let mut cases = data.cases.clone();
    let case = cases.iter_mut().find(|case| case.id == id).ok_or("案例不存在")?;
    if case.expected == expected || case.revisions.len() >= MAX_REVISIONS { return Err("预期未改变或已达 5 次历史上限".into()); }
    case.revisions.push(ExpectedRevision { previous: case.expected.clone(), reason: reason.into(), at: now() });
    case.expected = expected; validate_cases(&cases)?;
    data.invalidate(); data.cases = cases; Ok(())
}
pub fn freeze(catalog: &Catalog<'_>, data: &Data) -> Result<Candidate, String> {
    current(catalog, data)?; validate_cases(&data.cases)?;
    let _baseline = assets::registered(&data.baseline, &|| Ok(()))?;
    let inherited = _baseline.cases()?;
    for old in &inherited {
        let case = data.cases.iter().find(|case| case.id == old.id).ok_or("不能移除基线案例")?;
        if case.inputs != old.inputs || case.role != old.role || !case.inherited || case.origin_version != old.origin_version
            || case.privacy != old.privacy || case.label != old.label || case.revisions.len() < old.revisions.len()
            || case.revisions[..old.revisions.len()] != old.revisions {
            return Err("基线案例身份或历史被改写".into());
        }
        let original = case.revisions.get(old.revisions.len()).map(|revision| &revision.previous).unwrap_or(&case.expected);
        if original != &old.expected { return Err("预期改动没有独立历史记录".into()); }
    }
    let differences = differences(&data.baseline.contract, &data.contract)?;
    if data.intent.notes.trim().is_empty() || differences.iter().any(|item| !data.intent.allowed.contains(&item.scope)) {
        return Err("请明确修改目标与授权范围".into());
    }
    for role in [CaseRole::NewRule, CaseRole::HistoryError, CaseRole::Holdout] {
        if !data.cases.iter().any(|case| case.role == role && (role == CaseRole::HistoryError || !case.inherited)) {
            return Err("必须加入新规则、历史错误和本次独立保留案例".into());
        }
    }
    let destination = data.destination.clone().ok_or("先选本次新版本的空资产目录")?;
    files::select_output(std::path::Path::new(&destination.path))?;
    let version = catalog.next_version(&data.baseline.tool_id)?;
    if version > MAX_VERSIONS { return Err("最多 99 个版本号，不能回收旧序号".into()); }
    let mut candidate = Candidate { id: String::new(), baseline_id: data.baseline.id.clone(), baseline_version: data.baseline.version,
        catalog_revision: data.catalog_revision.clone(), version, contract: data.contract.clone(), baseline_contract: data.baseline.contract.clone(),
        intent: data.intent.clone(), cases: data.cases.clone(), destination, differences };
    candidate.id = identity(&candidate)?; Ok(candidate)
}
pub fn identity(candidate: &Candidate) -> Result<String, String> {
    let mut copy = candidate.clone(); copy.id.clear();
    let bytes = json_bytes(&copy)?;
    if bytes.len() > MAX_MANIFEST_BYTES / 2 { return Err("候选合同与样本身份超过 256 KiB".into()); }
    Ok(hash(&bytes))
}
pub fn same_registration(left: &Registration, right: &Registration) -> Result<bool, String> {
    Ok(json_bytes(left)? == json_bytes(right)?)
}
