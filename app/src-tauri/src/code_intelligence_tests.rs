use std::fs;
use crate::{code_intelligence::{execute, CodeRequest}, indexer::IndexState};

#[test]
fn references_filter_literals_and_preserve_same_line_definition_positions() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path();
    fs::write(root.join("a.ts"), "const config = 1; use(config); // config\nconst text = 'config';\nfunction nested(config: number) { return config; }\n").unwrap();
    fs::write(root.join("b.lua"), "local config = 1\nprint(config)\n-- config\n").unwrap();
    let page = IndexState::default().references_page(root, "config", 100).unwrap();
    let exact: Vec<_> = page.items.iter().filter(|item| item.relative_path == "a.ts").collect();
    assert_eq!(exact.len(), 4);
    assert!(exact.iter().all(|item| item.confidence == "syntactic"));
    assert_eq!(exact.iter().filter(|item| item.line == 1 && item.is_definition).count(), 1);
    assert_eq!(exact.iter().filter(|item| item.line == 1 && !item.is_definition).count(), 1);
    assert!(page.items.iter().filter(|item| item.relative_path == "b.lua").all(|item| item.confidence == "textual"));
    let limited = IndexState::default().references_page(root, "config", 1).unwrap();
    assert_eq!(limited.total, page.total);
    assert_eq!(limited.omitted, page.total - 1);
}

#[test]
fn bm25_ranks_features_filters_paths_and_persists_incrementally() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path();
    fs::create_dir(root.join("src")).unwrap();
    fs::create_dir(root.join("src-extra")).unwrap();
    fs::write(root.join("src/auth.ts"), "// 用户登录校验\nexport function validateLogin(token: string) { return token.length > 3; }\n").unwrap();
    fs::write(root.join("src-extra/other.ts"), "const login = '用户登录';").unwrap();
    fs::write(root.join("ignore.ts"), "function ignoredLogin() {}").unwrap();
    fs::write(root.join(".gitignore"), "ignore.ts\n").unwrap();
    {
        let index = IndexState::default();
        let result = index.search_code(root, "用户登录校验在哪", "src", 10).unwrap();
        assert_eq!(result.total, 1);
        assert_eq!(result.items[0].relative_path, "src/auth.ts");
        assert!(result.items[0].score > 0.0);
        assert!(result.items[0].snippet.contains("validateLogin"));
        assert!(index.search_code(root, "login", "../", 10).is_err());
        assert!(index.search_code(root, "", "", 10).is_err());
        assert_eq!(index.search_code(root, "login", ".", 1).unwrap().omitted, 1);
    }
    let index = IndexState::default();
    assert_eq!(index.refresh(root).unwrap().changed_files, 0);
    fs::write(root.join("src/auth.ts"), "export function passwordCheck() { return true; }").unwrap();
    assert_eq!(index.refresh(root).unwrap().changed_files, 1);
    assert_eq!(index.search_code(root, "validateLogin", "src", 10).unwrap().total, 0);
    assert_eq!(index.search_code(root, "passwordCheck", "src", 10).unwrap().total, 1);
}

#[test]
fn call_graph_has_real_function_callers_and_honest_bounds() {
    let directory = tempfile::tempdir().unwrap();
    fs::write(directory.path().join("a.ts"), "function outer() { const result = inner(); return result; }\nfunction inner() { return leaf(); }\nfunction leaf() {}\n").unwrap();
    let index = IndexState::default();
    let calls = index.calls(directory.path(), "outer", "outgoing", 2, 50).unwrap();
    assert_eq!(calls.edges.len(), 2);
    assert_eq!(calls.edges[0].caller.as_deref(), Some("outer"));
    assert_eq!(calls.confidence, "syntactic");
    let limited = index.calls(directory.path(), "outer", "outgoing", 2, 1).unwrap();
    assert_eq!(limited.omitted_edges, 1);
    assert_eq!(index.calls(directory.path(), "leaf", "incoming", 2, 50).unwrap().total_edges, 2);
}

