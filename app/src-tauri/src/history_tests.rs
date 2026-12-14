use crate::{fact_store, history_catalog as data, history_commands, history_search, history_store, persistent_kv::PersistentKvStore};
use serde_json::{json, Value};
use std::{fs, path::Path};

fn session(id: &str, workspace: &str, count: usize) -> Value {
    json!({"id":id,"title":id,"workspacePath":workspace,"messages":(0..count).map(|i|
        json!({"id":format!("{id}-{i}"),"t":if i%2==0{"user"}else{"text"},"text":format!("历史原文 exact_marker_{i} 中文 🦀"),"createdAt":"2026-11-23"})).collect::<Vec<_>>()})
}
fn store(root: &Path, sessions: Vec<Value>) -> PersistentKvStore {
    let kv = PersistentKvStore::from_app_data(root).unwrap();
    kv.set("codeghost.sessions", &json!({"work":sessions,"code":[]}).to_string()).unwrap();
    kv
}
fn snapshot(kv: &PersistentKvStore) -> Value { serde_json::from_str(&kv.get("codeghost.sessions").unwrap().unwrap()).unwrap() }
fn facts(id: &str, expected: usize, state: &str) -> Value {
    json!({"workspacePath":"D:/project/a","id":id,"expectedVersion":expected,"title":"用户约束","content":"保留旧接口",
        "reason":"用户确认当前要求","state":state,"source":{"kind":"user","ref":"desktop-confirmation"},"createdAt":"2026-11-23T00:00:00Z"})
}

#[test]
fn history_pages_are_lazy_and_append_reuses_immutable_bodies() {
    let temp = tempfile::tempdir().unwrap();
    let kv = store(temp.path(), vec![session("one","D:/project/a",130)]);
    let before = kv.session_catalog().unwrap();
    assert_eq!(before.work[0].pages.len(),3);
    let mut view = snapshot(&kv);
    assert!(view["work"][0]["messages"][0]["historyRef"].is_object());
    assert!(view["work"][0]["messages"][0].get("text").is_none());
    assert!(view["work"][0]["messages"][129]["text"].is_string());
    view["work"][0]["messages"].as_array_mut().unwrap().push(json!({"t":"text","text":"append"}));
    kv.set("codeghost.sessions",&view.to_string()).unwrap();
    let after = kv.session_catalog().unwrap();
    assert_eq!(before.work[0].pages[0].hash,after.work[0].pages[0].hash);
    assert_eq!(before.work[0].pages[0].index,after.work[0].pages[0].index);
    assert_ne!(before.work[0].pages[2].hash,after.work[0].pages[2].hash);
    let args=json!({"sessionId":"one","workspacePath":"d:\\project\\A\\","page":before.work[0].pages[0].hash});
    let page=history_search::page(temp.path(),&after,&args).unwrap();
    assert_eq!(page["items"].as_array().unwrap().len(),64);
    assert!(page["items"][0]["message"]["text"].as_str().unwrap().contains("exact_marker_0"));
}

#[test]
fn history_search_covers_old_tools_and_has_snapshot_query_bound_cursors() {
    let temp=tempfile::tempdir().unwrap();
    let mut one=session("one","D:/project/a",130);
    one["messages"][0]["contextMessages"]=json!([{"role":"assistant","content":"","toolExchange":[{"call":{"name":"read_file","id":"c","arguments":{"path":"early.ts"}},"content":"unique_old_tool_output","isError":false}]}]);
    let kv=store(temp.path(),vec![one,session("two","D:/project/a",2),session("foreign","D:/project/b",2)]);
    let catalog=kv.session_catalog().unwrap();
    let args=json!({"workspacePath":"D:/project/a","sessionId":"one","query":"unique_old_tool_output"});
    let result=history_search::search(temp.path(),&catalog,&args).unwrap();
    assert_eq!(result["items"][0]["position"],0);
    let source=&result["items"][0]["sourceId"];
    assert!(history_search::read_source(temp.path(),&catalog,&json!({"workspacePath":"D:/project/b","sessionId":"foreign","sourceId":source})).is_err());
    assert!(history_search::read_source(temp.path(),&catalog,&json!({"workspacePath":"D:/project/a","sourceId":source})).unwrap()["content"].as_str().unwrap().contains("unique_old_tool_output"));
    let mut query=json!({"workspacePath":"D:/project/a","sessionId":"one","query":"历史原文","limit":1});
    let first=history_search::search(temp.path(),&catalog,&query).unwrap();
    query["cursor"]=first["nextCursor"].clone();
    let second=history_search::search(temp.path(),&catalog,&query).unwrap();
    assert_ne!(first["items"][0]["sourceId"],second["items"][0]["sourceId"]);
    query["query"]=json!("exact_marker");
    assert!(history_search::search(temp.path(),&catalog,&query).is_err());
    assert_eq!(history_search::search(temp.path(),&catalog,&json!({"workspacePath":"D:/project/a","query":"exact_marker_0","scope":"project"})).unwrap()["items"].as_array().unwrap().len(),2);
}

