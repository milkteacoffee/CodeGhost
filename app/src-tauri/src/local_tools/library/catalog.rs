use super::super::contract::hash;
use super::super::files;
use super::types::*;
use crate::persistent_kv::PersistentKvStore;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
#[path = "catalog_versions.rs"]
mod versions;
pub use versions::VersionChange;

#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Document {
    schema_version: u32, tools: Vec<Value>, runs: Vec<Value>,
    active: Vec<versions::ActiveVersion>, changes: Vec<VersionChange>,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct LegacyDocument { schema_version: u32, tools: Vec<Value>, runs: Vec<Value> }
struct Ledger { raw: Option<String>, document: Result<Document, String> }
pub struct Catalog<'a>(pub &'a PersistentKvStore);

fn revision(raw: &Option<String>) -> String {
    let mut bytes = vec![u8::from(raw.is_some())];
    if let Some(value) = raw { bytes.extend_from_slice(value.as_bytes()); }
    hash(&bytes)
}
fn entry_key(value: &Value) -> String { hash(value.to_string().as_bytes()) }
fn value<T: Serialize>(item: &T) -> Result<Value, String> {
    serde_json::to_value(item).map_err(|_| "工具索引序列化失败".into())
}
fn decode<T: serde::de::DeserializeOwned>(item: &Value) -> Result<T, String> {
    serde_json::from_value(item.clone()).map_err(|error| format!("记录结构损坏：{error}"))
}
fn registrations(document: &Document) -> Vec<Result<Registration, String>> {
    document.tools.iter().map(|item| { let entry: Registration = decode(item)?; entry.validate()?; Ok(entry) }).collect()
}
fn records(document: &Document) -> Vec<Result<RunRecord, String>> {
    document.runs.iter().map(|item| { let entry: RunRecord = decode(item)?; entry.validate()?; Ok(entry) }).collect()
}

