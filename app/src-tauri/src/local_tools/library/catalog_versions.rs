use super::{decode, records, registrations, revision, value, Catalog, Document, LegacyDocument};
use super::super::types::{now, Registration, MAX_TOOLS};
use crate::local_tools::{contract::json_bytes, session::new_id};
use serde::{Deserialize, Serialize};

const MAX_CHANGES: usize = 200;
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct ActiveVersion { pub tool_id: String, pub registration_id: String, pub high_watermark: u32 }
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct VersionChange {
    pub id: String, pub tool_id: String, pub from_id: String, pub to_id: String,
    pub kind: String, pub reason: String, pub at: u64,
}
pub(super) fn encode_document(document: &Document) -> Result<Vec<u8>, String> {
    if document.schema_version == 1 {
        json_bytes(&LegacyDocument { schema_version: 1, tools: document.tools.clone(), runs: document.runs.clone() })
    } else { json_bytes(document) }
}
pub(super) fn decode_document(text: &str) -> Result<Document, String> {
    let raw: serde_json::Value = serde_json::from_str(text).map_err(|_| "工具索引 JSON 损坏，已隔离；不会自动重建或删除资产")?;
    match raw.get("schemaVersion").and_then(serde_json::Value::as_u64) {
        Some(1) => {
            let old: LegacyDocument = serde_json::from_value(raw).map_err(|_| "旧工具索引结构损坏，未迁移")?;
            Ok(Document { schema_version: 1, tools: old.tools, runs: old.runs, ..Default::default() })
        }
        Some(2) => {
            let document: Document = serde_json::from_value(raw).map_err(|_| "版本索引结构损坏或缺少活动版本/审计字段，已隔离")?;
            if document.active.len() > MAX_TOOLS || document.changes.len() > MAX_CHANGES { return Err("版本索引超过明确上限".into()); }
            let mut ids = std::collections::HashSet::new();
            for active in &document.active {
                if !ids.insert(&active.tool_id) || !(1..=99).contains(&active.high_watermark) { return Err("活动指针重复或版本高水位无效".into()); }
                let entry = active_entry(&document, &active.tool_id)?;
                if entry.version > active.high_watermark || registrations(&document).into_iter().flatten()
                    .any(|entry| entry.tool_id == active.tool_id && entry.version > active.high_watermark) { return Err("活动版本高水位低于已登记版本".into()); }
            }
            let mut changes = std::collections::HashSet::new();
            if document.changes.iter().any(|entry| entry.id.is_empty() || !changes.insert(&entry.id) || entry.reason.trim().is_empty()
                || entry.reason.len() > 4000 || !super::super::types::digest(&entry.from_id) || !super::super::types::digest(&entry.to_id)
                || !["activate", "switch", "rollback", "import", "purgeStarted", "purgeFinished", "purgePartial"].contains(&entry.kind.as_str())) {
                return Err("版本审计结构或身份无效".into());
            }
            Ok(document)
        }
        _ => Err("工具索引版本不受支持，未迁移或覆盖".into()),
    }
}
pub(super) fn active_entry(document: &Document, tool_id: &str) -> Result<Registration, String> {
    let versions: Vec<_> = registrations(document).into_iter().filter_map(Result::ok).filter(|entry| entry.tool_id == tool_id).collect();
    let active: Vec<_> = document.active.iter().filter(|item| item.tool_id == tool_id).collect();
    let selected = if active.is_empty() && versions.len() == 1 { versions[0].id.as_str() }
        else if active.len() == 1 { active[0].registration_id.as_str() }
        else { return Err("同标识存在多个独立登记或活动指针损坏，不能猜测当前版本".into()); };
    let matching: Vec<_> = document.tools.iter().filter(|item| item.get("id").and_then(serde_json::Value::as_str) == Some(selected)).collect();
    if matching.len() != 1 { return Err("活动版本不存在、损坏或重复，未切换".into()); }
    let entry: Registration = decode(matching[0])?;
    entry.validate()?;
    if entry.tool_id != tool_id { return Err("活动版本跨工具，拒绝使用".into()); }
    Ok(entry)
}
impl Catalog<'_> {
    pub fn import_copy(&self, entry: &Registration, expected_revision: &str, high_watermark: u32) -> Result<(), String> {
        entry.validate()?;
        let ledger = self.load()?;
        if revision(&ledger.raw) != expected_revision || !(entry.version..=99).contains(&high_watermark) { return Err("导入索引已变化或版本高水位无效".into()); }
        let mut document = ledger.document?;
        if document.tools.len() >= MAX_TOOLS || document.changes.len() >= MAX_CHANGES || document.tools.iter().any(|value|
            value.get("id").and_then(serde_json::Value::as_str) == Some(&entry.id)
            || value.get("toolId").and_then(serde_json::Value::as_str) == Some(&entry.tool_id)) {
            return Err("同标识工具已存在或登记/审计已满；只允许显式新副本，不覆盖或合并旧工具".into());
        }
        document.schema_version = 2; document.tools.push(value(entry)?);
        document.active.push(ActiveVersion { tool_id: entry.tool_id.clone(), registration_id: entry.id.clone(), high_watermark });
        document.changes.push(VersionChange { id: new_id(), tool_id: entry.tool_id.clone(), from_id: entry.id.clone(), to_id: entry.id.clone(),
            kind: "import".into(), reason: "用户确认开放包新副本并完成本机重验；原来源链保留在迁移清单".into(), at: now() });
        self.save(&ledger.raw, &document)
    }
    pub fn audit(&self, entry: &Registration, expected_revision: &str, kind: &str, reason: &str) -> Result<(), String> {
        let ledger = self.load()?;
        if revision(&ledger.raw) != expected_revision || reason.is_empty() || reason.len() > 4000 { return Err("审计授权或索引身份已变化".into()); }
        let mut document = ledger.document?;
        if document.schema_version != 2 || document.changes.len() >= MAX_CHANGES { return Err("版本审计容量不足，请先明确清理旧记录".into()); }
        document.changes.push(VersionChange { id: new_id(), tool_id: entry.tool_id.clone(), from_id: entry.id.clone(), to_id: entry.id.clone(),
            kind: kind.into(), reason: reason.into(), at: now() });
        self.save(&ledger.raw, &document)
    }
    pub fn active(&self, tool_id: &str) -> Result<Registration, String> { active_entry(&self.load()?.document?, tool_id) }
    pub fn versions(&self, tool_id: &str) -> Result<Vec<Registration>, String> {
        let document = self.load()?.document?;
        Ok(registrations(&document).into_iter().filter_map(Result::ok).filter(|entry| entry.tool_id == tool_id).collect())
    }
    pub fn changes(&self, tool_id: &str) -> Result<Vec<VersionChange>, String> {
        Ok(self.load()?.document?.changes.into_iter().filter(|entry| entry.tool_id == tool_id).collect())
    }
    pub fn current_revision(&self) -> Result<String, String> { Ok(revision(&self.load()?.raw)) }
    pub fn next_version(&self, tool_id: &str) -> Result<u32, String> {
        let document = self.load()?.document?;
        let highest = self.versions(tool_id)?.iter().map(|entry| entry.version).max().unwrap_or(0);
        let watermark = document.active.iter().filter(|entry| entry.tool_id == tool_id).map(|entry| entry.high_watermark).max().unwrap_or(0);
        highest.max(watermark).checked_add(1).ok_or("版本号溢出".into())
    }
    pub fn activate_version(&self, baseline: &Registration, expected_revision: &str, target: &Registration,
        reason: &str, new_version: bool) -> Result<(), String> {
        target.validate()?;
        if target.tool_id != baseline.tool_id || target.id == baseline.id || reason.trim().is_empty() || reason.len() > 4000 {
            return Err("切换工具、目标或原因无效".into());
        }
        let ledger = self.load()?;
        if revision(&ledger.raw) != expected_revision { return Err("索引/基线已变化，请重新审阅并回归；没有覆盖新记录".into()); }
        let mut document = ledger.document?;
        if active_entry(&document, &baseline.tool_id)?.id != baseline.id { return Err("活动版本已变化；旧基线候选不能激活".into()); }
        if document.changes.len() >= MAX_CHANGES { return Err("版本审计已达 200 条，请确认清理旧审计项后重试".into()); }
        if new_version {
            if document.tools.len() >= MAX_TOOLS || document.tools.iter().any(|item| item.get("id").and_then(serde_json::Value::as_str) == Some(&target.id))
                || target.version != self.next_version(&baseline.tool_id)? {
                return Err("版本登记已满、重复或序号不连续，未切换".into());
            }
            document.tools.push(value(target)?);
        } else {
            let matching: Vec<_> = registrations(&document).into_iter().filter_map(Result::ok).filter(|entry| entry.id == target.id).collect();
            if matching.len() != 1 || json_bytes(&matching[0])? != json_bytes(target)? { return Err("目标版本已变化或不存在".into()); }
        }
        document.schema_version = 2;
        let high_watermark = document.active.iter().filter(|entry| entry.tool_id == baseline.tool_id)
            .map(|entry| entry.high_watermark).max().unwrap_or(baseline.version).max(target.version);
        document.active.retain(|entry| entry.tool_id != baseline.tool_id);
        document.active.push(ActiveVersion { tool_id: target.tool_id.clone(), registration_id: target.id.clone(), high_watermark });
        document.changes.push(VersionChange { id: new_id(), tool_id: target.tool_id.clone(), from_id: baseline.id.clone(), to_id: target.id.clone(),
            kind: if new_version { "activate" } else if target.version < baseline.version { "rollback" } else { "switch" }.into(),
            reason: reason.into(), at: now() });
        self.save(&ledger.raw, &document)
    }
    pub fn clear_change(&self, id: &str, expected_revision: &str, confirmed: bool) -> Result<(), String> {
        let ledger = self.load()?;
        if !confirmed || revision(&ledger.raw) != expected_revision { return Err("审计清理范围未确认或已变化".into()); }
        let mut document = ledger.document?;
        let before = document.changes.len();
        document.changes.retain(|entry| entry.id != id);
        if before - document.changes.len() != 1 { return Err("审计对象不存在或重复，未清理".into()); }
        self.save(&ledger.raw, &document)
    }
    pub fn assert_inactive(&self, id: &str) -> Result<Registration, String> {
        let entry = self.registration(id)?;
        if self.active(&entry.tool_id)?.id == id || records(&self.load()?.document?).into_iter().filter_map(Result::ok)
            .any(|record| record.registration_id == id && record.status == super::super::types::RunStatus::Running) {
            return Err("活动或运行中版本不能删除样本".into());
        }
        Ok(entry)
    }
}