#[test]
fn history_read_unicode_is_paged_without_loss() {
    let temp=tempfile::tempdir().unwrap();
    let mut one=session("one","D:/project/a",1);
    one["messages"][0]["text"]=json!("检索标记🦀".repeat(6000));
    let kv=store(temp.path(),vec![one]);
    let catalog=kv.session_catalog().unwrap();
    let hit=history_search::search(temp.path(),&catalog,&json!({"workspacePath":"D:/project/a","sessionId":"one","query":"检索标记"})).unwrap();
    let mut args=json!({"workspacePath":"D:/project/a","sourceId":hit["items"][0]["sourceId"],"offset":0});
    let mut text=String::new();
    loop {
        let page=history_search::read_source(temp.path(),&catalog,&args).unwrap();
        assert!(page["content"].as_str().unwrap().chars().count()<=12000);
        text.push_str(page["content"].as_str().unwrap());
        if page["nextOffset"].is_null(){break;}
        args["offset"]=page["nextOffset"].clone();
    }
    assert_eq!(serde_json::from_str::<Value>(&text).unwrap()["text"],"检索标记🦀".repeat(6000));
}

#[test]
fn history_deleted_and_edited_sources_do_not_read_stale_pages() {
    let temp=tempfile::tempdir().unwrap();
    let kv=store(temp.path(),vec![session("one","D:/project/a",130)]);
    let catalog=kv.session_catalog().unwrap();
    let hit=history_search::search(temp.path(),&catalog,&json!({"workspacePath":"D:/project/a","sessionId":"one","query":"exact_marker_0"})).unwrap();
    let read=json!({"workspacePath":"D:/project/a","sourceId":hit["items"][0]["sourceId"]});
    let mut view=snapshot(&kv);
    let page=history_search::page(temp.path(),&catalog,&json!({"workspacePath":"D:/project/a","sessionId":"one","page":catalog.work[0].pages[0].hash})).unwrap();
    for item in page["items"].as_array().unwrap(){view["work"][0]["messages"][item["position"].as_u64().unwrap() as usize]=item["message"].clone();}
    view["work"][0]["messages"][0]["text"]=json!("changed");
    kv.set("codeghost.sessions",&view.to_string()).unwrap();
    assert!(history_search::read_source(temp.path(),&kv.session_catalog().unwrap(),&read).is_err());
    let mut deleted=snapshot(&kv);deleted["work"]=json!([]);
    kv.set("codeghost.sessions",&deleted.to_string()).unwrap();
    assert!(history_search::read_source(temp.path(),&kv.session_catalog().unwrap(),&read).is_err());
}

#[test]
fn history_corrupt_page_and_forged_references_fail_closed() {
    let temp=tempfile::tempdir().unwrap();
    let kv=store(temp.path(),vec![session("one","D:/project/a",65)]);
    let mut view=snapshot(&kv);
    view["work"][0]["messages"][0]["historyRef"]["digest"]=json!("0".repeat(64));
    assert!(kv.set("codeghost.sessions",&view.to_string()).is_err());
    let catalog=kv.session_catalog().unwrap();
    fs::write(data::directory(temp.path(),"pages").unwrap().join(format!("{}.json",catalog.work[0].pages[0].hash)),b"[]").unwrap();
    assert!(history_search::page(temp.path(),&catalog,&json!({"workspacePath":"D:/project/a","sessionId":"one","page":catalog.work[0].pages[0].hash})).is_err());
    assert!(kv.set("codeghost.sessions","broken").is_err());
}

