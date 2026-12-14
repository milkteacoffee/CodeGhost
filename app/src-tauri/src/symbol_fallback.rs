use crate::symbols::{ParsedSource, Precision, SymbolInfo};
use regex::Regex;
use std::sync::OnceLock;

pub fn parse(source: &str, relative: &str, reason: &str) -> ParsedSource {
    static PATTERNS: OnceLock<Vec<(String, Regex)>> = OnceLock::new();
    let patterns = PATTERNS.get_or_init(|| [
        ("class", r"\bclass\s+([\p{L}_$][\p{L}\p{N}_$]*)"),
        ("interface", r"\binterface\s+([\p{L}_$][\p{L}\p{N}_$]*)"),
        ("struct", r"\bstruct\s+([\p{L}_$][\p{L}\p{N}_$]*)"),
        ("enum", r"\benum\s+([\p{L}_$][\p{L}\p{N}_$]*)"),
        ("trait", r"\btrait\s+([\p{L}_$][\p{L}\p{N}_$]*)"),
        ("function", r"\b(?:fn|function|def|func|fun)\s+([\p{L}_$][\p{L}\p{N}_$]*)"),
        ("function", r"\b(?:const|let|var)\s+([\p{L}_$][\p{L}\p{N}_$]*)\s*=\s*(?:async\s*)?\([^)]*\)\s*=>"),
        ("function", r"(?m)^\s*([A-Za-z_][\w]*)\s*\(\)\s*\{"),
        ("table", r"(?i)\bcreate\s+table\s+([\p{L}_][\p{L}\p{N}_]*)"),
    ].into_iter().map(|(kind, pattern)| (kind.into(), Regex::new(pattern).expect("内置启发式规则必须合法"))).collect());
    let mut parsed = ParsedSource { source: source.into(), ..ParsedSource::default() };
    if !reason.is_empty() { parsed.warnings.push(reason.into()); }
    for (kind, pattern) in patterns {
        for captures in pattern.captures_iter(source) {
            let name = captures.get(1).unwrap();
            let line = source[..name.start()].bytes().filter(|byte| *byte == b'\n').count() + 1;
            let start = source[..name.start()].rfind('\n').map_or(0, |offset| offset + 1);
            let end = source[name.end()..].find('\n').map_or(source.len(), |offset| name.end() + offset);
            let signature = source[start..end].trim();
            parsed.symbols.push(SymbolInfo { name: name.as_str().into(), kind: kind.clone(), relative_path: relative.into(),
                line, column: crate::symbol_tree::column(source, name.start()), end_line: line, container: None,
                signature: signature.chars().take(240).collect(), signature_omitted_chars: signature.chars().count().saturating_sub(240), precision: Precision::Heuristic });
        }
    }
    parsed.symbols.sort_by_key(|symbol| (symbol.line, symbol.column));
    parsed
}
