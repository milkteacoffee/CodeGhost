use crate::{history_catalog, persistent_kv::PersistentKvStore};
use serde_json::{json, Value};
use std::{fs, path::Path};
use std::collections::HashSet;

fn seed(root: &Path, large: bool) -> (PersistentKvStore, String, String) {
    let store = PersistentKvStore::from_app_data(root).unwrap();
    let workspace = root.join("workspace").to_string_lossy().into_owned();
    let sessions: Vec<Value> = (0..if large {40} else {3}).map(|index| json!({
        "id":format!("session-{index}"),"title":format!("会话{index}"),"workspacePath":workspace,
        "status":"done","messages":(0..65).map(|number|json!({"t":"user",
            "text":format!("BODY_{index}_{number}_{}", "正文".repeat(if large {2100} else {2}))})).collect::<Vec<_>>()
    })).collect();
    let raw = json!({"work":sessions,"code":[]}).to_string();
    fs::write(root.join("persistent-kv/codeghost__sessions.json"), &raw).unwrap();
    (store, workspace, raw)
}

fn operation(store: &PersistentKvStore, workspace: &str, action: Value) -> Value {
    store.history_operation(workspace, &action).unwrap()
}

#[test]
fn history_workbench_large_legacy_read_stays_native_and_read_only() {
    let root = tempfile::tempdir().unwrap();
    let (store, workspace, raw) = seed(root.path(), true);
    assert!(raw.len() > 32_000_000);
    let list = operation(&store, &workspace, json!({"action":"sessionList"}));
    assert_eq!(list["sessions"].as_array().unwrap().len(), 40);
    assert!(list.to_string().len() < 50_000);
    let view: Value = serde_json::from_str(&store.history_view(&workspace, Some("session-0")).unwrap().unwrap()).unwrap();
    assert_eq!(view["work"][0]["messages"].as_array().unwrap().len(), 65);
    assert!(view["work"][1].get("messages").is_none());
    assert_eq!(list["sessions"][0]["revision"], view["nativeRevisions"]["session-0"]);
    assert_eq!(fs::read_to_string(root.path().join("persistent-kv/codeghost__sessions.json")).unwrap(), raw);
    assert!(!root.path().join("history-v1").exists());
}

#[test]
fn history_workbench_metadata_migration_and_stale_write_are_safe() {
    let root = tempfile::tempdir().unwrap();
    let (store, workspace, raw) = seed(root.path(), false);
    let info = operation(&store, &workspace, json!({"action":"sessionInfo","sessionId":"session-0"}));
    let request = json!({"action":"sessionRename","sessionId":"session-0","revision":info["revision"],"title":"新标题"});
    operation(&store, &workspace, request.clone());
    assert!(store.history_operation(&workspace, &request).is_err());
    let full: Value = serde_json::from_str(&store.get("codeghost.sessions").unwrap().unwrap()).unwrap();
    assert_eq!(full["work"][0]["title"], "新标题");
    assert_eq!(full["work"][1]["messages"].as_array().unwrap().len(), 65);
    let backups: Vec<_> = fs::read_dir(root.path().join("history-v1/migration")).unwrap().collect();
    assert_eq!(backups.len(), 1);
    assert_eq!(fs::read_to_string(backups[0].as_ref().unwrap().path()).unwrap(), raw);
}

#[test]
fn history_workbench_bad_unrelated_page_does_not_block_management() {
    let root = tempfile::tempdir().unwrap();
    let (store, workspace, raw) = seed(root.path(), false);
    store.set("codeghost.sessions", &raw).unwrap();
    let catalog_raw = fs::read_to_string(root.path().join("persistent-kv/codeghost__sessions.json")).unwrap();
    let catalog = history_catalog::parse(&catalog_raw).unwrap().unwrap();
    fs::remove_file(root.path().join("history-v1/pages").join(format!("{}.json",catalog.work[1].pages.last().unwrap().hash))).unwrap();
    assert!(store.get("codeghost.sessions").is_err());
    let list = operation(&store, &workspace, json!({"action":"sessionList"}));
    operation(&store, &workspace, json!({"action":"sessionRename","sessionId":"session-0","revision":list["sessions"][0]["revision"],"title":"仍可改名"}));
    assert!(store.history_view(&workspace,Some("session-0")).is_ok());
    assert!(store.history_view(&workspace,Some("session-1")).is_err());
}

#[test]
fn history_workbench_rejects_scope_corruption_and_running_mutations() {
    let root = tempfile::tempdir().unwrap();
    let (store, workspace, _) = seed(root.path(), false);
    assert!(store.history_operation("relative",&json!({"action":"sessionList"})).is_err());
    assert!(store.history_operation(&root.path().join("other").to_string_lossy(),&json!({"action":"sessionInfo","sessionId":"session-0"})).is_err());
    let info = operation(&store,&workspace,json!({"action":"sessionInfo","sessionId":"session-0"}));
    for action in ["unsupported","sessionDelete"] {
        assert!(store.history_operation(&workspace,&json!({"action":action,"sessionId":"session-0","revision":"stale"})).is_err());
    }
    operation(&store,&workspace,json!({"action":"sessionArchive","sessionId":"session-0","revision":info["revision"],"archived":true}));
    assert_eq!(operation(&store,&workspace,json!({"action":"sessionList","archived":true}))["sessions"].as_array().unwrap().len(),1);
    let file=root.path().join("persistent-kv/codeghost__sessions.json");
    fs::write(&file,"{broken").unwrap();
    assert!(store.history_operation(&workspace,&json!({"action":"sessionList"})).is_err());
    assert_eq!(fs::read_to_string(file).unwrap(),"{broken");
}

