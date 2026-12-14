use crate::{history_catalog, persistent_kv::PersistentKvStore};
use serde_json::{json, Value};
use std::{collections::HashMap, fs, path::Path};

fn seed(root: &Path) -> PersistentKvStore {
    let store = PersistentKvStore::from_app_data(root).unwrap();
    store
        .set("codeghost.provider-config.v1", r#"{"providers":{}}"#)
        .unwrap();
    store
        .set("codeghost.prefs.v1", r#"{"model":"model-a"}"#)
        .unwrap();
    let workspace = root.join("workspace");
    fs::create_dir_all(&workspace).unwrap();
    let sessions = (0..3)
        .map(|id| {
            json!({"id":format!("session-{id}"),"title":format!("会话{id}"),
        "workspacePath":workspace,"status":"done","messages":(0..65).map(|index|
          json!({"t":"user","text":format!("会话{id}消息{index}")})).collect::<Vec<_>>()})
        })
        .collect::<Vec<_>>();
    store
        .set("codeghost.sessions", &json!({"work":sessions}).to_string())
        .unwrap();
    store
}

fn snapshot(store: &PersistentKvStore, known: &HashMap<String, String>) -> Vec<Value> {
    serde_json::to_value(store.sync_snapshot(known).unwrap())
        .unwrap()
        .as_array()
        .unwrap()
        .clone()
}

fn versions(entries: &[Value]) -> HashMap<String, String> {
    entries
        .iter()
        .map(|entry| {
            (
                entry["key"].as_str().unwrap().into(),
                entry["revision"].as_str().unwrap().into(),
            )
        })
        .collect()
}

#[test]
fn unchanged_sync_does_not_expand_or_validate_unrelated_history_pages() {
    let root = tempfile::tempdir().unwrap();
    let store = seed(root.path());
    let file = root.path().join("persistent-kv/codeghost__sessions.json");
    let raw = fs::read_to_string(&file).unwrap();
    let catalog = history_catalog::parse(&raw).unwrap().unwrap();
    fs::remove_file(
        root.path()
            .join("history-v1/pages")
            .join(format!("{}.json", catalog.work[1].pages[1].hash)),
    )
    .unwrap();
    assert!(store.get("codeghost.sessions").is_err());
    let initial = snapshot(&store, &HashMap::new());
    assert!(initial
        .iter()
        .all(|entry| entry["changed"] == true && entry.get("error").is_none()));
    assert!(initial[2].get("value").is_none());
    let same = snapshot(&store, &versions(&initial));
    assert!(same
        .iter()
        .all(|entry| entry["changed"] == false && entry.get("value").is_none()));
    assert_eq!(fs::read_to_string(file).unwrap(), raw);
}

#[test]
fn sync_observes_equal_length_updates_deletion_and_isolates_read_failures() {
    let root = tempfile::tempdir().unwrap();
    let store = seed(root.path());
    let initial = snapshot(&store, &HashMap::new());
    store
        .set("codeghost.prefs.v1", r#"{"model":"model-b"}"#)
        .unwrap();
    store.remove("codeghost.provider-config.v1").unwrap();
    let next = snapshot(&store, &versions(&initial));
    assert_eq!(next[0]["revision"], "absent");
    assert_eq!(next[0]["changed"], true);
    assert!(next[0].get("value").unwrap().is_null());
    assert_ne!(initial[1]["revision"], next[1]["revision"]);
    assert_eq!(next[1]["value"], r#"{"model":"model-b"}"#);
    let file = root.path().join("persistent-kv/codeghost__sessions.json");
    fs::remove_file(&file).unwrap();
    fs::create_dir(&file).unwrap();
    let failed = snapshot(&store, &HashMap::new());
    assert!(failed[2]["error"].is_string());
    assert!(failed[1]["value"].as_str().unwrap().contains("model-b"));
    assert!(store
        .sync_snapshot(&HashMap::from([(
            "codeghost.key.private".into(),
            "absent".into()
        )]))
        .is_err());
    assert!(store
        .sync_snapshot(&HashMap::from([(
            "codeghost.sessions".into(),
            "invalid".into()
        )]))
        .is_err());
}

#[test]
fn selected_history_matches_full_projection_and_ignores_other_message_pages() {
    let root = tempfile::tempdir().unwrap();
    let store = seed(root.path());
    let workspace = root.path().join("workspace").to_string_lossy().to_string();
    let all: Value =
        serde_json::from_str(&store.get("codeghost.sessions").unwrap().unwrap()).unwrap();
    let scoped: Value = serde_json::from_str(
        &store
            .history_view(&workspace, Some("session-0"))
            .unwrap()
            .unwrap(),
    )
    .unwrap();
    assert_eq!(scoped["work"][0], all["work"][0]);
    assert!(scoped["work"][1].get("messages").is_none());
    assert_eq!(scoped["projection"], "read-only");
    let file = root.path().join("persistent-kv/codeghost__sessions.json");
    let raw = fs::read_to_string(&file).unwrap();
    let catalog = history_catalog::parse(&raw).unwrap().unwrap();
    let body = |index: usize| {
        root.path()
            .join("history-v1/pages")
            .join(format!("{}.json", catalog.work[index].pages[1].hash))
    };
    fs::write(body(1), "corrupt unrelated content").unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(
            &store
                .history_view(&workspace, Some("session-0"))
                .unwrap()
                .unwrap()
        )
        .unwrap(),
        scoped
    );
    fs::remove_file(body(0)).unwrap();
    assert!(store.history_view(&workspace, Some("session-0")).is_err());
    let list: Value =
        serde_json::from_str(&store.history_view(&workspace, None).unwrap().unwrap()).unwrap();
    assert_eq!(list["work"].as_array().unwrap().len(), 3);
    assert!(list["work"]
        .as_array()
        .unwrap()
        .iter()
        .all(|session| session.get("messages").is_none()));
    assert_eq!(fs::read_to_string(file).unwrap(), raw);
    assert!(store
        .set("codeghost.sessions", &scoped.to_string())
        .is_err());
    assert!(store.history_view("relative", None).is_err());
    assert!(store.history_view(&workspace, Some("../outside")).is_err());
    let outside: Value = serde_json::from_str(
        &store
            .history_view(&root.path().join("other").to_string_lossy(), None)
            .unwrap()
            .unwrap(),
    )
    .unwrap();
    assert_eq!(outside["work"], json!([]));
}

#[test]
fn inline_history_view_is_read_only_and_does_not_migrate() {
    let root = tempfile::tempdir().unwrap();
    let store = PersistentKvStore::from_app_data(root.path()).unwrap();
    let file = root.path().join("persistent-kv/codeghost__sessions.json");
    let raw = format!("{{ \"work\" : [{{\"id\":\"legacy\",\"workspacePath\":{},\"messages\":[]}}]}}\r\n", json!(root.path()));
    fs::write(&file, &raw).unwrap();
    let projected: Value = serde_json::from_str(&store
            .history_view(&root.path().to_string_lossy(), Some("legacy"))
            .unwrap()
            .unwrap()).unwrap();
    assert_eq!(projected["work"][0], serde_json::from_str::<Value>(&raw).unwrap()["work"][0]);
    assert_eq!(projected["projection"], "read-only");
    assert!(projected["nativeRevisions"]["legacy"].as_str().unwrap().starts_with("native:"));
    assert_eq!(fs::read_to_string(file).unwrap(), raw);
    assert!(!root.path().join("history-v1").exists());
}

#[cfg(feature = "native-cli-runtime")]
#[test]
fn real_native_ide_history_and_sync_read_only_current_body() {
    let root = tempfile::tempdir().unwrap();
    seed(root.path());
    let workspace = root.path().join("workspace");
    let raw =
        fs::read_to_string(root.path().join("persistent-kv/codeghost__sessions.json")).unwrap();
    let catalog = history_catalog::parse(&raw).unwrap().unwrap();
    fs::remove_file(
        root.path()
            .join("history-v1/pages")
            .join(format!("{}.json", catalog.work[1].pages[1].hash)),
    )
    .unwrap();
    let source = format!(
        r#"(async()=>{{
        const request={{workspace:{workspace}}};
        const list=await CodeGhostCore.nativeIdeInspect({{...request,operation:'sessions'}});
        const history=await CodeGhostCore.nativeIdeInspect({{...request,operation:'history',sessionId:'session-0'}});
        const sync=await CodeGhostCore.nativeIdeInspect({{...request,operation:'sync',payload:{{sessionId:'session-0'}}}});
        const snapshot=await invoke('persistent_kv_sync_snapshot',{{known:{{}}}});
        return JSON.stringify({{list,history,sync,snapshot}});
    }})()"#,
        workspace = json!(workspace)
    );
    let result =
        tauri::async_runtime::block_on(crate::js_runtime::evaluate(&source, root.path())).unwrap();
    assert_eq!(result["list"]["sessions"].as_array().unwrap().len(), 3);
    assert_eq!(result["history"]["messages"].as_array().unwrap().len(), 30);
    assert_eq!(
        result["history"]["revision"],
        result["sync"]["sessionRevision"]
    );
    assert_eq!(result["sync"]["deleted"], false);
    assert!(result["snapshot"][2].get("value").is_none());
}
