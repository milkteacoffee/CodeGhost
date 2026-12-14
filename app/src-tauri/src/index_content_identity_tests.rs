use super::WorkspaceIndex;
use crate::indexer::IndexState;
use std::{fs, path::Path};

fn rewrite_without_metadata_change(path: &Path, content: &[u8]) {
    let before = fs::metadata(path).unwrap();
    let modified = before.modified().unwrap();
    assert_eq!(before.len(), content.len() as u64);
    fs::write(path, content).unwrap();
    fs::File::options().write(true).open(path).unwrap().set_times(fs::FileTimes::new().set_modified(modified)).unwrap();
    let after = fs::metadata(path).unwrap();
    assert_eq!(before.len(), after.len());
    assert_eq!(modified, after.modified().unwrap());
}

#[test]
fn forced_sync_detects_same_size_same_mtime_symbol_and_call_changes() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    let source = root.join("auth.ts");
    fs::write(&source, "export function alpha() { return first(); }\n").unwrap();
    let index = IndexState::default();
    assert_eq!(index.symbols_page(&root, "alpha", 10).unwrap().total, 1);
    assert_eq!(index.calls(&root, "alpha", "outgoing", 1, 10).unwrap().edges[0].callee, "first");
    rewrite_without_metadata_change(&source, b"export function bravo() { return other(); }\n");
    let status = index.refresh(&root).unwrap();
    assert_eq!(status.changed_files, 1, "时间与大小相同不能证明内容相同");
    assert_eq!(index.symbols_page(&root, "alpha", 10).unwrap().total, 0);
    assert_eq!(index.symbols_page(&root, "bravo", 10).unwrap().total, 1);
    assert_eq!(index.calls(&root, "alpha", "outgoing", 1, 10).unwrap().total_edges, 0);
    assert_eq!(index.calls(&root, "bravo", "outgoing", 1, 10).unwrap().edges[0].callee, "other");
}

#[test]
fn explicit_refresh_updates_bm25_for_same_metadata_edits() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path();
    let source = root.join("auth.ts");
    fs::write(&source, "export function cedarKey() {}\n").unwrap();
    let index = IndexState::default();
    index.refresh(root).unwrap();
    rewrite_without_metadata_change(&source, b"export function quartzId() {}\n");
    index.refresh(root).unwrap();
    assert_eq!(index.search_code(root, "cedarKey", "", 10).unwrap().total, 0);
    assert_eq!(index.search_code(root, "quartzId", "", 10).unwrap().total, 1);
}

#[test]
fn restart_cannot_reuse_an_old_snapshot_after_same_metadata_edit() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path();
    let source = root.join("auth.ts");
    fs::write(&source, "export function cedarKey() {}\n").unwrap();
    IndexState::default().refresh(root).unwrap();
    rewrite_without_metadata_change(&source, b"export function quartzId() {}\n");
    let restarted = IndexState::default();
    let status = restarted.refresh(root).unwrap();
    assert_eq!(status.changed_files, 1);
    assert_eq!(restarted.search_code(root, "cedarKey", "", 10).unwrap().total, 0);
    assert_eq!(restarted.symbols_page(root, "quartzId", 10).unwrap().total, 1);
}

#[test]
fn lazy_parse_refuses_bytes_different_from_committed_index_snapshot() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    let source = root.join("auth.ts");
    fs::write(&source, "export function cedarKey() {}\n").unwrap();
    let mut index = WorkspaceIndex::open(root.clone()).unwrap();
    index.sync(true).unwrap();
    drop(index);
    let mut restarted = WorkspaceIndex::open(root).unwrap();
    assert!(restarted.sources["auth.ts"].parsed.is_none());
    rewrite_without_metadata_change(&source, b"export function quartzId() {}\n");
    assert!(restarted.parsed("auth.ts").is_err(), "惰性解析不能混用新正文与旧索引提交点");
}

