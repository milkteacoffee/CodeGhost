use serde::{Deserialize, Serialize};

#[derive(Debug, Default, Clone, Serialize, Deserialize)]
pub struct ScanSummary {
    pub non_text: usize,
    pub oversized: usize,
    pub unreadable: usize,
    pub over_budget: usize,
    pub walk_errors: usize,
}

impl ScanSummary {
    pub fn omitted(&self) -> usize { self.non_text + self.oversized + self.unreadable + self.over_budget + self.walk_errors }
}

#[derive(Debug, Clone, Serialize)]
pub struct LanguageIndexSummary {
    pub language: String,
    pub support: &'static str,
    pub files: usize,
    pub symbols: usize,
    pub heuristic_files: usize,
    pub warning_files: usize,
    pub limited_files: usize,
}

#[derive(Debug, Clone, Serialize)]
pub struct IndexStatus {
    pub workspace_path: String,
    pub files: usize,
    pub symbols: usize,
    pub changed_files: usize,
    pub lines: usize,
    pub last_updated_ms: u128,
    pub source_bytes: u64,
    pub symbol_query_cache_hits: usize,
    pub symbol_query_cache_misses: usize,
    pub scan: ScanSummary,
    pub skipped_files: usize,
    pub heuristic_files: usize,
    pub omitted_terms: usize,
    pub warnings: Vec<String>,
    pub snapshot_revision: u64,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub languages: Vec<LanguageIndexSummary>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReferenceInfo {
    pub relative_path: String,
    pub line: usize,
    pub column: usize,
    pub preview: String,
    pub preview_omitted_chars: usize,
    pub is_definition: bool,
    pub confidence: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct IndexPage<Item: Serialize> {
    pub items: Vec<Item>,
    pub total: usize,
    pub omitted: usize,
    pub index: IndexStatus,
    pub note: String,
}

impl<Item: Serialize> IndexPage<Item> {
    pub fn new(items: Vec<Item>, limit: usize, index: IndexStatus, note: &str) -> Self {
        let total = items.len();
        Self::from_page(items, total, limit, index, note)
    }

    pub(crate) fn from_page(mut items: Vec<Item>, total: usize, limit: usize, index: IndexStatus, note: &str) -> Self {
        items.truncate(limit);
        Self { omitted: total.saturating_sub(items.len()), items, total, index, note: note.into() }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct CodeMatch {
    pub relative_path: String,
    pub score: f32,
    pub line: usize,
    pub end_line: usize,
    pub snippet: String,
    pub omitted_lines: usize,
    pub omitted_chars: usize,
}

#[derive(Debug, Serialize)]
pub struct CallGraph {
    pub edges: Vec<crate::symbols::CallEdge>,
    pub total_edges: usize,
    pub omitted_edges: usize,
    pub max_depth: usize,
    pub confidence: &'static str,
    pub note: &'static str,
    pub index: IndexStatus,
}
