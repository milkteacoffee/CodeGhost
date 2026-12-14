use super::*;
use crate::indexer::IndexState;
use std::fs;

#[test]
fn language_statistics_cover_exact_heuristic_and_text_without_dropping_files() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path();
    for (path, source) in [
        ("Example.java", "class Example { void run() {} }"),
        ("App.VUE", "<template><p>标题</p></template>\n<script setup>function greet() {}</script>"),
        ("script.lua", "function update() end"),
        ("README.md", "Project documentation"),
        ("config.json", "{\"enabled\":true}"),
        ("build.txt", "compiler build output"),
    ] { fs::write(root.join(path), source).unwrap(); }
    let status = IndexState::default().refresh(root).unwrap();
    assert_eq!(status.languages.iter().map(|entry| entry.files).sum::<usize>(), status.files);
    assert_eq!(status.languages.iter().map(|entry| entry.symbols).sum::<usize>(), status.symbols);
    let java = status.languages.iter().find(|entry| entry.language == "Java").unwrap();
    assert_eq!(java.support, "exact");
    assert_eq!(java.heuristic_files, 0);
    let vue = status.languages.iter().find(|entry| entry.language == "Vue").unwrap();
    assert_eq!(vue.support, "exact");
    assert_eq!(vue.limited_files, 1);
    let lua = status.languages.iter().find(|entry| entry.language == "Lua").unwrap();
    assert_eq!(lua.support, "heuristic");
    assert!(lua.symbols > 0);
    assert_eq!(status.languages.iter().find(|entry| entry.language == "Markdown").unwrap().support, "text");
    assert_eq!(status.languages.iter().find(|entry| entry.language == "JSON").unwrap().support, "text");
    assert_eq!(status.languages.iter().find(|entry| entry.language == "Text").unwrap().support, "text");
    let page = IndexState::default().symbols_page(root, "run", 10).unwrap();
    let serialized = serde_json::to_value(page).unwrap();
    assert!(serialized["index"].get("languages").is_none(), "工具查询不应重复附带语言统计");
}

#[test]
fn statistics_follow_updates_deletes_and_reopened_persistent_index() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path();
    fs::write(root.join("first.py"), "def first(): pass").unwrap();
    let index = IndexState::default();
    let first = index.refresh(root).unwrap();
    assert_eq!(first.languages.len(), 1);
    fs::write(root.join("second.py"), "def second(): pass").unwrap();
    let second = index.refresh(root).unwrap();
    assert_eq!(second.languages[0].files, 2);
    assert_eq!(second.languages[0].symbols, 2);
    fs::remove_file(root.join("first.py")).unwrap();
    let deleted = index.refresh(root).unwrap();
    assert_eq!(deleted.languages[0].files, 1);
    drop(index);
    let reopened = IndexState::default().refresh(root).unwrap();
    assert_eq!(serde_json::to_value(deleted.languages).unwrap(), serde_json::to_value(reopened.languages).unwrap());
}

#[test]
fn capability_catalog_matches_real_parsers_and_reports_degraded_exact_files() {
    for (path, source) in [
        ("sample.ts", "function run() {}"), ("sample.js", "function run() {}"),
        ("sample.rs", "fn run() {}"), ("sample.py", "def run(): pass"),
        ("sample.go", "package sample\nfunc run() {}"), ("Sample.java", "class Sample {}"),
        ("Sample.cs", "class Sample {}"), ("sample.c", "void run(void) {}"),
        ("sample.cpp", "void run() {}"), ("sample.vue", "<script>function run() {}</script>"),
    ] {
        let parsed = crate::symbols::SymbolExtractor::default().parse(source, path);
        assert!(!parsed.symbols.is_empty(), "{path}");
        assert!(parsed.symbols.iter().all(|entry| entry.precision == crate::symbols::Precision::Exact), "{path}");
        assert_eq!(classify(path).1, "exact", "{path}");
    }
    let directory = tempfile::tempdir().unwrap();
    fs::write(directory.path().join("Broken.vue"), "<script src=\"./external.ts\"></script>").unwrap();
    let status = IndexState::default().refresh(directory.path()).unwrap();
    assert_eq!(status.languages[0].limited_files, 1);
    assert_eq!(status.languages[0].heuristic_files, 0);
    assert_eq!(status.languages[0].warning_files, 1);
    assert!(status.warnings.iter().any(|warning| warning.contains("解析错误")));
}