#[test]
fn invalid_utf8_with_same_metadata_removes_old_symbols_and_terms() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path();
    let source = root.join("auth.ts");
    let content = b"export function cedarKey() {}\n";
    fs::write(&source, content).unwrap();
    let index = IndexState::default();
    index.refresh(root).unwrap();
    rewrite_without_metadata_change(&source, &vec![255; content.len()]);
    let status = index.refresh(root).unwrap();
    assert_eq!(status.scan.unreadable, 1);
    assert_eq!(status.files, 0);
    assert_eq!(index.symbols_page(root, "cedarKey", 10).unwrap().total, 0);
    assert_eq!(index.search_code(root, "cedarKey", "", 10).unwrap().total, 0);
}

#[test]
fn stable_fingerprints_reuse_symbols_without_rewriting_snapshot() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    fs::write(root.join("auth.ts"), "export function cedarKey() {}\n").unwrap();
    let mut index = WorkspaceIndex::open(root.clone()).unwrap();
    index.sync(true).unwrap();
    let first = index.symbols_page("cedarKey", 10).unwrap();
    let snapshot = root.join(".codeghost/index/code-v1/sources.json");
    let before = fs::read(&snapshot).unwrap();
    index.sync(true).unwrap();
    let second = index.symbols_page("cedarKey", 10).unwrap();
    assert_eq!(index.symbol_matches, 1);
    assert_eq!(second.index.snapshot_revision, first.index.snapshot_revision);
    assert_eq!(fs::read(snapshot).unwrap(), before);
}

#[test]
fn snapshot_version_one_without_fingerprints_is_rebuilt() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    fs::write(root.join("auth.ts"), "export function cedarKey() {}\n").unwrap();
    IndexState::default().refresh(&root).unwrap();
    let path = root.join(".codeghost/index/code-v1/sources.json");
    let mut snapshot: serde_json::Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    snapshot["version"] = serde_json::json!(1);
    snapshot["sources"]["auth.ts"].as_object_mut().unwrap().remove("content_sha256");
    fs::write(&path, serde_json::to_vec(&snapshot).unwrap()).unwrap();
    let mut reopened = WorkspaceIndex::open(root).unwrap();
    assert!(reopened.rebuild);
    assert!(reopened.sources.is_empty());
    reopened.sync(true).unwrap();
    assert_eq!(reopened.changed, 1);
    assert_eq!(reopened.symbols_page("cedarKey", 10).unwrap().total, 1);
    let saved: serde_json::Value = serde_json::from_slice(&fs::read(path).unwrap()).unwrap();
    assert_eq!(saved["version"], 3);
    assert!(super::source_identity::valid_fingerprint(saved["sources"]["auth.ts"]["content_sha256"].as_str().unwrap()));
}

#[test]
fn current_snapshot_missing_or_malformed_fingerprint_is_not_trusted() {
    for value in [None, Some(""), Some("not-a-sha256"), Some("z".repeat(64).as_str())] {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().canonicalize().unwrap();
        fs::write(root.join("auth.ts"), "export function cedarKey() {}\n").unwrap();
        IndexState::default().refresh(&root).unwrap();
        let path = root.join(".codeghost/index/code-v1/sources.json");
        let mut snapshot: serde_json::Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        let stamp = snapshot["sources"]["auth.ts"].as_object_mut().unwrap();
        if let Some(value) = value {
            stamp.insert("content_sha256".into(), serde_json::json!(value));
        } else {
            stamp.remove("content_sha256");
        }
        fs::write(&path, serde_json::to_vec(&snapshot).unwrap()).unwrap();
        let mut reopened = WorkspaceIndex::open(root).unwrap();
        assert!(reopened.rebuild);
        reopened.sync(true).unwrap();
        assert_eq!(reopened.symbols_page("cedarKey", 10).unwrap().total, 1);
    }
}