impl Catalog<'_> {
    fn load(&self) -> Result<Ledger, String> {
        let raw = self.0.get(CATALOG_KEY)?;
        let document = match raw.as_deref() {
            None => Ok(Document { schema_version: 1, ..Default::default() }),
            Some(text) if text.len() > MAX_CATALOG_BYTES => Err("工具索引超过 4 MiB，已停止使用；文件资产没有删除".into()),
            Some(text) => versions::decode_document(text)
                .and_then(|document| {
                    if document.tools.len() > MAX_TOOLS || document.runs.len() > MAX_RUNS {
                        return Err("工具索引版本或数量不受支持，已隔离".into());
                    }
                    Ok(document)
                }),
        };
        Ok(Ledger { raw, document })
    }
    fn save(&self, raw: &Option<String>, document: &Document) -> Result<(), String> {
        let bytes = versions::encode_document(document)?;
        if bytes.len() > MAX_CATALOG_BYTES { return Err("工具索引达到 4 MiB；请确认清理部分历史后再操作，不会自动丢记录".into()); }
        let text = String::from_utf8(bytes).map_err(|_| "索引编码失败")?;
        if !self.0.compare_exchange(CATALOG_KEY, raw.as_deref(), Some(&text))?.swapped {
            return Err("工具库已被其他操作更新，请刷新；没有覆盖新记录".into());
        }
        Ok(())
    }
    fn mutate(&self, change: impl FnOnce(&mut Document) -> Result<(), String>) -> Result<(), String> {
        let ledger = self.load()?;
        let mut document = ledger.document?;
        change(&mut document)?;
        self.save(&ledger.raw, &document)
    }
    pub fn registration(&self, id: &str) -> Result<Registration, String> {
        let document = self.load()?.document?;
        let entries: Vec<_> = document.tools.iter().filter(|item| item.get("id").and_then(Value::as_str) == Some(id)).collect();
        if entries.len() != 1 { return Err("工具登记不存在、损坏或标识重复；请重新登记可信首版本".into()); }
        let entry: Registration = decode(entries[0])?;
        entry.validate()?;
        Ok(entry)
    }
    pub fn register(&self, entry: &Registration) -> Result<(), String> {
        entry.validate()?;
        self.mutate(|document| {
            if document.tools.iter().any(|item| item.get("id").and_then(Value::as_str) == Some(&entry.id)) {
                return Err("此首版本已登记；不会覆盖旧登记，请从列表使用或先确认移除损坏登记".into());
            }
            if document.tools.len() >= MAX_TOOLS { return Err("已达到 50 个登记；请明确移除不需要的登记，不会自动淘汰".into()); }
            document.tools.push(value(entry)?);
            Ok(())
        })
    }
    pub fn append(&self, record: &RunRecord) -> Result<(), String> {
        record.validate()?;
        self.mutate(|document| {
            if !registrations(document).into_iter().flatten().any(|entry| entry.id == record.registration_id) {
                return Err("运行前登记已被移除".into());
            }
            if document.runs.len() >= MAX_RUNS { return Err("已有 200 条运行记录；确认清理历史后再运行，不会静默删记录".into()); }
            if document.runs.iter().any(|item| item.get("id").and_then(Value::as_str) == Some(&record.id)) {
                return Err("运行标识已存在，拒绝重复执行".into());
            }
            document.runs.push(value(record)?);
            Ok(())
        })
    }
    pub fn finish(&self, record: &RunRecord) -> Result<(), String> {
        record.validate()?;
        self.mutate(|document| {
            if document.runs.iter().filter(|item| item.get("id").and_then(Value::as_str) == Some(&record.id)).count() != 1 {
                return Err("运行标识重复或丢失，不能发布成功".into());
            }
            let item = document.runs.iter_mut().find(|item| item.get("id").and_then(Value::as_str) == Some(&record.id))
                .ok_or("运行记录已变化，不能发布成功")?;
            let old: RunRecord = decode(item)?;
            if old.status != RunStatus::Running || old.owner != record.owner || old.candidate_id != record.candidate_id {
                return Err("运行记录身份或状态已变化，不能覆盖".into());
            }
            *item = value(record)?;
            Ok(())
        })
    }
    pub fn run(&self, id: &str) -> Result<RunRecord, String> {
        let document = self.load()?.document?;
        let entries: Vec<_> = document.runs.iter().filter(|item| item.get("id").and_then(Value::as_str) == Some(id)).collect();
        if entries.len() != 1 { return Err("运行记录不存在、损坏或标识重复".into()); }
        let record: RunRecord = decode(entries[0])?;
        record.validate()?;
        Ok(record)
    }
    pub fn snapshot(&self, active: Option<&str>) -> Result<LibraryView, String> {
        let ledger = self.load()?;
        let current_revision = revision(&ledger.raw);
        let mut document = match ledger.document {
            Ok(document) => document,
            Err(error) => return Ok(LibraryView { revision: current_revision, tools: vec![], runs: vec![],
                quarantined: vec![], error: Some(error), max_tools: MAX_TOOLS, max_runs: MAX_RUNS }),
        };
        let mut recovered = false;
        for (index, entry) in records(&document).into_iter().enumerate() {
            if let Ok(mut record) = entry {
                if record.status == RunStatus::Running && active != Some(record.owner.as_str()) {
                    record.status = RunStatus::Interrupted;
                    record.ended_at = Some(now());
                    record.error = Some("进程退出或操作异常中断；没有确认最终提交，遗留文件不是成功成果，请核对授权目录".into());
                    document.runs[index] = value(&record)?;
                    recovered = true;
                }
            }
        }
        if recovered { self.save(&ledger.raw, &document)?; }
        let final_raw = if recovered { Some(String::from_utf8(versions::encode_document(&document)?).map_err(|_| "索引编码失败")?) } else { ledger.raw };
        let mut view = LibraryView { revision: revision(&final_raw), tools: vec![], runs: vec![], quarantined: vec![],
            error: None, max_tools: MAX_TOOLS, max_runs: MAX_RUNS };
        populate(&document, &mut view);
        Ok(view)
    }
    pub fn cleanup(&self, request: &Cleanup) -> Result<(), String> {
        if !request.confirmed { return Err("清理范围尚未确认".into()); }
        let ledger = self.load()?;
        if revision(&ledger.raw) != request.revision { return Err("清理对象已变化，请刷新后重新确认".into()); }
        if request.scope == "reset" {
            if ledger.document.is_ok() || request.key != "catalog" { return Err("只有损坏的整份索引可显式重置".into()); }
            if !self.0.compare_exchange(CATALOG_KEY, ledger.raw.as_deref(), None)?.swapped { return Err("索引已变化，未重置".into()); }
            return Ok(());
        }
        let mut document = ledger.document?;
        if request.scope == "tool" && document.active.iter().any(|entry| entry.registration_id == request.key) {
            return Err("请先切换到另一个已验证版本，不能移除活动版本登记".into());
        }
        if request.scope == "tool" && records(&document).into_iter().flatten().any(|entry| entry.registration_id == request.key && entry.status == RunStatus::Running) {
            return Err("其他会话正在使用此版本，不能移除登记".into());
        }
        let entries = match request.scope.as_str() {
            "tool" | "quarantineTool" => &mut document.tools,
            "run" | "quarantineRun" => &mut document.runs,
            _ => return Err("未知清理范围".into()),
        };
        let matches = |item: &Value| if request.scope.starts_with("quarantine") { entry_key(item) == request.key }
            else { item.get("id").and_then(Value::as_str) == Some(&request.key) };
        if !request.scope.starts_with("quarantine") && entries.iter().filter(|item| matches(item)).any(|item|
            decode::<RunRecord>(item).is_ok_and(|record| record.status == RunStatus::Running)) {
            return Err("不能清理运行中的记录".into());
        }
        let before = entries.len();
        entries.retain(|item| !matches(item));
        if entries.len() == before { return Err("清理对象不存在；没有改动索引".into()); }
        self.save(&ledger.raw, &document)
    }
}

