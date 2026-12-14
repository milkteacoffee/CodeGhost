//! 项目事实的追加版本库。候选不替换已生效版本，审核/恢复/停用均追加新版本。
use crate::{history_catalog as data, persistent_kv_process_lock::StoreProcessLock};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::BTreeMap, fs, io::Write, path::Path};

#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct FactHead { versions: Vec<String>, active_version: Option<usize> }
#[derive(Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Ledger { facts: BTreeMap<String, FactHead> }

fn string<'a>(value: &'a Value, key: &str, maximum: usize) -> Result<&'a str, String> {
    value[key].as_str().filter(|text| !text.trim().is_empty() && text.chars().count() <= maximum)
        .ok_or_else(|| format!("事实字段{key}为空或超限"))
}
fn load(path: &Path) -> Result<Ledger, String> {
    if !path.exists() { return Ok(Ledger::default()); }
    data::unlinked(path)?;
    let info = fs::symlink_metadata(path).map_err(|e| e.to_string())?;
    if info.file_type().is_symlink() || !info.is_file() || info.len() > data::MAX_PAGE_BYTES { return Err("事实目录不安全或超限".into()); }
    serde_json::from_slice(&fs::read(path).map_err(|e| e.to_string())?).map_err(|_| "事实目录损坏，未覆盖".into())
}
fn value(root: &Path, head: &FactHead, version: usize) -> Result<Value, String> {
    let digest = head.versions.get(version.checked_sub(1).ok_or("事实版本无效")?).ok_or("事实版本不存在")?;
    crate::memory_document::read_fact(root, digest)
}
pub fn dispatch(root: &Path, operation: &str, args: &Value) -> Result<Value, String> {
    let workspace = data::workspace(string(args, "workspacePath", 32768)?);
    let dir = data::directory(root, "facts")?;
    let _lock = StoreProcessLock::acquire(&dir)?;
    let path = dir.join(format!("{}.json", data::hash(workspace.as_bytes())));
    let mut ledger = load(&path)?;
    match operation {
        "facts_list" | "facts_active" => {
            let offset = args["offset"].as_u64().unwrap_or(0) as usize;
            let snapshot = data::hash(&serde_json::to_vec(&ledger).map_err(|e|e.to_string())?);
            if offset > 0 && args["snapshot"] != snapshot { return Err("FACT_SNAPSHOT_CHANGED: 事实列表已更新，请从首页重新读取，未混合两个版本".into()); }
            let limit = args["limit"].as_u64().unwrap_or(20).clamp(1, 50) as usize;
            let mut items = Vec::new();
            for (id, head) in ledger.facts.iter().skip(offset).take(limit) {
                if operation == "facts_active" {
                    if let Some(version) = head.active_version {
                        let record = value(root, head, version)?;
                        if record["state"] != "active" || record["id"] != *id { return Err("生效事实索引损坏，未注入候选".into()); }
                        items.push(record);
                    }
                } else {
                    items.push(json!({"id":id,"latest":value(root,head,head.versions.len())?,
                        "active":head.active_version.map(|version|value(root,head,version)).transpose()?}));
                }
            }
            let next = offset + limit;
            Ok(json!({"items":items,"nextOffset":if next<ledger.facts.len(){Some(next)}else{None},"total":ledger.facts.len(),"snapshot":snapshot}))
        }
        "facts_versions" => {
            let id = string(args, "id", 120)?;
            let head = ledger.facts.get(id).ok_or("事实不存在")?;
            let before = args["beforeVersion"].as_u64().unwrap_or(head.versions.len() as u64 + 1) as usize;
            let end = before.saturating_sub(1).min(head.versions.len());
            let start = end.saturating_sub(10);
            let items = (start+1..=end).rev().map(|version|value(root,head,version)).collect::<Result<Vec<_>,_>>()?;
            Ok(json!({"items":items,"nextBeforeVersion":if start>0{Some(start+1)}else{None}}))
        }
        "facts_commit" | "facts_propose" => {
            let id = string(args, "id", 120)?.to_string();
            let title = string(args, "title", 100)?;
            let content = string(args, "content", 4000)?;
            let reason = string(args, "reason", 500)?;
            let expected = args["expectedVersion"].as_u64().ok_or("缺少事实版本前像")? as usize;
            let head = ledger.facts.entry(id.clone()).or_default();
            if head.versions.len() != expected { return Err("FACT_CONFLICT: 事实已被更新，请载入最新版本；草稿未覆盖".into()); }
            let state = if operation == "facts_propose" { "candidate" } else {
                let state = string(args, "state", 20)?;
                if !["active","retired","deleted","candidate"].contains(&state) { return Err("事实状态无效".into()); }
                state
            };
            let source = if operation == "facts_propose" {
                json!({"kind":"model","ref":string(args,"sessionId",256)?})
            } else {
                let source = &args["source"];
                if !["user","history","file","model"].contains(&string(source,"kind",16)?) { return Err("事实来源类型无效".into()); }
                string(source,"ref",1024)?;
                if source["kind"] == "model" && state == "active" { return Err("模型候选须由用户审核并保留审核来源".into()); }
                source.clone()
            };
            if state == "active" && source["kind"] != "user" {
                return Err("事实生效必须保留本次用户确认来源，模型或历史线索不能自行升格".into());
            }
            let version = expected + 1;
            let record = json!({"id":id,"version":version,"parentVersion":if expected>0{Some(expected)}else{None},
                "title":title,"content":content,"state":state,"source":source,"reason":reason,
                "createdAt":string(args,"createdAt",64)?,"verified":false});
            let digest = crate::memory_document::write_fact(root, &record)?;
            head.versions.push(digest);
            if state == "active" { head.active_version = Some(version); }
            if state == "retired" || state == "deleted" { head.active_version = None; }
            let bytes = serde_json::to_vec(&ledger).map_err(|e|e.to_string())?;
            let mut temp = tempfile::NamedTempFile::new_in(&dir).map_err(|e|e.to_string())?;
            temp.write_all(&bytes).and_then(|_|temp.as_file().sync_all()).map_err(|e|e.to_string())?;
            temp.persist(path).map_err(|e|e.to_string())?;
            Ok(record)
        }
        _ => Err("未知事实操作".into()),
    }
}
