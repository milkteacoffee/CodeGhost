use super::WorkspaceIndex;
use crate::indexer::IndexState;
use std::{fs, time::{Duration, SystemTime}};

#[test]
fn bom_only_utf16_is_a_valid_empty_source() {
    let directory=tempfile::tempdir().unwrap();
    fs::write(directory.path().join("empty.ts"),[0xff,0xfe]).unwrap();
    let state=IndexState::default();let result=state.refresh(directory.path()).unwrap();
    assert_eq!(result.files,1);assert_eq!(result.scan.unreadable,0);
    assert_eq!(fs::read(directory.path().join("empty.ts")).unwrap(),[0xff,0xfe]);
}

#[test]
fn encoding_changes_keep_raw_identity_but_rebuild_decoded_indexes() {
    let directory=tempfile::tempdir().unwrap();let root=directory.path().canonicalize().unwrap();
    let text="// 中文\nexport function encodedValue() { return 1; }\n";
    let bytes=crate::encoded_text::write_bytes(None,text,Some("GBK"),None,4096).unwrap();fs::write(root.join("legacy.ts"),&bytes).unwrap();
    let mut policy=crate::source_files::context_policy::ContextPolicy::default();policy.source_encoding=Some("GBK".into());
    crate::source_files::context_policy::save(&root,policy.clone(),&crate::source_files::context_policy::revision(&root).unwrap()).unwrap();
    let state=IndexState::default();assert_eq!(state.refresh(&root).unwrap().files,1);
    let first=state.search_code(&root,"encodedValue","",10).unwrap();assert_eq!(first.total,1);
    let raw=fs::read(root.join("legacy.ts")).unwrap();
    policy.source_encoding=Some("gb18030".into());crate::source_files::context_policy::save(&root,policy,&crate::source_files::context_policy::revision(&root).unwrap()).unwrap();
    assert_eq!(state.refresh(&root).unwrap().changed_files,1);
    assert_eq!(state.search_code(&root,"encodedValue","",10).unwrap().total,1);
    assert_eq!(fs::read(root.join("legacy.ts")).unwrap(),raw);
    let snapshot:serde_json::Value=serde_json::from_slice(&fs::read(root.join(".codeghost/index/code-v1/sources.json")).unwrap()).unwrap();
    assert_eq!(snapshot["sources"]["legacy.ts"]["content_sha256"],crate::encoded_text::digest(&bytes));
    assert_eq!(snapshot["version"],3);
}

#[test]
fn lazy_reference_previews_preserve_unicode_columns_and_exact_omission_counts() {
    let directory = tempfile::tempdir().unwrap();
    let prefix = format!("const label = '{}'; const ", "😀".repeat(320));
    let line = format!("{prefix}config = 1; use(config);  ");
    fs::write(directory.path().join("unicode.ts"), format!("{line}\r\n// config\r\n")).unwrap();
    let index = IndexState::default();
    index.refresh(directory.path()).unwrap();
    let result = index.references_page(directory.path(), "config", 10).unwrap();
    assert_eq!(result.total, 2);
    assert_eq!(result.items[0].column, prefix.encode_utf16().count() + 1);
    for reference in result.items {
        assert_eq!(reference.preview, line.trim().chars().take(300).collect::<String>());
        assert_eq!(reference.preview_omitted_chars, line.trim().chars().count() - 300);
        assert_eq!(reference.confidence, "syntactic");
    }
}

#[test]
fn unchanged_refresh_does_not_rewrite_snapshot_or_commit() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path();
    fs::write(root.join("auth.ts"), "export function authenticate() {}\n").unwrap();
    let index = IndexState::default();
    let first = index.refresh(root).unwrap();
    let snapshot = root.join(".codeghost/index/code-v1/sources.json");
    let timestamp = SystemTime::UNIX_EPOCH + Duration::from_secs(1_700_000_000);
    fs::File::options().write(true).open(&snapshot).unwrap()
        .set_times(fs::FileTimes::new().set_modified(timestamp)).unwrap();
    let original = fs::read(&snapshot).unwrap();
    let unchanged = index.refresh(root).unwrap();
    assert_eq!(unchanged.changed_files, 0);
    assert_eq!(unchanged.snapshot_revision, first.snapshot_revision);
    assert_eq!(fs::metadata(&snapshot).unwrap().modified().unwrap(), timestamp);
    assert_eq!(fs::read(&snapshot).unwrap(), original);
    assert_eq!(index.search_code(root, "authenticate", "", 10).unwrap().total, 1);
    assert_eq!(fs::metadata(snapshot).unwrap().modified().unwrap(), timestamp);
}