#[test]
fn global_history_lists_all_kinds_projects_and_legacy_code_without_reading_bodies() {
    let root = tempfile::tempdir().unwrap();
    let (store, workspace, _) = seed(root.path(), false);
    let other = root.path().join("other").to_string_lossy().into_owned();
    let sessions: Vec<Value> = (0..235).map(|i| json!({"id":format!("global-{i}"),"title":format!("会话{i}"),
        "workspacePath":if i%3==0 { "" } else if i%3==1 { &workspace } else { &other },
        "workspaceKind":if i%3==0 { "default" } else { "project" },"status":"done","messages":[{"t":"user","text":"GLOBAL_BODY"}]})).collect();
    let raw = json!({"work":sessions,"code":[{"id":"legacy-code","title":"旧代码会话","workspacePath":other,
        "workspaceKind":"project","status":"done","messages":[{"t":"text","text":"LEGACY_BODY"}]}]}).to_string();
    fs::write(root.path().join("persistent-kv/codeghost__sessions.json"), &raw).unwrap();
    let first=operation(&store,&workspace,json!({"action":"sessionList","scope":"all"}));
    assert_eq!(first["total"],236); assert_eq!(first["sessions"].as_array().unwrap().len(),100);
    assert!(!first.to_string().contains("GLOBAL_BODY"));
    let second=operation(&store,&workspace,json!({"action":"sessionList","scope":"all","cursor":first["nextCursor"]}));
    let third=operation(&store,&workspace,json!({"action":"sessionList","scope":"all","cursor":second["nextCursor"]}));
    assert_eq!(third["sessions"].as_array().unwrap().len(),36);assert!(third["nextCursor"].is_null());
    let ids:HashSet<_>=[&first,&second,&third].into_iter().flat_map(|page|page["sessions"].as_array().unwrap())
        .map(|row|row["id"].as_str().unwrap()).collect();assert_eq!(ids.len(),236);
    let ordinary=operation(&store,&workspace,json!({"action":"sessionList","scope":"all","kind":"default"}));
    assert_eq!(ordinary["total"],79);assert!(ordinary["sessions"].as_array().unwrap().iter().all(|row|row["workspaceKind"]=="default"));
    let filtered=operation(&store,&workspace,json!({"action":"sessionList","scope":"all","query":"旧代码"}));
    assert_eq!(filtered["total"],1);assert_eq!(filtered["sessions"][0]["canContinue"],false);
    for (id,expected) in [("global-0","GLOBAL_BODY"),("global-2","GLOBAL_BODY"),("legacy-code","LEGACY_BODY")] {
        let preview=operation(&store,&workspace,json!({"action":"sessionPreview","sessionId":id}));
        assert!(preview["session"]["messages"].to_string().contains(expected));assert_eq!(preview["canContinue"],false);
    }
    assert_eq!(operation(&store,&workspace,json!({"action":"sessionPreview","sessionId":"global-1"}))["canContinue"],true);
    assert_eq!(fs::read_to_string(root.path().join("persistent-kv/codeghost__sessions.json")).unwrap(),raw);
    assert!(!root.path().join("history-v1").exists());
}

#[test]
fn global_history_rejects_stale_cursor_invalid_kind_missing_id_and_keeps_project_write_guard() {
    let root=tempfile::tempdir().unwrap();let(store,workspace,_)=seed(root.path(),false);
    for input in [json!({"action":"sessionList","scope":"all","cursor":"stale:100"}),
        json!({"action":"sessionList","scope":"all","cursor":1}),
        json!({"action":"sessionList","scope":"all","kind":"unknown"}),
        json!({"action":"sessionList","scope":"all","query":"a".repeat(201)}),
        json!({"action":"sessionPreview","sessionId":"missing"}),json!({"action":"sessionPreview","sessionId":"../outside"})] {
        assert!(store.history_operation(&workspace,&input).is_err());
    }
    let list=operation(&store,&workspace,json!({"action":"sessionList","scope":"all"}));
    let wrong=root.path().join("other").to_string_lossy().into_owned();
    assert!(store.history_operation(&wrong,&json!({"action":"sessionDelete","scope":"all","sessionId":"session-0",
        "revision":list["sessions"][0]["revision"]})).is_err());
    store.set("codeghost.sessions",&serde_json::json!({"work":[{"id":"paged","title":"分页会话","workspacePath":"",
        "workspaceKind":"default","messages":[{"t":"user","text":"内容"}]}]}).to_string()).unwrap();
    assert_eq!(operation(&store,&workspace,json!({"action":"sessionPreview","sessionId":"paged"}))["session"]["messages"][0]["text"],"内容");
}
