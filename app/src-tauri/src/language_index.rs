use crate::code_index_types::LanguageIndexSummary;
use super::IndexedSource;
use std::{collections::{BTreeMap, HashMap}, path::Path};

fn classify(path: &str) -> (String, &'static str) {
    let extension = Path::new(path).extension().and_then(|value| value.to_str()).unwrap_or("").to_ascii_lowercase();
    let (language, support) = match extension.as_str() {
        "ts" | "tsx" => ("TypeScript", "exact"), "js" | "jsx" => ("JavaScript", "exact"),
        "rs" => ("Rust", "exact"), "py" => ("Python", "exact"), "go" => ("Go", "exact"),
        "java" => ("Java", "exact"), "cs" => ("C#", "exact"), "c" | "h" => ("C", "exact"),
        "cpp" | "cc" | "cxx" | "hpp" | "hxx" => ("C++", "exact"), "vue" => ("Vue", "exact"),
        "php" => ("PHP", "heuristic"), "kt" | "kts" => ("Kotlin", "heuristic"),
        "swift" => ("Swift", "heuristic"), "rb" => ("Ruby", "heuristic"),
        "dart" => ("Dart", "heuristic"), "lua" => ("Lua", "heuristic"),
        "scala" | "sc" => ("Scala", "heuristic"), "sql" => ("SQL", "heuristic"),
        "sh" | "bash" | "zsh" => ("Shell", "heuristic"), "ets" => ("ArkTS", "heuristic"),
        "ex" | "exs" => ("Elixir", "heuristic"), "svelte" => ("Svelte", "heuristic"),
        "json" | "jsonc" | "json5" => ("JSON", "text"), "toml" => ("TOML", "text"),
        "yaml" | "yml" => ("YAML", "text"), "md" | "mdx" => ("Markdown", "text"),
        "html" | "htm" => ("HTML", "text"), "css" | "scss" | "less" => ("CSS", "text"),
        "xml" | "csproj" | "fsproj" | "vbproj" => ("XML", "text"),
        "txt" | "log" => ("Text", "text"), "csv" | "tsv" => ("CSV", "text"),
        "ini" | "cfg" | "config" | "properties" => ("Config", "text"),
        _ => return (if extension.is_empty() { "无扩展名".into() } else { format!("其他 .{extension}") }, "heuristic"),
    };
    (language.into(), support)
}

pub(crate) fn summarize(sources: &HashMap<String, IndexedSource>) -> Vec<LanguageIndexSummary> {
    let mut summaries = BTreeMap::<String, LanguageIndexSummary>::new();
    for (path, source) in sources {
        let (language, support) = classify(path);
        let summary = summaries.entry(language.clone()).or_insert_with(|| LanguageIndexSummary {
            language, support, files: 0, symbols: 0, heuristic_files: 0, warning_files: 0, limited_files: 0,
        });
        summary.files += 1;
        summary.symbols += source.stamp.symbols;
        summary.heuristic_files += usize::from(source.stamp.heuristic);
        summary.warning_files += usize::from(!source.stamp.warnings.is_empty());
        summary.limited_files += usize::from(path.rsplit_once('.').is_some_and(|(_, extension)| extension.eq_ignore_ascii_case("vue")));
    }
    summaries.into_values().collect()
}

#[cfg(test)]
#[path = "language_index_tests.rs"]
mod tests;
