use crate::{code_index_types::{IndexStatus, ScanSummary}, index_watch::IndexWatch,
    search_index::SearchIndex, source_files,
    symbols::{CallEdge, ParsedSource, SymbolExtractor}};
use serde::{Deserialize, Serialize};
use std::{collections::HashMap, fs, path::PathBuf, sync::Arc,
    time::{SystemTime, UNIX_EPOCH}};

const MAX_SYMBOL_QUERY_CACHE_ENTRIES: usize = 32;
const MAX_SYMBOL_QUERY_CACHE_BYTES: usize = 2 * 1024 * 1024;
const MAX_SYMBOL_QUERY_CACHE_ENTRY_BYTES: usize = 256 * 1024;
const MAX_CALL_QUERY_CACHE_ENTRIES: usize = 32;
const MAX_CALL_QUERY_CACHE_BYTES: usize = 2 * 1024 * 1024;
const MAX_CALL_QUERY_CACHE_ENTRY_BYTES: usize = 256 * 1024;

#[derive(Clone)]
struct CallQueryEntry {
    key: String,
    edges: Vec<CallEdge>,
    total_edges: usize,
    bytes: usize,
}

#[derive(Clone)]
struct SymbolQueryEntry {
    key: String,
    items: Vec<crate::symbols::SymbolInfo>,
    total: usize,
    bytes: usize,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct SourceStamp {
    #[serde(default)]
    pub content_sha256: String,
    pub modified_ns: u128,
    pub size: u64,
    pub lines: usize,
    pub symbols: usize,
    pub heuristic: bool,
    pub warnings: Vec<String>,
    pub omitted_terms: usize,
}

pub struct IndexedSource {
    pub stamp: SourceStamp,
    pub parsed: Option<Arc<ParsedSource>>,
}

#[derive(Serialize, Deserialize)]
struct Snapshot {
    version: u32,
    root: PathBuf,
    revision: u64,
    sources: HashMap<String, SourceStamp>,
    #[serde(default)]
    updated_ms: u128,
    #[serde(default)]
    source_policy_revision: String,
}

pub struct WorkspaceIndex {
    pub root: PathBuf,
    pub sources: HashMap<String, IndexedSource>,
    pub engine: SearchIndex,
    cache: PathBuf,
    extractor: SymbolExtractor,
    watch: IndexWatch,
    watch_revision: u64,
    revision: u64,
    updated: u128,
    changed: usize,
    scan: ScanSummary,
    notes: Vec<String>,
    rebuild: bool,
    source_policy_revision: String,
    symbol_query_cache: Vec<SymbolQueryEntry>,
    symbol_query_cache_bytes: usize,
    symbol_query_cache_hits: usize,
    symbol_query_cache_misses: usize,
    call_query_cache: Vec<CallQueryEntry>,
    call_query_cache_bytes: usize,
    query_cacheable: bool,
    reference_query_cache: reference_query_cache::ReferenceQueryCache,
    #[cfg(test)]
    symbol_matches: usize,
    #[cfg(test)]
    pub(crate) reference_scans: usize,
    #[cfg(test)]
    call_graph_builds: usize,
    #[cfg(test)]
    fail_refresh: bool,
    #[cfg(test)]
    profile: index_profile::IndexProfile,
}

pub fn modified_ns(metadata: &fs::Metadata) -> u128 {
    metadata.modified().ok().and_then(|value| value.duration_since(UNIX_EPOCH).ok()).map_or(0, |value| value.as_nanos())
}


impl WorkspaceIndex {
    pub fn open(root: PathBuf) -> Result<Self, String> {
        let cache = source_files::cache_directory(&root)?;
        let engine = SearchIndex::open(&cache)?;
        let revision = engine.disk_revision()?;
        let source_policy_revision=source_files::context_policy::revision(&root)?;
        let mut notes = Vec::new();
        let snapshot = match workspace_sources::load_snapshot(&cache) {
            Ok(snapshot) => snapshot,
            Err(error) => { notes.push(error); None }
        };
        let trusted = snapshot.filter(|snapshot| snapshot.version == 3 && snapshot.root == root && snapshot.revision == revision
            && snapshot.source_policy_revision==source_policy_revision
            && snapshot.sources.values().all(|stamp| source_identity::valid_fingerprint(&stamp.content_sha256)));
        let rebuild = trusted.is_none();
        let updated = trusted.as_ref().map_or(0, |snapshot| snapshot.updated_ms);
        let sources = trusted.map_or_else(HashMap::new, |snapshot| snapshot.sources.into_iter()
            .map(|(path, stamp)| (path, IndexedSource { stamp, parsed: None })).collect());
        if rebuild && revision > 0 { notes.push("缓存提交点或工作区不一致，需完整重建；不是空工作区".into()); }
        let watch = IndexWatch::new(&root);
        Ok(Self { root, sources, engine, cache, extractor: SymbolExtractor::default(), watch,
            watch_revision: 0, revision, updated, changed: 0, scan: ScanSummary::default(), notes, rebuild, source_policy_revision,
            symbol_query_cache: Vec::new(), symbol_query_cache_bytes: 0,
            symbol_query_cache_hits: 0, symbol_query_cache_misses: 0,
            call_query_cache: Vec::new(), call_query_cache_bytes: 0, query_cacheable: false,
            reference_query_cache: reference_query_cache::ReferenceQueryCache::default(),
            #[cfg(test)] symbol_matches: 0,
            #[cfg(test)] reference_scans: 0,
            #[cfg(test)] call_graph_builds: 0,
            #[cfg(test)] fail_refresh: false,
            #[cfg(test)] profile: index_profile::IndexProfile::default() })
    }

    pub fn sync(&mut self, force: bool) -> Result<(), String> {
        let result = (|| {
            if source_files::context_policy::revision(&self.root)?!=self.source_policy_revision {
                self.rebuild=true;self.updated=0;self.clear_query_caches();self.query_cacheable=false;
            }
            if self.engine.disk_revision()? != self.revision {
                *self = Self::open(self.root.clone())?;
            }
            if force || self.updated == 0 || self.watch.failed() || self.watch.revision() != self.watch_revision
                || self.engine.disk_revision()? != self.revision {
                self.refresh()?;
            }
            Ok(())
        })();
        if result.is_err() {
            self.clear_query_caches();
            self.query_cacheable = false;
        }
        result
    }

    fn refresh(&mut self) -> Result<(), String> {
        let source_policy_revision=source_files::context_policy::revision(&self.root)?;
        #[cfg(test)]
        if self.fail_refresh { return Err("测试注入索引刷新失败".into()); }
        #[cfg(test)]
        { self.profile = index_profile::IndexProfile::default(); }
        self.query_cacheable = false;
        let prior_watch_revision = self.watch_revision;
        source_files::cache_directory(&self.root)?;
        let observed_revision = self.watch.revision();
        self.scan = ScanSummary::default();
        self.changed = 0;
        if self.rebuild { self.engine.reset()?; }
        let mut previous = std::mem::take(&mut self.sources);
        let jobs = self.scan_sources(&mut previous)?;
        #[cfg(test)] self.profile.record("scan");
        let root = self.root.clone();
        source_batch::load_sources(&root, &jobs, |job, source| self.store_source(job, source))?;
        #[cfg(test)] self.profile.record("loadAndIndex");
        for relative in previous.keys() { self.engine.remove(relative)?; self.changed += 1; }
        if source_files::context_policy::revision(&self.root)?!=source_policy_revision { return Err("索引期间源码编码或检索策略已变化，请重新同步".into()); }
        self.revision = self.engine.commit()?;
        self.source_policy_revision=source_policy_revision;
        self.updated = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |value| value.as_millis());
        #[cfg(test)] self.profile.record("commit");
        if self.rebuild || self.changed > 0 { self.save_snapshot()?; }
        #[cfg(test)] self.profile.record("snapshot");
        self.engine.release_writer()?;
        #[cfg(test)] self.profile.record("releaseWriter");
        self.updated = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |value| value.as_millis());
        self.watch_revision = observed_revision;
        self.rebuild = false;
        self.query_cacheable = self.scan.oversized == 0
            && self.scan.unreadable == 0
            && self.scan.over_budget == 0
            && self.scan.walk_errors == 0
            && !self.watch.failed()
            && self.watch.revision() == observed_revision;
        if self.changed > 0 || observed_revision != prior_watch_revision || !self.query_cacheable {
            self.clear_query_caches();
        }
        #[cfg(test)] self.profile.report(self.sources.len(), self.changed,
            (observed_revision, self.watch.revision(), self.watch.failed()));
        Ok(())
    }

