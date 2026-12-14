//! 设置页与IDE复用同一索引、项目策略及检索结果，不调用模型。
use crate::{indexer::IndexState, source_files::context_policy};
use serde_json::{json, Value};
use std::{collections::HashSet, path::Path};

/// 当前已有的全文或语法符号检索，阈值为相对本次最高分，不伪装语义概率。
pub fn search(index: &IndexState, root: &Path, query: &str, prefix: &str, limit: usize, refresh: bool)
    -> Result<crate::code_index_types::IndexPage<crate::code_index_types::CodeMatch>, String> {
    use crate::code_index_types::{CodeMatch, IndexPage};
    let policy = context_policy::load(root)?;
    let mut page = if policy.algorithm == "syntax" {
        let prefix = crate::source_files::path_prefix(prefix)?;
        let found = index.symbols_page(root, query, limit.min(100))?;
        let items = found.items.into_iter().filter(|s| prefix.is_empty() || s.relative_path.starts_with(&(prefix.clone()+"/")) || s.relative_path == prefix)
            .map(|s| CodeMatch { relative_path:s.relative_path, score:1.0, line:s.line, end_line:s.end_line,
                snippet:s.signature, omitted_lines:0, omitted_chars:s.signature_omitted_chars }).collect();
        IndexPage::new(items, limit, found.index, "语法符号检索；不是向量检索或完整语义分析")
    } else { index.search_code_with_refresh(root, query, prefix, limit, refresh)? };
    let top = page.items.iter().map(|item| item.score).fold(0.0_f32, f32::max);
    let mut seen = HashSet::new();
    page.items.retain(|item| (top <= 0.0 || item.score / top >= policy.threshold)
        && (!policy.deduplicate || seen.insert((item.relative_path.clone(), item.line, item.end_line))));
    page.note += "；按项目策略去重/筛选，阈值相对于本次最高检索分，不是正确率";
    Ok(page)
}

fn frameworks(root: &Path) -> Vec<&'static str> {
    let mut found = Vec::new();
    if let Ok(source) = crate::source_files::read_source(root,"package.json") {
        if let Ok(value) = serde_json::from_str::<Value>(&source) {
            for (key,label) in [("react","React"),("next","Next.js"),("vue","Vue"),("svelte","Svelte"),("tailwindcss","Tailwind CSS"),("@angular/core","Angular")] {
                if ["dependencies","devDependencies"].iter().any(|section| value[*section].get(key).is_some()) { found.push(label); }
            }
        }
    }
    for name in ["pyproject.toml","requirements.txt"] {
        if let Ok(source) = crate::source_files::read_source(root,name) {
            for (key,label) in [("fastapi","FastAPI"),("django","Django"),("flask","Flask")] {
                if source.lines().any(|line| { let line=line.trim().to_lowercase(); !line.starts_with('#') && (line.starts_with(key) || line.starts_with(&format!("\"{key}"))) }) && !found.contains(&label) { found.push(label); }
            }
        }
    }
    found
}

/// 仅显式操作可以重建/清理索引或保存项目规则；调用方负责项目写租约。
pub fn execute(index: &IndexState, root: &Path, payload: &Value) -> Result<Value, String> {
    let command = payload.get("command").and_then(Value::as_str).unwrap_or("status");
    if command == "savePolicy" {
        let policy = serde_json::from_value(payload.get("policy").cloned().ok_or("缺少检索策略")?).map_err(|_| "检索策略格式无效")?;
        context_policy::save(root, policy, payload.get("revision").and_then(Value::as_str).ok_or("缺少设置修订")?)?;
        // 规则缩小后立即清除旧派生内容，下一次检索再按新规则构建。
        index.cached_status(root, true)?;
    } else if !matches!(command,"status"|"rebuild"|"clear"|"preview") { return Err("代码智能操作无效".into()); }
    let policy = context_policy::load(root)?;
    let results = if command == "preview" { Some(search(index,root,payload.get("query").and_then(Value::as_str).ok_or("请填写检索词")?,"",10,true)?) } else { None };
    let status = if command == "rebuild" { index.refresh(root)? } else { index.cached_status(root, command == "clear")? };
    Ok(json!({"workspacePath":root.to_string_lossy(),"index":status,"policy":policy,"policyRevision":context_policy::revision(root)?,
        "frameworks":frameworks(root),"results":results,"vectorAvailable":false,"networkRequests":0}))
}