#[test]
fn external_commit_reload_and_ignore_changes_keep_search_current() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path();
    fs::write(root.join("auth.ts"), "export function zephyrAlpha() {}\n").unwrap();
    let first = IndexState::default();
    let second = IndexState::default();
    first.refresh(root).unwrap();
    second.refresh(root).unwrap();
    fs::write(root.join("auth.ts"), "export function quartzOmega() {}\n").unwrap();
    second.refresh(root).unwrap();
    assert_eq!(first.search_code(root, "quartzOmega", "", 10).unwrap().total, 1);
    assert_eq!(first.search_code(root, "zephyrAlpha", "", 10).unwrap().total, 0);
    fs::write(root.join(".gitignore"), "auth.ts\n").unwrap();
    assert_eq!(first.refresh(root).unwrap().files, 0);
    assert_eq!(second.search_code(root, "quartzOmega", "", 10).unwrap().total, 0);
}

#[test]
fn same_size_edits_use_modified_time_and_invalid_text_removes_old_terms() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path();
    let source = root.join("auth.ts");
    fs::write(&source, "export function cedarKey() {}\n").unwrap();
    let index = IndexState::default();
    index.refresh(root).unwrap();
    let modified = fs::metadata(&source).unwrap().modified().unwrap();
    fs::write(&source, "export function quartzId() {}\n").unwrap();
    fs::File::options().write(true).open(&source).unwrap()
        .set_times(fs::FileTimes::new().set_modified(modified + Duration::from_secs(1))).unwrap();
    assert_eq!(index.refresh(root).unwrap().changed_files, 1);
    assert_eq!(index.search_code(root, "cedarKey", "", 10).unwrap().total, 0);
    assert_eq!(index.search_code(root, "quartzId", "", 10).unwrap().total, 1);
    fs::write(&source, [0xff, 0xfe, 0]).unwrap();
    let unreadable = index.refresh(root).unwrap();
    assert_eq!(unreadable.scan.unreadable, 1);
    assert_eq!(unreadable.changed_files, 1);
    assert_eq!(index.search_code(root, "quartzId", "", 10).unwrap().total, 0);
}

#[test]
fn stable_complete_symbol_queries_reuse_bounded_results_with_fresh_status() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    fs::write(root.join("symbols.ts"), "export function alpha() {}\nexport function alphabet() {}\n").unwrap();
    let mut index = WorkspaceIndex::open(root.clone()).unwrap();
    index.sync(true).unwrap();
    assert!(index.query_cacheable);
    let first = index.symbols_page(" alpha ", 1).unwrap();
    assert_eq!(first.total, 2);
    assert_eq!(first.items.len(), 1);
    assert_eq!(index.symbol_matches, 1);
    assert_eq!(first.index.symbol_query_cache_hits, 0);
    assert_eq!(first.index.symbol_query_cache_misses, 1);
    let previous_updated = first.index.last_updated_ms;
    index.notes.push("最新测试状态".into());
    index.sync(true).unwrap();

    let second = index.symbols_page("ALPHA", 1).unwrap();
    assert_eq!(serde_json::to_value(&second.items).unwrap(), serde_json::to_value(&first.items).unwrap());
    assert_eq!(second.total, 2);
    assert_eq!(second.omitted, 1);
    assert_eq!(index.symbol_matches, 1);
    assert_eq!(second.index.symbol_query_cache_hits, 1);
    assert_eq!(second.index.symbol_query_cache_misses, 1);
    assert_eq!(second.index.snapshot_revision, first.index.snapshot_revision);
    assert_eq!(second.index.changed_files, 0);
    assert!(second.index.last_updated_ms >= previous_updated);
    assert!(second.index.warnings.iter().any(|warning| warning == "最新测试状态"));

    index.sync(true).unwrap();
    let different_limit = index.symbols_page("alpha", 2).unwrap();
    assert_eq!(different_limit.items.len(), 2);
    assert_eq!(index.symbol_matches, 2);
    assert_eq!(different_limit.index.symbol_query_cache_hits, 1);
    assert_eq!(different_limit.index.symbol_query_cache_misses, 2);
    assert_eq!(index.symbol_query_cache.len(), 2);
    index.sync(true).unwrap();
    let different_query = index.symbols_page("beta", 1).unwrap();
    assert_eq!(different_query.total, 0);
    assert_eq!(index.symbol_matches, 3);
    assert_eq!(different_query.index.symbol_query_cache_hits, 1);
    assert_eq!(different_query.index.symbol_query_cache_misses, 3);
    assert_eq!(index.symbol_query_cache.len(), 3);
    assert_eq!(index.symbol_query_cache_bytes, index.symbol_query_cache.iter().map(|entry| entry.bytes).sum::<usize>());
    assert!(index.symbol_query_cache_bytes <= super::MAX_SYMBOL_QUERY_CACHE_BYTES);
}

