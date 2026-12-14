use super::WorkspaceIndex;
use crate::code_index_types::{IndexPage, ReferenceInfo};
use std::collections::HashSet;

const NOTE: &str = "syntactic排除注释和字符串，但未区分同名作用域；textual可能包含注释和字符串；不等同于语言服务器语义引用";

impl WorkspaceIndex {
    pub(crate) fn references_page(
        &mut self,
        symbol: &str,
        limit: usize,
    ) -> Result<IndexPage<ReferenceInfo>, String> {
        let limit = limit.clamp(1, 500);
        let key = serde_json::to_string(&(symbol, limit)).map_err(|error| error.to_string())?;
        self.invalidate_stale_symbol_query_cache();
        if self.query_cache_is_current() {
            if let Some((items, total)) = self.reference_query_cache.get(&key) {
                if self.query_cache_is_current() {
                    return Ok(IndexPage::from_page(
                        items,
                        total,
                        limit,
                        self.status(),
                        NOTE,
                    ));
                }
                self.invalidate_stale_symbol_query_cache();
            }
        }
        let results = match self.collect_references(symbol) {
            Ok(results) => results,
            Err(error) => {
                self.disable_query_caches();
                return Err(error);
            }
        };
        let total = results.len();
        let items = results.into_iter().take(limit).collect::<Vec<_>>();
        if self.query_cache_is_current() {
            self.reference_query_cache.insert(key, items.clone(), total);
        }
        Ok(IndexPage::from_page(
            items,
            total,
            limit,
            self.status(),
            NOTE,
        ))
    }

    fn collect_references(&mut self, symbol: &str) -> Result<Vec<ReferenceInfo>, String> {
        #[cfg(test)]
        {
            self.reference_scans += 1;
        }
        let mut results = Vec::new();
        let paths: Vec<_> = self.sources.keys().cloned().collect();
        for relative_path in paths {
            let parsed = self.parsed(&relative_path)?;
            let definitions: HashSet<_> = parsed
                .symbols
                .iter()
                .filter(|item| item.name == symbol)
                .map(|item| (item.line, item.column))
                .collect();
            if let Some(identifiers) = &parsed.identifiers {
                for identifier in identifiers
                    .iter()
                    .filter(|identifier| identifier.name(&parsed.source) == symbol)
                {
                    let (preview, preview_omitted_chars) =
                        crate::symbol_tree::reference_preview(&parsed.source, identifier);
                    results.push(ReferenceInfo {
                        relative_path: relative_path.clone(),
                        line: identifier.line,
                        column: identifier.column,
                        preview,
                        preview_omitted_chars,
                        is_definition: definitions.contains(&(identifier.line, identifier.column)),
                        confidence: "syntactic".into(),
                    });
                }
            } else {
                results.extend(textual_references(
                    &parsed.source,
                    &relative_path,
                    symbol,
                    &definitions,
                ));
            }
        }
        results.sort_by_key(|item| {
            (
                !item.is_definition,
                item.relative_path.clone(),
                item.line,
                item.column,
            )
        });
        Ok(results)
    }
}

fn textual_references(
    content: &str,
    relative: &str,
    symbol: &str,
    definitions: &HashSet<(usize, usize)>,
) -> Vec<ReferenceInfo> {
    static IDENTIFIERS: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let matcher = IDENTIFIERS.get_or_init(|| regex::Regex::new(r"[\p{L}\p{N}_$]+").unwrap());
    let mut references = Vec::new();
    for (offset, line) in content.lines().enumerate() {
        for found in matcher
            .find_iter(line)
            .filter(|found| found.as_str() == symbol)
        {
            let column = line[..found.start()].encode_utf16().count() + 1;
            let preview = line.trim();
            references.push(ReferenceInfo {
                relative_path: relative.into(),
                line: offset + 1,
                column,
                preview: preview.chars().take(300).collect(),
                preview_omitted_chars: preview.chars().count().saturating_sub(300),
                is_definition: definitions.contains(&(offset + 1, column)),
                confidence: "textual".into(),
            });
        }
    }
    references
}