#[test]
fn persisted_fingerprint_matches_utf8_bytes_including_empty_source() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    let content = "export function 登录校验() { return true; }\n";
    fs::write(root.join("auth.ts"), content).unwrap();
    fs::write(root.join("empty.ts"), "").unwrap();
    let mut index = WorkspaceIndex::open(root.clone()).unwrap();
    index.sync(true).unwrap();
    assert_eq!(index.sources["auth.ts"].stamp.content_sha256, super::source_identity::fingerprint(content));
    assert_eq!(
        index.sources["empty.ts"].stamp.content_sha256,
        "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
    );
    drop(index);
    let mut reopened = WorkspaceIndex::open(root).unwrap();
    assert!(!reopened.rebuild);
    assert!(reopened.parsed("auth.ts").is_ok());
    assert!(reopened.parsed("empty.ts").is_ok());
}

#[test]
fn lazy_parse_failure_disables_both_query_caches_and_refresh_recovers() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    let source = root.join("auth.ts");
    fs::write(&source, "export function alpha() { return first(); }\n").unwrap();
    let mut index = WorkspaceIndex::open(root).unwrap();
    index.sync(true).unwrap();
    index.symbols_page("alpha", 10).unwrap();
    index.cache_call_query("stale".into(), Vec::new(), 0);
    index.sources.get_mut("auth.ts").unwrap().parsed = None;
    rewrite_without_metadata_change(&source, b"export function bravo() { return other(); }\n");
    assert!(index.parsed("auth.ts").err().unwrap().contains("偏离索引快照"));
    assert!(index.symbol_query_cache.is_empty());
    assert!(index.call_query_cache.is_empty());
    assert!(!index.query_cacheable);
    assert_eq!(index.updated, 0);
    index.sync(false).unwrap();
    assert_eq!(index.symbols_page("alpha", 10).unwrap().total, 0);
    assert_eq!(index.symbols_page("bravo", 10).unwrap().total, 1);
}

#[test]
fn snapshot_loading_refuses_corruption_oversize_and_non_file_paths() {
    let directory = tempfile::tempdir().unwrap();
    let cache = directory.path();
    let path = cache.join("sources.json");
    assert!(super::workspace_sources::load_snapshot(cache).unwrap().is_none());
    fs::write(&path, "not-json").unwrap();
    assert!(super::workspace_sources::load_snapshot(cache).err().unwrap().contains("损坏"));
    fs::OpenOptions::new().write(true).open(&path).unwrap().set_len(64 * 1024 * 1024 + 1).unwrap();
    assert!(super::workspace_sources::load_snapshot(cache).err().unwrap().contains("64MiB"));
    fs::remove_file(&path).unwrap();
    fs::create_dir(&path).unwrap();
    assert!(super::workspace_sources::load_snapshot(cache).is_err());
}

#[test]
fn snapshot_write_failure_never_replaces_existing_source_directory() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    let mut index = WorkspaceIndex::open(root.clone()).unwrap();
    index.cache = root.join("missing-cache");
    assert!(index.save_snapshot().is_err());
    index.cache = root.join("test-cache");
    fs::create_dir(&index.cache).unwrap();
    fs::create_dir(index.cache.join("sources.json")).unwrap();
    fs::write(index.cache.join("sources.json/keep.txt"), "unchanged").unwrap();
    assert!(index.save_snapshot().err().unwrap().contains("保存失败"));
    assert_eq!(fs::read_to_string(index.cache.join("sources.json/keep.txt")).unwrap(), "unchanged");
}

#[test]
fn lazy_parse_of_missing_or_unknown_source_fails_without_reusing_results() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    let source = root.join("auth.ts");
    fs::write(&source, "export function alpha() {}\n").unwrap();
    let mut index = WorkspaceIndex::open(root).unwrap();
    index.sync(true).unwrap();
    assert!(index.parsed("unknown.ts").is_err());
    index.sources.get_mut("auth.ts").unwrap().parsed = None;
    fs::remove_file(source).unwrap();
    assert!(index.parsed("auth.ts").is_err());
    assert!(!index.query_cacheable);
    index.sync(false).unwrap();
    assert_eq!(index.status().files, 0);
}