#[test]
fn symbol_query_cache_is_cleared_after_source_changes_and_reports_new_index_status() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    let source = root.join("symbols.ts");
    fs::write(&source, "export function alpha() {}\n").unwrap();
    let mut index = WorkspaceIndex::open(root.clone()).unwrap();
    index.sync(true).unwrap();
    let initial = index.symbols_page("alpha", 10).unwrap();
    assert_eq!(index.symbol_matches, 1);
    let old_revision = initial.index.snapshot_revision;

    let modified = fs::metadata(&source).unwrap().modified().unwrap();
    fs::write(&source, "export function bravo() {}\n").unwrap();
    fs::File::options().write(true).open(&source).unwrap()
        .set_times(fs::FileTimes::new().set_modified(modified + Duration::from_secs(1))).unwrap();
    index.sync(true).unwrap();
    let changed = index.symbols_page("bravo", 10).unwrap();
    assert_eq!(changed.total, 1);
    assert_eq!(changed.index.changed_files, 1);
    assert_ne!(changed.index.snapshot_revision, old_revision);
    assert_eq!(index.symbol_matches, 2);
    let stale_key = serde_json::to_string(&("alpha", 10)).unwrap();
    assert!(!index.symbol_query_cache.iter().any(|entry| entry.key == stale_key));

    fs::write(root.join("added.ts"), "export function charlie() {}\n").unwrap();
    index.sync(true).unwrap();
    let added = index.symbols_page("charlie", 10).unwrap();
    assert_eq!(added.total, 1);
    assert_eq!(added.index.files, 2);
    assert_eq!(index.symbol_matches, 3);

    fs::remove_file(root.join("added.ts")).unwrap();
    index.sync(true).unwrap();
    let deleted = index.symbols_page("charlie", 10).unwrap();
    assert_eq!(deleted.total, 0);
    assert_eq!(deleted.index.files, 1);
    assert_eq!(index.symbol_matches, 4);
}

#[test]
fn incomplete_or_unstable_scans_never_read_or_write_symbol_query_cache() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    fs::write(root.join("symbols.ts"), "export function alpha() {}\n").unwrap();
    fs::write(root.join("large.ts"), vec![b'x'; (crate::source_files::MAX_SOURCE_BYTES + 1) as usize]).unwrap();
    let mut index = WorkspaceIndex::open(root.clone()).unwrap();
    index.sync(true).unwrap();
    assert_eq!(index.status().scan.oversized, 1);
    assert!(!index.query_cacheable);
    index.symbols_page("alpha", 10).unwrap();
    index.symbols_page("alpha", 10).unwrap();
    assert_eq!(index.symbol_matches, 2);
    assert!(index.symbol_query_cache.is_empty());
}

#[test]
fn watcher_revision_invalidates_pages_even_when_source_metadata_is_unchanged() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    fs::write(root.join("symbols.ts"), "export function alpha() {}\n").unwrap();
    let mut index = WorkspaceIndex::open(root).unwrap();
    index.sync(true).unwrap();
    index.symbols_page("alpha", 10).unwrap();
    assert_eq!(index.symbol_matches, 1);
    let cached_revision = index.revision;
    index.watch.signal_change_for_test();
    index.sync(true).unwrap();
    assert_eq!(index.revision, cached_revision);
    assert!(index.symbol_query_cache.is_empty());
    index.symbols_page("alpha", 10).unwrap();
    assert_eq!(index.symbol_matches, 2);
}