#[test]
fn history_cas_and_guarded_writes_preserve_newer_records() {
    let temp=tempfile::tempdir().unwrap();
    let kv=store(temp.path(),vec![session("one","D:/project/a",65)]);
    let before=kv.get("codeghost.sessions").unwrap().unwrap();
    let mut change:Value=serde_json::from_str(&before).unwrap();change["work"][0]["title"]=json!("new title");
    let changed=kv.compare_exchange_guarded("codeghost.sessions",Some(&before),Some(&change.to_string()),&[]).unwrap();
    assert!(changed.swapped);
    assert!(!kv.compare_exchange("codeghost.sessions",Some(&before),Some(&before)).unwrap().swapped);
    assert!(kv.set("codeghost.sessions",&before).unwrap_err().contains("STORAGE_CONFLICT"));
    assert_eq!(snapshot(&kv)["work"][0]["title"],"new title");
}

#[test]
fn history_legacy_migration_backed_up_and_duplicate_ids_rejected() {
    let temp=tempfile::tempdir().unwrap();
    let original=json!({"work":[session("one","D:/project/a",65)]}).to_string();
    let stored=history_store::prepare(temp.path(),Some(&original),&original).unwrap().unwrap();
    assert!(data::parse(&stored).unwrap().is_some());
    let backup=data::directory(temp.path(),"migration").unwrap().join(format!("{}.json",data::hash(original.as_bytes())));
    assert_eq!(fs::read_to_string(backup).unwrap(),original);
    let duplicate=json!({"work":[session("same","D:/project/a",1),session("same","D:/project/b",1)]}).to_string();
    assert!(history_store::prepare(temp.path(),None,&duplicate).is_err());
}

#[test]
fn opening_two_thousand_legacy_sessions_does_not_rewrite_or_migrate_them(){
    let temp=tempfile::tempdir().unwrap();
    let kv=PersistentKvStore::from_app_data(temp.path()).unwrap();
    let original=json!({"work":(0..2000).map(|i|session(&format!("legacy-{i}"),"D:/project/a",2)).collect::<Vec<_>>()}).to_string();
    let file=temp.path().join("persistent-kv/codeghost__sessions.json");
    fs::write(&file,&original).unwrap();
    assert_eq!(kv.get("codeghost.sessions").unwrap().as_deref(),Some(original.as_str()));
    assert_eq!(fs::read_to_string(&file).unwrap(),original);
    assert!(!temp.path().join("history-v1").exists(),"只读列表不得创建分页或迁移文件");
}

#[test]
fn history_blank_workspace_does_not_grant_cross_session_access() {
    let temp=tempfile::tempdir().unwrap();
    let kv=store(temp.path(),vec![session("one","",1),session("two","",1)]);
    let catalog=kv.session_catalog().unwrap();
    let result=history_search::search(temp.path(),&catalog,&json!({"workspacePath":"","sessionId":"one","query":"原文"})).unwrap();
    assert_eq!(result["items"].as_array().unwrap().len(),1);
    assert!(history_search::search(temp.path(),&catalog,&json!({"workspacePath":"","sessionId":"one","query":"原文","scope":"project"})).is_err());
    assert!(history_search::read_source(temp.path(),&catalog,&json!({"workspacePath":"","sessionId":"two","sourceId":result["items"][0]["sourceId"]})).is_err());
}