#[test]
fn call_graph_queries_reuse_bounded_results_with_fresh_status_and_isolated_keys() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    fs::write(root.join("calls.ts"),
        "function outer() { inner(); inner(); }\nfunction inner() { leaf(); }\nfunction leaf() {}\n").unwrap();
    let index = IndexState::default();
    let first = index.calls(&root, "outer", "outgoing", 2, 1).unwrap();
    assert_eq!(first.total_edges, 3);
    assert_eq!(first.edges.len(), 1);
    let (entries, _, builds) = index.call_cache_stats_for_test(&root).unwrap();
    assert_eq!((entries, builds), (1, 1));

    let repeated = index.calls(&root, " outer ", "outgoing", 2, 1).unwrap();
    assert_eq!(repeated.total_edges, first.total_edges);
    assert_eq!(serde_json::to_value(&repeated.edges).unwrap(), serde_json::to_value(&first.edges).unwrap());
    assert_eq!(repeated.index.snapshot_revision, first.index.snapshot_revision);
    assert_eq!(repeated.index.changed_files, 0);
    assert_eq!(index.call_cache_stats_for_test(&root).unwrap().2, 1);

    index.add_note_for_test(&root, "最新索引提示".into());
    let with_latest_status = index.calls(&root, "outer", "outgoing", 2, 1).unwrap();
    assert!(with_latest_status.index.warnings.iter().any(|warning| warning == "最新索引提示"));
    assert_eq!(index.call_cache_stats_for_test(&root).unwrap().2, 1);

    index.calls(&root, "outer", "outgoing", 2, 2).unwrap();
    index.calls(&root, "outer", "outgoing", 1, 1).unwrap();
    index.calls(&root, "inner", "outgoing", 2, 1).unwrap();
    index.calls(&root, "leaf", "incoming", 2, 1).unwrap();
    let (entries, bytes, builds) = index.call_cache_stats_for_test(&root).unwrap();
    assert_eq!(builds, 5, "上限、深度、符号和方向不同必须独立计算");
    assert_eq!(entries, 5);
    assert!(bytes <= 2 * 1024 * 1024);
    for number in 0..35 {
        index.calls(&root, &format!("unique{number}"), "outgoing", 1, 1).unwrap();
    }
    let (entries, bytes, _) = index.call_cache_stats_for_test(&root).unwrap();
    assert_eq!(entries, 32, "缓存条目数有上限并按LRU淘汰");
    assert!(bytes <= 2 * 1024 * 1024);

    index.clear_call_cache_for_test(&root);
    let large_edges = (0..70).map(|number| crate::symbols::CallEdge {
        relative_path: "calls.ts".into(), caller: Some(format!("{}-{number}", "caller".repeat(260))),
        callee: format!("callee{number}"), line: number + 1, column: 1,
        confidence: "syntactic".into(),
    }).collect::<Vec<_>>();
    let entry_bytes = serde_json::to_vec(&("large-0", large_edges.len(), &large_edges)).unwrap().len();
    assert!(entry_bytes <= 256 * 1024, "合成条目必须符合单项准入上限");
    assert!(entry_bytes * 28 > 2 * 1024 * 1024, "合成条目总量必须超过缓存字节上限");
    index.seed_call_cache_for_test(&root, 28, large_edges);
    let (entries, bytes, _) = index.call_cache_stats_for_test(&root).unwrap();
    assert!(entries > 0, "单项大小合规的调用图条目应可被缓存");
    assert!(entries < 28, "总字节数超限时应淘汰较旧条目");
    assert!(bytes <= 2 * 1024 * 1024, "序列化估算的调用图结果字节数受工作区上限约束");
}

#[test]
fn call_graph_cache_invalidates_after_source_changes_and_unstable_or_incomplete_index() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    let source = root.join("calls.ts");
    fs::write(&source, "function outer() { inner(); }\nfunction inner() {}\n").unwrap();
    let index = IndexState::default();
    assert_eq!(index.calls(&root, "outer", "outgoing", 1, 20).unwrap().total_edges, 1);
    assert_eq!(index.call_cache_stats_for_test(&root).unwrap().2, 1);

    let modified = fs::metadata(&source).unwrap().modified().unwrap();
    fs::write(&source, "function outer() { fresh(); }\nfunction fresh() {}\n").unwrap();
    fs::File::options().write(true).open(&source).unwrap()
        .set_times(fs::FileTimes::new().set_modified(modified + std::time::Duration::from_secs(1))).unwrap();
    let changed = index.calls(&root, "outer", "outgoing", 1, 20).unwrap();
    assert_eq!(changed.total_edges, 1);
    assert_eq!(changed.edges[0].callee, "fresh");
    assert_eq!(index.call_cache_stats_for_test(&root).unwrap().2, 2);

    fs::write(root.join("added.ts"), "function outer() { added(); }\n").unwrap();
    let added = index.calls(&root, "outer", "outgoing", 1, 20).unwrap();
    assert_eq!(added.total_edges, 2, "新增源文件的调用边应立即进入结果");
    assert!(added.edges.iter().any(|edge| edge.callee == "added"));

    fs::remove_file(root.join("added.ts")).unwrap();
    let deleted = index.calls(&root, "outer", "outgoing", 1, 20).unwrap();
    assert_eq!(deleted.total_edges, 1, "删除源文件后不得返回旧调用边");
    assert_eq!(deleted.edges[0].callee, "fresh");

    index.signal_change_for_test(&root);
    index.calls(&root, "outer", "outgoing", 1, 20).unwrap();

    fs::write(root.join("large.ts"), vec![b'x'; crate::source_files::MAX_SOURCE_BYTES as usize + 1]).unwrap();
    index.calls(&root, "outer", "outgoing", 1, 20).unwrap();
    let (entries, bytes, _) = index.call_cache_stats_for_test(&root).unwrap();
    assert_eq!(entries, 0, "不完整扫描后不得保留调用图缓存");
    assert_eq!(bytes, 0);

    let watcher_directory = tempfile::tempdir().unwrap();
    let watcher_root = watcher_directory.path().canonicalize().unwrap();
    fs::write(watcher_root.join("calls.ts"), "function outer() { inner(); }\nfunction inner() {}\n").unwrap();
    let watcher = IndexState::default();
    watcher.calls(&watcher_root, "outer", "outgoing", 1, 20).unwrap();
    assert_eq!(watcher.call_cache_stats_for_test(&watcher_root).unwrap().0, 1);
    watcher.fail_watcher_for_test(&watcher_root);
    watcher.calls(&watcher_root, "outer", "outgoing", 1, 20).unwrap();
    watcher.calls(&watcher_root, "outer", "outgoing", 1, 20).unwrap();
    let (entries, _, builds) = watcher.call_cache_stats_for_test(&watcher_root).unwrap();
    assert_eq!(entries, 0, "不可用watcher时不得读取或写入调用图缓存");
    assert_eq!(builds, 3);
}

