use std::{collections::HashSet, path::Path};
use crate::{code_index_types::{CallGraph, CodeMatch, IndexPage}, indexer::IndexState,
    source_files, search_terms, symbols::CallEdge};

#[cfg(test)]
#[path = "code_search_freshness_tests.rs"]
mod freshness_tests;

impl IndexState {
    pub fn search_code(&self, root: &Path, query: &str, prefix: &str, limit: usize) -> Result<IndexPage<CodeMatch>, String> {
        self.search_code_with_refresh(root, query, prefix, limit, false)
    }

    pub fn search_code_with_refresh(&self, root: &Path, query: &str, prefix: &str, limit: usize, refresh: bool) -> Result<IndexPage<CodeMatch>, String> {
        let prefix = source_files::path_prefix(prefix)?;
        self.with_index(root, refresh, |index| search_page(index, query, &prefix, limit, refresh))
    }

    pub fn calls(&self, root: &Path, symbol: &str, direction: &str, depth: usize, limit: usize) -> Result<CallGraph, String> {
        if symbol.trim().is_empty() || symbol.chars().count() > 128 { return Err("调用图符号需要1–128字符".into()); }
        if !matches!(direction, "incoming" | "outgoing") { return Err("调用方向必须为incoming或outgoing".into()); }
        let symbol = symbol.trim();
        let direction = direction.to_string();
        let max_depth = depth.clamp(1, 4);
        let limit = limit.clamp(1, 200);
        let key = serde_json::to_string(&(symbol, direction.as_str(), max_depth, limit))
            .map_err(|error| error.to_string())?;
        self.with_index(root, true, |index| {
            if let Some((edges, total_edges)) = index.cached_call_query(&key) {
                let status = index.status();
                if index.query_cache_is_current() {
                    return Ok(CallGraph { omitted_edges: total_edges.saturating_sub(edges.len()), edges,
                        total_edges, max_depth, confidence: "syntactic",
                        note: "仅主力五种语言的语法调用；按名称匹配，未解析跨作用域、动态调用或类型，可能混入同名函数；深度外边未展开，省略数仅覆盖已展开候选",
                        index: status });
                }
                index.disable_query_caches();
            }
            #[cfg(test)]
            { index.record_call_graph_build(); }
            let mut all = Vec::new();
            let paths: Vec<_> = index.sources.keys().cloned().collect();
            for path in paths {
                match index.parsed(&path) {
                    Ok(parsed) => all.extend(parsed.calls.iter().cloned()),
                    Err(error) => {
                        index.disable_query_caches();
                        return Err(error);
                    }
                }
            }
            all.sort_by_key(|edge| (edge.relative_path.clone(), edge.line, edge.column));
            let mut frontier = HashSet::from([symbol.to_string()]);
            let mut visited = HashSet::new();
            let mut selected = Vec::new();
            for _ in 0..max_depth {
                let mut next = HashSet::new();
                for (position, edge) in all.iter().enumerate() {
                    if visited.contains(&position) || !frontier.iter().any(|name| matches_edge(edge, name, &direction)) { continue; }
                    visited.insert(position);
                    selected.push(edge.clone());
                    if direction == "outgoing" { next.insert(edge.callee.clone()); }
                    else if let Some(caller) = &edge.caller { next.insert(caller.clone()); }
                }
                if next.is_empty() { break; }
                frontier = next;
            }
            let total_edges = selected.len();
            selected.truncate(limit);
            if index.query_cache_is_current() {
                index.cache_call_query(key.clone(), selected.clone(), total_edges);
            }
            Ok(CallGraph { omitted_edges: total_edges.saturating_sub(selected.len()), edges: selected, total_edges, max_depth,
                confidence: "syntactic", note: "仅主力五种语言的语法调用；按名称匹配，未解析跨作用域、动态调用或类型，可能混入同名函数；深度外边未展开，省略数仅覆盖已展开候选", index: index.status() })
        })
    }
}

fn search_page(index: &mut crate::workspace_index::WorkspaceIndex, query: &str, prefix: &str, limit: usize, refresh: bool) -> Result<IndexPage<CodeMatch>, String> {
    index.check_search_revision()?;
    let matches = index.engine.search(query, prefix, limit)?;
    let words: HashSet<_> = search_terms::tokenize(query).words.into_iter().collect();
    let mut items = Vec::new();
    for (score, path) in matches.items {
        let content = index.read_indexed_source(&path)
            .map_err(|error| format!("检索命中文件{path}无法核对，不能返回陈旧或混合片段：{error}"))?;
        items.push(snippet(&path, score, &content, &words));
    }
    index.check_search_revision()?;
    let freshness = if refresh { "本次已完整扫描允许范围内的源文件内容" }
        else { "快速模式依赖文件监听，未报告的新增、删除或忽略变化可能尚未纳入；需核对时设置refresh=true重新扫描内容" };
    Ok(IndexPage { omitted: matches.total.saturating_sub(items.len()), total: matches.total,
        items, index: index.status(), note: format!("BM25关键词/字段加权检索，不是语义检索；{freshness}；命中片段已核对索引SHA-256，省略行数覆盖文件其余部分；不是多文件原子快照，查询后仍可能发生变更") })
}

fn terminal_name(name: &str) -> &str { name.rsplit(['.', ':']).next().unwrap_or(name) }

fn matches_edge(edge: &CallEdge, symbol: &str, direction: &str) -> bool {
    let candidate = if direction == "incoming" { edge.callee.as_str() } else { edge.caller.as_deref().unwrap_or("") };
    candidate == symbol || terminal_name(candidate) == terminal_name(symbol)
}

fn snippet(path: &str, score: f32, content: &str, words: &HashSet<String>) -> CodeMatch {
    let lines: Vec<_> = content.lines().collect();
    let mut best = (0, 0);
    for (position, line) in lines.iter().enumerate() {
        let hits = search_terms::tokenize(line).words.iter().filter(|word| words.contains(*word)).count();
        if hits > best.1 { best = (position, hits); }
    }
    let start = best.0.saturating_sub(2);
    let end = (best.0 + 3).min(lines.len());
    let excerpt = lines[start..end].join("\n");
    CodeMatch { relative_path: path.into(), score, line: start + 1, end_line: end,
        snippet: excerpt.chars().take(1200).collect(), omitted_chars: excerpt.chars().count().saturating_sub(1200),
        omitted_lines: lines.len().saturating_sub(end - start) }
}