#[test]
fn history_facts_candidates_never_replace_confirmed_versions_and_restore_appends() {
    let temp=tempfile::tempdir().unwrap();
    let commit=|args:&Value|fact_store::dispatch(temp.path(),"facts_commit",args).unwrap();
    commit(&facts("constraint",0,"active"));
    let mut candidate=facts("constraint",1,"candidate");candidate["sessionId"]=json!("one");candidate["content"]=json!("模型推测的新要求");
    fact_store::dispatch(temp.path(),"facts_propose",&candidate).unwrap();
    let active=fact_store::dispatch(temp.path(),"facts_active",&facts("constraint",0,"active")).unwrap();
    assert_eq!(active["items"][0]["version"],1);
    assert_eq!(active["items"][0]["verified"],false);
    assert!(fact_store::dispatch(temp.path(),"facts_commit",&facts("constraint",1,"active")).is_err());
    commit(&facts("constraint",2,"retired"));
    assert!(fact_store::dispatch(temp.path(),"facts_active",&facts("constraint",0,"active")).unwrap()["items"].as_array().unwrap().is_empty());
    commit(&facts("constraint",3,"active"));
    commit(&facts("constraint",4,"deleted"));
    commit(&facts("constraint",5,"active"));
    let versions=fact_store::dispatch(temp.path(),"facts_versions",&facts("constraint",0,"active")).unwrap();
    assert_eq!(versions["items"].as_array().unwrap().len(),6);
    assert_eq!(versions["items"][0]["version"],6);
    assert_eq!(versions["items"][4]["state"],"candidate");
}

#[test]
fn history_facts_isolation_review_and_agent_boundary_are_enforced() {
    let temp=tempfile::tempdir().unwrap();
    let args=facts("constraint",0,"active");
    assert!(history_commands::dispatch_agent(temp.path(),"facts_commit",&args).is_err());
    let mut forged=args.clone();forged["source"]["kind"]=json!("history");
    assert!(fact_store::dispatch(temp.path(),"facts_commit",&forged).is_err());
    fact_store::dispatch(temp.path(),"facts_commit",&args).unwrap();
    let mut other=args;other["workspacePath"]=json!("D:/project/b");
    assert!(fact_store::dispatch(temp.path(),"facts_list",&other).unwrap()["items"].as_array().unwrap().is_empty());
    assert!(history_commands::dispatch(temp.path(),"facts_propose",&other).is_err());
}

#[test]
fn history_facts_pagination_and_version_races_preserve_one_winner() {
    let temp=tempfile::tempdir().unwrap();
    for index in 0..23 {fact_store::dispatch(temp.path(),"facts_commit",&facts(&format!("f{index:02}"),0,"active")).unwrap();}
    let first=fact_store::dispatch(temp.path(),"facts_list",&json!({"workspacePath":"D:/project/a","limit":20})).unwrap();
    assert_eq!(first["items"].as_array().unwrap().len(),20);
    let last=fact_store::dispatch(temp.path(),"facts_list",&json!({"workspacePath":"D:/project/a","offset":first["nextOffset"],"snapshot":first["snapshot"]})).unwrap();
    assert_eq!(last["items"].as_array().unwrap().len(),3);
    let handles:Vec<_>=(0..2).map(|_|{let root=temp.path().to_owned();std::thread::spawn(move||fact_store::dispatch(&root,"facts_commit",&facts("f00",1,"active")))}).collect();
    assert_eq!(handles.into_iter().filter_map(|handle|handle.join().unwrap().ok()).count(),1);
    assert!(fact_store::dispatch(temp.path(),"facts_list",&json!({"workspacePath":"D:/project/a","offset":first["nextOffset"],"snapshot":first["snapshot"]})).is_err());
}

#[test]
fn history_thousands_of_turns_project_only_keeps_last_page_bodies_in_snapshot() {
    let temp=tempfile::tempdir().unwrap();
    let kv=store(temp.path(),vec![session("one","D:/project/a",4097)]);
    let view=snapshot(&kv);
    let messages=view["work"][0]["messages"].as_array().unwrap();
    assert_eq!(messages.len(),4097);
    assert_eq!(messages.iter().filter(|message|message["text"].is_string()).count(),1);
    let catalog=kv.session_catalog().unwrap();
    let result=history_search::search(temp.path(),&catalog,&json!({"workspacePath":"D:/project/a","sessionId":"one","query":"exact_marker_0"})).unwrap();
    assert_eq!(result["items"][0]["position"],0);
}
