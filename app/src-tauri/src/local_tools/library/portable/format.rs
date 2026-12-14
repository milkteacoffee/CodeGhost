use super::types::*;
use crate::local_tools::contract::{hash, MAX_FILE_BYTES, MAX_FILES, MAX_SOURCE_BYTES};
use std::collections::{BTreeMap, HashSet};

pub fn digest(value: &str) -> bool { value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte)) }
pub fn reference(source: &crate::local_tools::contract::Source) -> BlobRef { BlobRef { sha256: source.sha256.clone(), bytes: source.bytes } }
pub fn references(case: &Case) -> Vec<&BlobRef> {
    let mut result: Vec<_> = case.inputs.iter().collect();
    for expected in std::iter::once(&case.expected).chain(case.revisions.iter().map(|item| &item.previous)) {
        if let Expected::Output { blob } = expected { result.push(blob); }
    }
    result
}
pub fn parse(bytes: &[u8]) -> Result<Package, String> {
    if bytes.len() > MAX_PACKAGE { return Err("开放包超过 32 MiB，未解析或执行".into()); }
    let package: Package = serde_json::from_slice(bytes).map_err(|error| format!("开放包结构/字段不受支持：{error}"))?;
    validate(&package)?; Ok(package)
}
pub fn validate(package: &Package) -> Result<(), String> {
    if package.schema_version != 1 || package.format != "codeghost-open-tool-v1" {
        return Err("开放包格式不兼容。本机支持 codeghost-open-tool-v1，请从来源设备重新导出兼容包或升级接收端。".into());
    }
    if package.engine != "csv-rules-v1" || package.contract.schema_version != 1 {
        return Err("CSV 规则引擎或规则版本不兼容。本机支持 csv-rules-v1 和规则版本 1，未转换或执行。".into());
    }
    if package.runtime != "node-22-or-24-builtins-v1" {
        return Err("独立运行环境声明不兼容。仅接受 Node 22 或 24 内置模块版本 1，未安装依赖。".into());
    }
    package.contract.validate()?;
    if !["UNLICENSED", "CC0-1.0", "MIT"].contains(&package.license.as_str()) {
        return Err("开放包许可声明不受支持，请在来源设备核对许可。".into());
    }
    if !digest(&package.source_id) || !(1..=99).contains(&package.version) || package.high_watermark < package.version || package.high_watermark > 99 {
        return Err("来源标识或版本序列无效，请核对原始导出包。".into());
    }
    if package.cases.len() < 2 || package.cases.len() > 16 || package.blobs.is_empty() || package.blobs.len() > 224 {
        return Err("开放案例/内容数量不受支持".into());
    }
    let mut blobs = BTreeMap::new(); let mut bytes = 0_usize;
    for blob in &package.blobs {
        if !digest(&blob.sha256) || blob.name != format!("{}.csv", blob.sha256) || blob.bytes > MAX_FILE_BYTES
            || blobs.insert(&blob.sha256, blob.bytes).is_some() { return Err("内容名称、路径、数量或散列重复/无效".into()); }
        bytes = bytes.checked_add(blob.bytes).ok_or("内容大小溢出")?;
        if bytes > MAX_SOURCE_BYTES { return Err("样本内容超过 12 MiB".into()); }
        if let Some(content) = &blob.content {
            if content.len() != blob.bytes || hash(content.as_bytes()) != blob.sha256 { return Err("嵌入内容长度或散列不符".into()); }
        }
    }
    validate_cases(package, &blobs)?; validate_lineage(package)
}
fn validate_cases(package: &Package, blobs: &BTreeMap<&String, usize>) -> Result<(), String> {
    use super::super::maintenance::types::CaseRole;
    let mut ids = HashSet::new(); let mut used = HashSet::new(); let mut total = 0_usize;
    let mut ordinary = HashSet::new(); let mut holdout = Vec::new();
    for case in &package.cases {
        if case.id.is_empty() || case.id.len() > 128 || !ids.insert(&case.id) || case.label.trim().is_empty()
            || case.label.len() > 160 || !digest(&case.origin_version) || case.inputs.is_empty() || case.inputs.len() > MAX_FILES
            || case.revisions.len() > 5 || case.revisions.iter().any(|item| item.reason.trim().is_empty() || item.reason.len() > 4000 || item.at > 9_007_199_254_740_991) {
            return Err("案例、角色、期望历史或标识无效".into());
        }
        for source in &case.inputs {
            if case.role == CaseRole::Holdout { holdout.push(&source.sha256); } else { ordinary.insert(&source.sha256); }
        }
        for source in references(case) {
            if blobs.get(&source.sha256).copied() != Some(source.bytes) { return Err("案例引用缺失、越界或大小不符".into()); }
            used.insert(&source.sha256); total = total.checked_add(source.bytes).ok_or("案例字节数溢出")?;
        }
    }
    if total > MAX_SOURCE_BYTES || used.len() != blobs.len() || holdout.is_empty() || ordinary.is_empty()
        || holdout.iter().any(|sha| ordinary.contains(sha)) { return Err("案例总量超限、含未引用内容或保留样本不独立".into()); }
    Ok(())
}
fn validate_lineage(package: &Package) -> Result<(), String> {
    if package.lineage.is_empty() || package.lineage.len() > 200 { return Err("版本链数量无效".into()); }
    let mut ids = BTreeMap::new();
    for item in &package.lineage {
        if !digest(&item.source_id) || item.parent_id.as_deref().is_some_and(|id| !digest(id) || id == item.source_id)
            || item.version == 0 || item.version > package.high_watermark || ids.insert(&item.source_id, item).is_some()
            || item.payload_included != (item.source_id == package.source_id) { return Err("版本来源链无效或伪称包含历史载荷".into()); }
    }
    if ids.get(&package.source_id).is_none_or(|item| item.version != package.version) { return Err("缺少当前版本来源".into()); }
    for item in &package.lineage {
        let mut seen = HashSet::new(); let mut current = Some(item);
        while let Some(node) = current {
            if !seen.insert(&node.source_id) { return Err("版本链循环".into()); }
            current = node.parent_id.as_ref().and_then(|id| ids.get(id).copied());
        }
    }
    Ok(())
}