    fn clear_symbol_query_cache(&mut self) {
        self.symbol_query_cache.clear();
        self.symbol_query_cache_bytes = 0;
    }

    fn clear_query_caches(&mut self) {
        self.clear_symbol_query_cache();
        self.call_query_cache.clear();
        self.call_query_cache_bytes = 0;
        self.reference_query_cache.clear();
    }

    pub(crate) fn disable_query_caches(&mut self) {
        self.clear_query_caches();
        self.query_cacheable = false;
    }

    #[cfg(test)]
    pub(crate) fn record_call_graph_build(&mut self) {
        self.call_graph_builds += 1;
    }

    fn query_caches_current(&self) -> bool {
        self.query_cacheable && !self.watch.failed() && self.watch.revision() == self.watch_revision
    }

    pub(crate) fn query_cache_is_current(&self) -> bool {
        self.query_caches_current()
    }

    fn invalidate_stale_symbol_query_cache(&mut self) {
        if self.query_cacheable && (self.watch.failed() || self.watch.revision() != self.watch_revision) {
            self.clear_query_caches();
            self.query_cacheable = false;
        }
    }

    pub(crate) fn cached_call_query(&mut self, key: &str) -> Option<(Vec<CallEdge>, usize)> {
        self.invalidate_stale_symbol_query_cache();
        if !self.query_caches_current() { return None; }
        let position = self.call_query_cache.iter().position(|entry| entry.key == key)?;
        let entry = self.call_query_cache.remove(position);
        let result = (entry.edges.clone(), entry.total_edges);
        self.call_query_cache.push(entry);
        self.query_caches_current().then_some(result)
    }