#[test]
fn unavailable_watcher_disables_symbol_query_cache_reuse() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    fs::write(root.join("symbols.ts"), "export function alpha() {}\n").unwrap();
    let mut index = WorkspaceIndex::open(root).unwrap();
    index.sync(true).unwrap();
    index.symbols_page("alpha", 10).unwrap();
    assert_eq!(index.symbol_matches, 1);
    index.watch.fail_for_test();
    index.symbols_page("alpha", 10).unwrap();
    index.symbols_page("alpha", 10).unwrap();
    assert_eq!(index.symbol_matches, 3);
    assert!(!index.query_cacheable);
    assert!(index.symbol_query_cache.is_empty());
}

#[test]
fn symbol_query_cache_stays_within_entry_count_and_bytes() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    fs::write(root.join("symbols.ts"), "export function alpha() {}\n").unwrap();
    let mut index = WorkspaceIndex::open(root.clone()).unwrap();
    index.sync(true).unwrap();
    for number in 0..super::MAX_SYMBOL_QUERY_CACHE_ENTRIES + 8 {
        index.symbols_page(&format!("query{number}"), 10).unwrap();
    }
    assert_eq!(index.symbol_query_cache.len(), super::MAX_SYMBOL_QUERY_CACHE_ENTRIES);
    assert!(index.symbol_query_cache_bytes <= super::MAX_SYMBOL_QUERY_CACHE_BYTES);

    index.clear_symbol_query_cache();
    let large_page = (0..500)
        .map(|number| crate::symbols::SymbolInfo {
            name: format!("symbol{number}"), kind: "function".into(), relative_path: "symbols.ts".into(),
            line: number, column: 1, end_line: number, container: None,
            signature: "x".repeat(320), signature_omitted_chars: 0, precision: crate::symbols::Precision::Exact,
        })
        .collect::<Vec<_>>();
    let large_page_bytes = serde_json::to_vec(&("large-page", 500, &large_page)).unwrap().len();
    assert!(large_page_bytes < super::MAX_SYMBOL_QUERY_CACHE_ENTRY_BYTES);
    assert!(large_page_bytes * 9 > super::MAX_SYMBOL_QUERY_CACHE_BYTES);
    for number in 0..9 {
        let key = format!("large-page-{number}");
        let bytes = serde_json::to_vec(&(key.as_str(), 500, &large_page)).unwrap().len();
        index.symbol_query_cache.push(super::SymbolQueryEntry {
            key, items: large_page.clone(), total: 500, bytes,
        });
        index.symbol_query_cache_bytes += bytes;
    }
    assert!(index.symbol_query_cache_bytes > super::MAX_SYMBOL_QUERY_CACHE_BYTES);
    index.query_cacheable = true;
    index.symbols_page("alpha", 10).unwrap();
    assert_eq!(index.symbol_query_cache.len(), 9);
    assert!(!index.symbol_query_cache.iter().any(|entry| entry.key == "large-page-0"));
    assert!(index.symbol_query_cache_bytes <= super::MAX_SYMBOL_QUERY_CACHE_BYTES);
    assert_eq!(index.symbol_query_cache_bytes, index.symbol_query_cache.iter().map(|entry| entry.bytes).sum::<usize>());
}

#[test]
fn failed_refresh_invalidates_existing_symbol_query_pages() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    fs::write(root.join("symbols.ts"), "export function alpha() {}\n").unwrap();
    let mut index = WorkspaceIndex::open(root).unwrap();
    index.sync(true).unwrap();
    index.symbols_page("alpha", 10).unwrap();
    assert_eq!(index.symbol_matches, 1);
    assert_eq!(index.symbol_query_cache.len(), 1);

    index.fail_refresh = true;
    assert!(index.sync(true).is_err());
    assert!(!index.query_cacheable);
    assert!(index.symbol_query_cache.is_empty());
    index.fail_refresh = false;
    index.symbols_page("alpha", 10).unwrap();
    assert_eq!(index.symbol_matches, 2);
    assert!(index.symbol_query_cache.is_empty());
}

#[test]
fn empty_workspace_persists_a_reusable_snapshot() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    let mut first = WorkspaceIndex::open(root.clone()).unwrap();
    first.sync(true).unwrap();
    assert!(!first.rebuild);
    drop(first);
    let mut second = WorkspaceIndex::open(root).unwrap();
    assert!(!second.rebuild);
    second.sync(true).unwrap();
    assert_eq!(second.status().files, 0);
}