#[test]
fn public_index_queries_validate_inputs_before_serving_results() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path();
    let index = IndexState::default();
    assert!(index.refresh(&root.join("missing")).is_err());
    fs::write(root.join("file.ts"), "export function alpha() {}\n").unwrap();
    assert!(index.refresh(&root.join("file.ts")).is_err());
    assert!(index.symbols_page(root, &"a".repeat(513), 10).is_err());
    for symbol in ["", "  ", "a".repeat(129).as_str()] {
        assert!(index.references_page(root, symbol, 10).is_err());
    }
    assert_eq!(index.references_page(root, "a b", 10).unwrap().total, 0);
    assert_eq!(index.symbols_page(root, "", 0).unwrap().total, 0);
    let references = index.references_page(root, "alpha", 0).unwrap();
    assert_eq!(references.total, 1);
    let empty = index.references_page(root, "unknown", 5000).unwrap();
    assert_eq!(empty.total, 0);
}

#[test]
fn snapshot_workspace_and_commit_identity_mismatch_force_rebuild() {
    for field in ["root", "revision"] {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().canonicalize().unwrap();
        fs::write(root.join("auth.ts"), "export function alpha() {}\n").unwrap();
        IndexState::default().refresh(&root).unwrap();
        let path = root.join(".codeghost/index/code-v1/sources.json");
        let mut snapshot: serde_json::Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        snapshot[field] = if field == "root" {
            serde_json::json!(root.join("other"))
        } else {
            serde_json::json!(snapshot[field].as_u64().unwrap() + 1)
        };
        fs::write(&path, serde_json::to_vec(&snapshot).unwrap()).unwrap();
        let mut index = WorkspaceIndex::open(root).unwrap();
        assert!(index.rebuild);
        index.sync(false).unwrap();
        assert_eq!(index.symbols_page("alpha", 10).unwrap().total, 1);
    }
}

#[test]
fn call_query_cache_rejects_disabled_oversize_and_invalidated_entries() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    fs::write(root.join("auth.ts"), "export function alpha() { return first(); }\n").unwrap();
    let mut index = WorkspaceIndex::open(root).unwrap();
    index.sync(true).unwrap();
    let mut edges = index.parsed("auth.ts").unwrap().calls.clone();
    edges[0].callee = "a".repeat(300_000);
    index.cache_call_query("oversize".into(), edges, 1);
    assert!(index.call_query_cache.is_empty());
    index.disable_query_caches();
    index.cache_call_query("disabled".into(), Vec::new(), 0);
    assert!(index.call_query_cache.is_empty());
    index.sync(true).unwrap();
    index.cache_call_query("before-event".into(), Vec::new(), 0);
    index.signal_change_for_test();
    assert!(index.cached_call_query("before-event").is_none());
    assert!(!index.query_cacheable);
    index.sync(false).unwrap();
    index.cache_call_query("before-failure".into(), Vec::new(), 0);
    index.fail_watcher_for_test();
    assert!(index.cached_call_query("before-failure").is_none());
    index.sync(false).unwrap();
    assert!(!index.query_cacheable);
    assert_eq!(index.status().files, 1);
}

#[test]
fn every_public_index_query_rejects_non_directory_workspaces() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("not-a-workspace.ts");
    fs::write(&path, "source").unwrap();
    let index = IndexState::default();
    assert!(index.symbols_page(&path, "alpha", 10).is_err());
    assert!(index.references_page(&path, "alpha", 10).is_err());
    assert!(index.calls(&path, "alpha", "outgoing", 1, 10).is_err());
    assert!(index.search_code(&path, "alpha", "", 10).is_err());
    assert!(index.overview(&path, 2).is_err());
}
