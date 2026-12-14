use super::*;
use std::{fs, path::PathBuf};

struct Fixture {
    host: Commands,
    workspace: WorkspaceState,
    directory: tempfile::TempDir,
}

impl Fixture {
    fn new() -> Self {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("workspace");
        fs::create_dir(&root).unwrap();
        fs::write(root.join("alpha.ts"), "export function alpha() {}
export function caller() { alpha(); }
alpha();
").unwrap();
        Self { host: Commands::new(false, false), workspace: WorkspaceState::new(root), directory }
    }

    fn root(&self) -> PathBuf { self.directory.path().join("workspace") }

    fn call(&self, request: Value) -> Value {
        self.host.code_intelligence(Some(&self.workspace), &serde_json::json!({"request": request})).unwrap()
    }

    fn warm(&self) {
        self.call(serde_json::json!({"operation": "refresh"}));
        self.host.index.with_index(&self.root(), false, |index| {
            index.silence_watcher_for_test();
            Ok(())
        }).unwrap();
    }

    fn reference_scans(&self) -> usize {
        self.host.index.with_index(&self.root(), false, |index| Ok(index.reference_scans)).unwrap()
    }
}

#[test]
fn repeated_queries_reuse_native_body_and_refresh_index_status() {
    let fixture = Fixture::new();
    fixture.warm();
    let request = serde_json::json!({"operation": "find_references", "symbol": "alpha", "max_results": 1});
    let first = fixture.call(request.clone());
    fixture.host.index.add_note_for_test(&fixture.root(), "本次索引状态提示".into());
    let second = fixture.call(request);
    assert_eq!(first["items"], second["items"]);
    assert_eq!(second["total"], 3);
    assert_eq!(second["omitted"], 2);
    assert_eq!(second["items"][0]["is_definition"], true);
    assert_eq!(second["index"]["changed_files"], 0);
    assert!(second["index"]["warnings"].as_array().unwrap().iter().any(|value| value == "本次索引状态提示"));
    assert_eq!(fixture.reference_scans(), 1);
}

#[test]
fn query_cache_survives_other_read_tools_without_rebuilding_call_graph() {
    let fixture = Fixture::new();
    fixture.warm();
    let request = serde_json::json!({"operation": "call_hierarchy", "symbol": "alpha", "direction": "incoming"});
    let first = fixture.call(request.clone());
    let before = fixture.host.index.call_cache_stats_for_test(&fixture.root()).unwrap();
    let symbols = fixture.call(serde_json::json!({"operation": "search_symbols", "query": "alpha"}));
    let second = fixture.call(request);
    assert_eq!(symbols["items"][0]["name"], "alpha");
    assert_eq!(first["edges"], second["edges"]);
    assert!(!second["edges"].as_array().unwrap().is_empty());
    assert_eq!(fixture.host.index.call_cache_stats_for_test(&fixture.root()).unwrap(), before);
}

#[test]
fn same_size_same_mtime_external_write_invalidates_even_without_watcher_events() {
    let fixture = Fixture::new();
    fixture.warm();
    let request = serde_json::json!({"operation": "find_references", "symbol": "alpha"});
    assert_eq!(fixture.call(request.clone())["total"], 3);
    let file = fixture.root().join("alpha.ts");
    let metadata = fs::metadata(&file).unwrap();
    let original = fs::read_to_string(&file).unwrap();
    fs::write(&file, original.replace("alpha", "bravo")).unwrap();
    fs::File::options().write(true).open(&file).unwrap().set_times(
        fs::FileTimes::new().set_modified(metadata.modified().unwrap())).unwrap();
    assert_eq!(fs::metadata(&file).unwrap().len(), metadata.len());
    assert_eq!(fixture.call(request)["total"], 0);
    assert_eq!(fixture.call(serde_json::json!({"operation": "find_references", "symbol": "bravo"}))["total"], 3);
    assert!(fixture.reference_scans() >= 3);
}

#[test]
fn refresh_failure_never_returns_cached_success_and_recovers_from_current_source() {
    let fixture = Fixture::new();
    fixture.warm();
    let request = serde_json::json!({"operation": "find_references", "symbol": "alpha"});
    assert_eq!(fixture.call(request.clone())["total"], 3);
    fixture.host.index.fail_refresh_for_test(&fixture.root(), true);
    let error = fixture.host.code_intelligence(Some(&fixture.workspace), &serde_json::json!({"request": request.clone()})).unwrap_err();
    assert!(error.contains("刷新失败"));
    fs::write(fixture.root().join("alpha.ts"), "export function bravo() {}
").unwrap();
    assert_eq!(fixture.call(request)["total"], 0);
}

#[test]
fn workspace_authority_options_and_stop_are_checked_before_reuse() {
    let fixture = Fixture::new();
    fixture.warm();
    let request = serde_json::json!({"operation": "find_references", "symbol": "alpha"});
    assert_eq!(fixture.call(request.clone())["total"], 3);
    let outside = tempfile::tempdir().unwrap();
    let missing = serde_json::json!({"request": request.clone()});
    assert!(fixture.host.code_intelligence(None, &missing).unwrap_err().contains("工作区"));
    for root in [serde_json::json!(outside.path()), serde_json::json!(42)] {
        assert!(fixture.host.code_intelligence(Some(&fixture.workspace), &serde_json::json!({"request": request.clone(), "workspacePath": root})).is_err());
    }
    assert!(fixture.host.code_intelligence(Some(&fixture.workspace), &serde_json::json!({"request": {"operation": "find_references", "symbol": "alpha", "unexpected": true}})).is_err());
    fixture.host.stop().unwrap();
    assert!(fixture.host.code_intelligence(Some(&fixture.workspace), &missing).unwrap_err().contains("停止"));
}

#[test]
fn different_workspaces_and_runtime_hosts_do_not_share_query_observations() {
    let fixture = Fixture::new();
    fixture.warm();
    let other_root = fixture.directory.path().join("other");
    fs::create_dir(&other_root).unwrap();
    fs::write(other_root.join("alpha.ts"), "export function alpha() {}
").unwrap();
    fixture.workspace.authorize_root(other_root.to_str().unwrap()).unwrap();
    let request = serde_json::json!({"operation": "find_references", "symbol": "alpha"});
    assert_eq!(fixture.call(request.clone())["total"], 3);
    let other = fixture.host.code_intelligence(Some(&fixture.workspace), &serde_json::json!({"request": request.clone(), "workspacePath": other_root})).unwrap();
    assert_eq!(other["total"], 1);
    assert_eq!(fixture.call(request.clone())["total"], 3);
    assert_eq!(fixture.reference_scans(), 1);
    let restarted = Commands::new(false, false);
    assert_eq!(restarted.code_intelligence(Some(&fixture.workspace), &serde_json::json!({"request": request})).unwrap()["total"], 3);
    assert_eq!(restarted.index.with_index(&fixture.root(), false, |index| Ok(index.reference_scans)).unwrap(), 1);
    assert_eq!(fixture.reference_scans(), 1);
}

#[test]
fn watcher_failure_disables_body_reuse_without_disabling_current_queries() {
    let fixture = Fixture::new();
    fixture.warm();
    let request = serde_json::json!({"operation": "find_references", "symbol": "alpha"});
    assert_eq!(fixture.call(request.clone())["total"], 3);
    fixture.host.index.fail_watcher_for_test(&fixture.root());
    assert_eq!(fixture.call(request.clone())["total"], 3);
    assert_eq!(fixture.call(request)["total"], 3);
    assert_eq!(fixture.reference_scans(), 3);
}

#[test]
fn twelve_identical_queries_avoid_native_identifier_collection_but_not_freshness_checks() {
    let fixture = Fixture::new();
    fixture.warm();
    let request = serde_json::json!({"operation": "find_references", "symbol": "alpha"});
    let mut isolated_scans = 0;
    for _ in 0..12 {
        let isolated = Commands::new(false, false);
        assert_eq!(isolated.code_intelligence(Some(&fixture.workspace),
            &serde_json::json!({"request": request.clone()})).unwrap()["total"], 3);
        isolated_scans += isolated.index.with_index(&fixture.root(), false,
            |index| Ok(index.reference_scans)).unwrap();
        assert_eq!(fixture.call(request.clone())["total"], 3);
    }
    assert_eq!(isolated_scans, 12);
    assert_eq!(fixture.reference_scans(), 1);
    println!("EVIDENCE native-index-query: 12 queries, identifier collection 12 -> 1; source freshness checks remain; no model token or billing claim");
}