    pub(crate) fn cache_call_query(&mut self, key: String, edges: Vec<CallEdge>, total_edges: usize) {
        if !self.query_caches_current() { return; }
        let Ok(bytes) = serde_json::to_vec(&(key.as_str(), total_edges, &edges)).map(|value| value.len()) else { return; };
        if bytes > MAX_CALL_QUERY_CACHE_ENTRY_BYTES || !self.query_caches_current() { return; }
        while self.call_query_cache.len() >= MAX_CALL_QUERY_CACHE_ENTRIES
            || self.call_query_cache_bytes + bytes > MAX_CALL_QUERY_CACHE_BYTES
        {
            if self.call_query_cache.is_empty() { break; }
            let oldest = self.call_query_cache.remove(0);
            self.call_query_cache_bytes = self.call_query_cache_bytes.saturating_sub(oldest.bytes);
        }
        if self.call_query_cache_bytes + bytes <= MAX_CALL_QUERY_CACHE_BYTES {
            self.call_query_cache.push(CallQueryEntry { key, edges, total_edges, bytes });
            self.call_query_cache_bytes += bytes;
        }
    }

    #[cfg(test)]
    pub(crate) fn call_cache_stats_for_test(&self) -> (usize, usize, usize) {
        (self.call_query_cache.len(), self.call_query_cache_bytes, self.call_graph_builds)
    }

    #[cfg(test)]
    pub(crate) fn fail_refresh_for_test(&mut self, fail: bool) {
        self.fail_refresh = fail;
    }

    #[cfg(test)]
    pub(crate) fn add_note_for_test(&mut self, note: String) {
        self.notes.push(note);
    }

    #[cfg(test)]
    pub(crate) fn signal_change_for_test(&self) {
        self.watch.signal_change_for_test();
    }

    #[cfg(test)]
    pub(crate) fn fail_watcher_for_test(&self) {
        self.watch.fail_for_test();
    }

    #[cfg(test)]
    pub(crate) fn silence_watcher_for_test(&mut self) {
        self.watch.silence_for_test();
        self.watch_revision = self.watch.revision();
    }

    #[cfg(test)]
    pub(crate) fn clear_call_query_cache_for_test(&mut self) {
        self.call_query_cache.clear();
        self.call_query_cache_bytes = 0;
    }