fn populate(document: &Document, view: &mut LibraryView) {
    let mut ids = HashMap::new();
    for item in document.tools.iter().chain(&document.runs) {
        if let Some(id) = item.get("id").and_then(Value::as_str) { *ids.entry(id).or_insert(0) += 1; }
    }
    for (index, entry) in registrations(document).into_iter().enumerate() {
        let entry = entry.and_then(|entry| if ids.get(entry.id.as_str()) == Some(&1) { Ok(entry) } else { Err("登记标识重复，已隔离".into()) });
        match entry {
            Ok(registration) => {
                let error = files::reload(&registration.manifest).map(|_| ()).and_then(|_| files::output_root(&registration.root).map(|_| ())).err();
                let active = versions::active_entry(document, &registration.tool_id).is_ok_and(|entry| entry.id == registration.id);
                view.tools.push(ToolCard { registration, error, active });
            }
            Err(error) => quarantine(view, "quarantineTool", &document.tools[index], error),
        }
    }
    for (index, entry) in records(document).into_iter().enumerate() {
        let entry = entry.and_then(|entry| if ids.get(entry.id.as_str()) == Some(&1) { Ok(entry) } else { Err("运行标识重复，已隔离".into()) });
        match entry {
            Ok(record) => view.runs.push(RunView { record, integrity: "notChecked".into(), error: None }),
            Err(error) => quarantine(view, "quarantineRun", &document.runs[index], error),
        }
    }
}

fn quarantine(view: &mut LibraryView, scope: &str, item: &Value, error: String) {
    let key = entry_key(item);
    if let Some(existing) = view.quarantined.iter_mut().find(|entry| entry.scope == scope && entry.key == key) {
        existing.count += 1;
    } else { view.quarantined.push(Quarantined { scope: scope.into(), key, error, count: 1 }); }
}