#[test]
fn call_graph_cache_is_bounded_and_refresh_failure_does_not_return_cached_results() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    fs::write(root.join("calls.ts"), "function outer() { inner(); }\nfunction inner() {}\n").unwrap();
    let index = IndexState::default();
    index.calls(&root, "outer", "outgoing", 1, 20).unwrap();
    for number in 0..40 {
        index.calls(&root, &format!("query{number}"), "outgoing", 1, 20).unwrap();
    }
    let (entries, bytes, _) = index.call_cache_stats_for_test(&root).unwrap();
    assert!(entries <= 32);
    assert!(bytes <= 2 * 1024 * 1024);

    index.fail_refresh_for_test(&root, true);
    assert!(index.calls(&root, "outer", "outgoing", 1, 20).is_err());
    assert_eq!(index.call_cache_stats_for_test(&root), None, "刷新失败时现有协调器会丢弃失效索引");
    let retry = IndexState::default();
    assert_eq!(retry.calls(&root, "outer", "outgoing", 1, 20).unwrap().total_edges, 1);
    assert_eq!(retry.call_cache_stats_for_test(&root).unwrap().2, 1);
}

#[test]
fn overview_reads_manifests_bounds_output_and_reports_inference() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path();
    fs::create_dir_all(root.join("src/api")).unwrap();
    fs::write(root.join("src/api/main.ts"), "export function serve() {}\n").unwrap();
    fs::write(root.join("package.json"), r#"{"main":"src/api/main.ts","dependencies":{"react":"19"}}"#).unwrap();
    fs::write(root.join("Cargo.toml"), "[dependencies]\nserde = '1'\n").unwrap();
    fs::write(root.join("pyproject.toml"), "[project]\ndependencies = ['httpx>=0.28']\n").unwrap();
    let overview = IndexState::default().overview(root, 2).unwrap();
    for expected in ["推断", "react@19", "serde@1", "httpx", "src/api/main.ts", "TypeScript"] { assert!(overview.contains(expected), "{expected}: {overview}"); }
    assert!(overview.chars().count() <= 3000);
    let dependencies: serde_json::Map<String, serde_json::Value> = (0..400)
        .map(|position| (format!("package{position}"), serde_json::json!("1.0.0"))).collect();
    fs::write(root.join("package.json"), serde_json::to_vec(&serde_json::json!({"dependencies":dependencies})).unwrap()).unwrap();
    let bounded = IndexState::default().overview(root, 2).unwrap();
    for expected in ["语言统计", "目录职责", "入口", "依赖/技术栈", "本节省略"] { assert!(bounded.contains(expected), "{expected}"); }
    assert!(bounded.chars().count() <= 3000);
    assert!(serde_json::from_value::<CodeRequest>(serde_json::json!({"operation":"search_code","query":"a","workspace":"../other"})).is_err());
    let request = serde_json::from_value(serde_json::json!({"operation":"search_code","query":"serve"})).unwrap();
    assert_eq!(execute(&IndexState::default(), root, request).unwrap()["total"], 1);
}

#[test]
fn cache_recovery_and_skips_are_visible() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path();
    fs::write(root.join("a.rs"), "mod tools { pub fn helper() {} }").unwrap();
    fs::write(root.join("binary.png"), [0_u8; 30]).unwrap();
    fs::write(root.join("large.ts"), vec![b' '; 1024 * 1024 + 1]).unwrap();
    {
        let index = IndexState::default();
        let page = index.symbols_page(root, "helper", 10).unwrap();
        assert_eq!(page.items[0].kind, "function");
        assert_eq!(page.index.scan.oversized, 1);
        assert_eq!(page.index.scan.non_text, 1);
    }
    fs::write(root.join(".codeghost/index/code-v1/sources.json"), "broken").unwrap();
    let status = IndexState::default().refresh(root).unwrap();
    assert_eq!(status.changed_files, 1);
    assert!(status.warnings.iter().any(|warning| warning.contains("损坏")));
}