    pub fn symbols_page(&mut self, query: &str, limit: usize) -> Result<crate::code_index_types::IndexPage<crate::symbols::SymbolInfo>, String> {
        let query = query.trim().to_lowercase();
        let limit = limit.clamp(1, 500);
        self.invalidate_stale_symbol_query_cache();
        let key = serde_json::to_string(&(query.as_str(), limit)).map_err(|error| error.to_string())?;
        if self.query_caches_current() {
            if let Some(position) = self.symbol_query_cache.iter().position(|entry| entry.key == key) {
                let entry = self.symbol_query_cache.remove(position);
                self.symbol_query_cache.push(entry.clone());
                if self.query_caches_current() {
                    self.symbol_query_cache_hits = self.symbol_query_cache_hits.saturating_add(1);
                    let status = self.status();
                    return Ok(crate::code_index_types::IndexPage::from_page(entry.items, entry.total, limit, status,
                        "exact表示语法解析，不代表类型/作用域分析；heuristic是启发式降级"));
                }
                self.invalidate_stale_symbol_query_cache();
            }
        }
        self.symbol_query_cache_misses = self.symbol_query_cache_misses.saturating_add(1);
        #[cfg(test)]
        { self.symbol_matches += 1; }
        let mut results = Vec::new();
        if !query.is_empty() {
            let paths: Vec<_> = self.sources.keys().cloned().collect();
            for path in paths {
                let parsed = match self.parsed(&path) {
                    Ok(parsed) => parsed,
                    Err(error) => {
                        self.clear_query_caches();
                        self.query_cacheable = false;
                        return Err(error);
                    }
                };
                results.extend(parsed.symbols.iter()
                    .filter(|symbol| symbol.name.to_lowercase().contains(&query)).cloned());
            }
        }
        results.sort_by_key(|symbol| (!symbol.name.eq_ignore_ascii_case(&query), symbol.name.len(), symbol.relative_path.clone(), symbol.line, symbol.column));
        let total = results.len();
        let items = results.into_iter().take(limit).collect::<Vec<_>>();
        if self.query_caches_current() {
            if let Ok(bytes) = serde_json::to_vec(&(key.as_str(), total, &items)).map(|value| value.len()) {
                if bytes <= MAX_SYMBOL_QUERY_CACHE_ENTRY_BYTES && self.query_caches_current() {
                    while self.symbol_query_cache.len() >= MAX_SYMBOL_QUERY_CACHE_ENTRIES
                        || self.symbol_query_cache_bytes + bytes > MAX_SYMBOL_QUERY_CACHE_BYTES {
                        if self.symbol_query_cache.is_empty() { break; }
                        let oldest = self.symbol_query_cache.remove(0);
                        self.symbol_query_cache_bytes = self.symbol_query_cache_bytes.saturating_sub(oldest.bytes);
                    }
                    if self.symbol_query_cache_bytes + bytes <= MAX_SYMBOL_QUERY_CACHE_BYTES {
                        self.symbol_query_cache.push(SymbolQueryEntry { key, items: items.clone(), total, bytes });
                        self.symbol_query_cache_bytes += bytes;
                    }
                }
            }
        }
        Ok(crate::code_index_types::IndexPage::from_page(items, total, limit, self.status(),
            "exact表示语法解析，不代表类型/作用域分析；heuristic是启发式降级"))
    }

    pub fn status(&self) -> IndexStatus {
        let mut warnings = self.notes.clone();
        warnings.push("遵循.gitignore；内部缓存、依赖/构建目录、符号链接不扫描；忽略规则排除项不计入枚举数".into());
        if self.watch.failed() { warnings.push("文件监听不可用，查询前全量检查内容指纹；查询延迟可能增加".into()); }
        if self.sources.values().any(|source| !source.stamp.warnings.is_empty()) { warnings.push("部分文件使用启发式或含解析错误，不能据此断言没有符号/调用；可用LSP核验".into()); }
        IndexStatus { workspace_path: self.root.to_string_lossy().into_owned(), files: self.sources.len(),
            lines: self.sources.values().map(|source| source.stamp.lines).sum(),
            symbols: self.sources.values().map(|source| source.stamp.symbols).sum(), changed_files: self.changed,
            last_updated_ms: self.updated, source_bytes: self.sources.values().map(|source| source.stamp.size).sum(),
            symbol_query_cache_hits: self.symbol_query_cache_hits, symbol_query_cache_misses: self.symbol_query_cache_misses,
            scan: self.scan.clone(), skipped_files: self.scan.omitted(), heuristic_files: self.sources.values().filter(|source| source.stamp.heuristic).count(),
            omitted_terms: self.sources.values().map(|source| source.stamp.omitted_terms).sum(), warnings, snapshot_revision: self.revision,
            languages: Vec::new() }
    }

    /// 仅清空本项目的派生搜索数据，不删除项目源码、偏好或其他产品文件。
    pub fn clear(&mut self) -> Result<(), String> {
        self.engine.reset()?;
        self.revision = self.engine.commit()?;
        self.sources.clear(); self.changed = 0; self.updated = 0;
        self.scan = ScanSummary::default(); self.notes.clear(); self.rebuild = true;
        self.query_cacheable = false; self.clear_query_caches();
        self.save_snapshot()?;
        self.engine.release_writer()
    }
}

#[path = "reference_queries.rs"]
mod reference_queries;

#[path = "language_index.rs"]
pub(crate) mod language_index;

#[path = "reference_query_cache.rs"]
mod reference_query_cache;

#[path = "source_batch.rs"]
mod source_batch;

#[path = "source_identity.rs"]
mod source_identity;

#[path = "workspace_sources.rs"]
mod workspace_sources;

#[cfg(test)]
#[path = "index_profile.rs"]
mod index_profile;

#[cfg(test)]
#[path = "workspace_index_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "index_content_identity_tests.rs"]
mod content_identity_tests;

#[cfg(test)]
#[path = "reference_query_tests.rs"]
mod reference_query_tests;
