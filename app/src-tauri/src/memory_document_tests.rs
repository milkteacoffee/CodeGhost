use super::*;
use crate::persistent_kv::{guarded::SnapshotGuard, PersistentKvStore};

fn fixture(revision: usize) -> String {
    json!([{"id":"fixture","title":"中文偏好","content":"## 约定\n\n不要修改 API。\n```rs\n// -->\n```\n<!-- codeghost-entry -->\n🙂","rev":revision,"enabled":true}]).to_string()
}

#[test]
fn markdown_round_trip_is_lossless_for_code_unicode_and_boundary_like_content() {
    let raw = fixture(1);
    let markdown = encode(&raw).unwrap();
    assert!(markdown.contains("## 约定\n\n不要修改 API。"));
    assert!(markdown.contains("🙂"));
    assert_eq!(decode(&markdown).unwrap(),raw);
    assert_eq!(decode(&encode("[]").unwrap()).unwrap(),"[]");
    let special = json!([{"content":"","title":"<!-- --> < >","unknown":{"x":1}}]).to_string();
    assert_eq!(decode(&encode(&special).unwrap()).unwrap(),special);
    assert!(is_memory_key("codeghost.user-memory.v1"));
    assert!(is_memory_key("codeghost.project-memory.v1"));
    assert!(!is_memory_key("codeghost.prefs.v1"));
}

#[test]
fn malformed_documents_fail_closed() {
    for raw in ["null","{}","bad","[1]","[{}]","[{\"content\":4}]"] { assert!(encode(raw).is_err(),"{raw}"); }
    for text in ["", "no header", "<!-- codeghost-memory-v1 -->\n\nx",
        "<!-- codeghost-memory-v1 -->\n\n<!-- codeghost-entry ",
        "<!-- codeghost-memory-v1 -->\n\n<!-- codeghost-entry bad -->\n",
        "<!-- codeghost-memory-v1 -->\n\n<!-- codeghost-entry {} -->\n"] { assert!(decode(text).is_err(),"{text}"); }
    for frame in [json!({"record":{},"contentBytes":-1}), json!({"record":{},"contentBytes":1}),
        json!({"record":{},"contentBytes":99}), json!({"record":[],"contentBytes":4}),
        json!({"record":{"content":"duplicate"},"contentBytes":4})] {
        let text = format!("{HEADER}{ENTRY}{frame}{END}🙂\n\n");
        assert!(decode(&text).is_err(),"{text}");
    }
    assert!(decode(&format!("{HEADER}{ENTRY}{}{END}bodywrong",json!({"record":{},"contentBytes":4}))).is_err());
}

#[test]
fn legacy_kv_migrates_without_losing_original_and_markdown_is_authoritative() {
    let root = tempfile::tempdir().unwrap();
    let store = PersistentKvStore::from_app_data(root.path()).unwrap();
    let legacy = root.path().join("persistent-kv/codeghost__user-memory__v1.json");
    fs::write(&legacy,fixture(1)).unwrap();
    assert_eq!(store.get("codeghost.user-memory.v1").unwrap().unwrap(),fixture(1));
    let markdown = legacy.with_extension("md");
    assert!(markdown.exists()); assert_eq!(fs::read_to_string(&legacy).unwrap(),fixture(1));
    assert_eq!(store.list().unwrap().iter().filter(|entry|entry.key=="codeghost.user-memory.v1").count(),1);
    let conflict = store.compare_exchange("codeghost.user-memory.v1",None,Some(&fixture(2))).unwrap();
    assert!(!conflict.swapped); assert_eq!(conflict.current_value,Some(fixture(1)));
    assert!(store.compare_exchange("codeghost.user-memory.v1",Some(&fixture(1)),Some(&fixture(2))).unwrap().swapped);
    assert_eq!(store.get("codeghost.user-memory.v1").unwrap(),Some(fixture(2)));
    let preserved = fs::read_to_string(&markdown).unwrap();
    assert!(store.set("codeghost.user-memory.v1","[null]").is_err());
    assert_eq!(fs::read_to_string(&markdown).unwrap(),preserved);
    fs::write(&markdown,"corrupt").unwrap();
    assert!(store.get("codeghost.user-memory.v1").is_err());
    assert!(store.compare_exchange("codeghost.user-memory.v1",None,Some("[]")).is_err());
    assert_eq!(fs::read_to_string(&markdown).unwrap(),"corrupt");
    store.remove("codeghost.user-memory.v1").unwrap();
    assert!(!legacy.exists() && !markdown.exists());
    assert_eq!(store.get("codeghost.user-memory.v1").unwrap(),None);
}

#[test]
fn guarded_memory_cas_preserves_guards_and_does_not_resurrect_deleted_legacy() {
    let root = tempfile::tempdir().unwrap();
    let store = PersistentKvStore::from_app_data(root.path()).unwrap();
    let key = "codeghost.project-memory.v1";
    store.set(key,&fixture(1)).unwrap(); store.set("codeghost.guard","first").unwrap();
    let guard = |expected: &str| vec![SnapshotGuard{key:"codeghost.guard".into(),expected:Some(expected.into())}];
    assert!(!store.compare_exchange_guarded(key,Some(&fixture(1)),Some(&fixture(2)),&guard("stale")).unwrap().swapped);
    assert!(!store.compare_exchange_guarded(key,None,Some(&fixture(2)),&guard("first")).unwrap().swapped);
    assert!(store.compare_exchange_guarded(key,Some(&fixture(1)),Some(&fixture(2)),&guard("first")).unwrap().swapped);
    assert!(store.compare_exchange_guarded(key,Some(&fixture(2)),Some("{}"),&guard("first")).is_err());
    assert_eq!(store.get(key).unwrap(),Some(fixture(2)));
    fs::write(root.path().join("persistent-kv/codeghost__project-memory__v1.json"),fixture(1)).unwrap();
    assert!(store.compare_exchange_guarded(key,Some(&fixture(2)),None,&guard("first")).unwrap().swapped);
    assert_eq!(store.get(key).unwrap(),None);
    assert!(!root.path().join("persistent-kv/codeghost__project-memory__v1.json").exists());
    assert!(store.compare_exchange(key,None,Some("[]")).unwrap().swapped);
    assert!(store.compare_exchange(key,Some("[]"),None).unwrap().swapped);
    assert_eq!(store.get(key).unwrap(),None);
}

#[test]
fn corrupted_legacy_is_not_migrated_and_invalid_write_does_not_set_marker() {
    let root = tempfile::tempdir().unwrap();
    let store = PersistentKvStore::from_app_data(root.path()).unwrap();
    let legacy = root.path().join("persistent-kv/codeghost__user-memory__v1.json");
    fs::write(&legacy,"{}").unwrap();
    assert!(store.get("codeghost.user-memory.v1").is_err());
    assert!(!legacy.with_extension("md").exists());
    assert!(store.compare_exchange("codeghost.project-memory.v1",None,Some("{}")).is_err());
    assert_eq!(store.get("codeghost.kv-migrated.project-memory.v1").unwrap(),None);
    store.set("codeghost.other","not markdown").unwrap();
    fs::write(root.path().join("persistent-kv/codeghost__other.md"),"ignored").unwrap();
    assert!(store.list().err().unwrap().contains("损坏"));
    fs::remove_file(legacy).unwrap();
    assert_eq!(store.list().unwrap().iter().filter(|entry|entry.key=="codeghost.other").count(),1);
}

#[test]
fn facts_preserve_legacy_hashes_and_use_verified_markdown_for_new_versions() {
    let root = tempfile::tempdir().unwrap();
    let record = json!({"id":"rule","version":1,"content":"# 必须保留\n\n中文约定"});
    let digest = write_fact(root.path(),&record).unwrap();
    assert!(root.path().join(format!("history-v1/fact-versions/{digest}.md")).exists());
    assert_eq!(read_fact(root.path(),&digest).unwrap(),record);
    assert_eq!(write_fact(root.path(),&record).unwrap(),digest);
    let legacy = crate::history_catalog::write(root.path(),"fact-versions",&serde_json::to_vec(&record).unwrap()).unwrap();
    assert_eq!(read_fact(root.path(),&legacy).unwrap(),record);
    assert!(read_fact(root.path(),"../unsafe").is_err());
    fs::write(root.path().join(format!("history-v1/fact-versions/{digest}.md")),"corrupt").unwrap();
    assert!(read_fact(root.path(),&digest).unwrap_err().contains("散列"));
    let invalid = encode("[]").unwrap(); let hash = crate::history_catalog::hash(invalid.as_bytes());
    fs::write(root.path().join(format!("history-v1/fact-versions/{hash}.md")),invalid).unwrap();
    assert!(read_fact(root.path(),&hash).is_err());
    let legacy_invalid = crate::history_catalog::write(root.path(),"fact-versions",b"not-json").unwrap();
    assert!(read_fact(root.path(),&legacy_invalid).unwrap_err().contains("损坏"));
    let oversized = root.path().join(format!("history-v1/fact-versions/{}.md","a".repeat(64)));
    fs::File::create(&oversized).unwrap().set_len(crate::history_catalog::MAX_PAGE_BYTES+1).unwrap();
    assert!(read_fact(root.path(),&"a".repeat(64)).unwrap_err().contains("超限"));
    let non_file = root.path().join(format!("history-v1/fact-versions/{}.md","b".repeat(64)));
    fs::create_dir(&non_file).unwrap();
    assert!(read_fact(root.path(),&"b".repeat(64)).unwrap_err().contains("存储失败"));
    assert!(write_fact(Path::new("relative"),&record).is_err());
    assert!(write_fact(root.path(),&Value::Null).is_err());
    let damaged = format!("{HEADER}broken"); let hash = crate::history_catalog::hash(damaged.as_bytes());
    fs::write(root.path().join(format!("history-v1/fact-versions/{hash}.md")),damaged).unwrap();
    assert!(read_fact(root.path(),&hash).is_err());
}
