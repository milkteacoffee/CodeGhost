use crate::{code_workspace, indexer::IndexState, source_files::context_policy::{self, ContextPolicy}};
use serde_json::json;

#[test]
fn project_index_controls_real_counts_ignore_rules_and_clear_without_touching_source() {
    let temp=tempfile::tempdir().unwrap();let root=temp.path().canonicalize().unwrap();
    std::fs::write(root.join("visible.ts"),"export function visibleGhost() {}\n// 本地\n").unwrap();
    std::fs::write(root.join("private.ts"),"export function privateGhost() {}\n").unwrap();
    std::fs::write(root.join(".env"),"SECRET=synthetic\n").unwrap();
    std::fs::write(root.join("package.json"),r#"{"dependencies":{"react":"1"},"devDependencies":{"tailwindcss":"1"}}"#).unwrap();
    let index=IndexState::default();
    let empty=code_workspace::execute(&index,&root,&json!({"command":"status"})).unwrap();
    assert_eq!(empty["index"]["files"],0);
    let built=code_workspace::execute(&index,&root,&json!({"command":"rebuild"})).unwrap();
    assert_eq!(built["index"]["files"],3);assert!(built["index"]["lines"].as_u64().unwrap()>=4);
    assert_eq!(built["frameworks"],json!(["React","Tailwind CSS"]));
    let other=IndexState::default();
    assert_eq!(other.cached_status(&root,false).unwrap().files,3);
    let revision=built["policyRevision"].as_str().unwrap();
    let policy=ContextPolicy{ignore_rules:"private.ts".into(),..ContextPolicy::default()};
    code_workspace::execute(&index,&root,&json!({"command":"savePolicy","policy":policy,"revision":revision})).unwrap();
    assert!(context_policy::save(&root,ContextPolicy::default(),revision).is_err());
    let matches=code_workspace::search(&index,&root,"Ghost","",10,true).unwrap();
    assert!(matches.items.iter().all(|item|item.relative_path!="private.ts"));
    assert!(crate::source_files::read_source(&root,".env").is_err());
    assert!(crate::source_files::read_source(&root,"private.ts").is_err());
    code_workspace::execute(&index,&root,&json!({"command":"clear"})).unwrap();
    assert_eq!(index.cached_status(&root,false).unwrap().files,0);
    assert_eq!(other.cached_status(&root,false).unwrap().files,0);
    assert!(std::fs::read_to_string(root.join("visible.ts")).unwrap().contains("visibleGhost"));
}

#[test]
fn syntax_strategy_and_corrupt_policy_fail_closed() {
    let temp=tempfile::tempdir().unwrap();let root=temp.path().canonicalize().unwrap();
    std::fs::write(root.join("code.rs"),"pub fn syntax_probe() {}\n").unwrap();
    let policy=ContextPolicy{algorithm:"syntax".into(),threshold:0.9,..ContextPolicy::default()};
    context_policy::save(&root,policy,&context_policy::revision(&root).unwrap()).unwrap();
    let result=code_workspace::search(&IndexState::default(),&root,"syntax_probe","",10,true).unwrap();
    assert_eq!(result.items.len(),1);assert!(result.note.contains("不是向量"));
    assert!(code_workspace::search(&IndexState::default(),&root,"probe","../",10,true).is_err());
    std::fs::write(root.join(".codeghost/context.json"),"{broken").unwrap();
    assert!(code_workspace::execute(&IndexState::default(),&root,&json!({"command":"rebuild"})).is_err());
    assert!(crate::source_files::workspace_walk(&root).filter_map(Result::ok).count()<=1);
}

#[test]
fn policies_reject_unknown_algorithms_bad_ranges_and_reinclusion() {
    for policy in [ContextPolicy{algorithm:"vector".into(),..ContextPolicy::default()},
        ContextPolicy{threshold:2.0,..ContextPolicy::default()},ContextPolicy{ignore_rules:"!.env".into(),..ContextPolicy::default()},
        ContextPolicy{ignore_rules:"a".repeat(16385),..ContextPolicy::default()}] {
        assert!(context_policy::validate(&policy).is_err());
    }
    let temp=tempfile::tempdir().unwrap();
    assert!(code_workspace::execute(&IndexState::default(),temp.path(),&json!({"command":"unknown"})).is_err());
}

#[test]
fn policy_defaults_cannot_be_removed_and_status_is_read_only_for_source_contents() {
    let temp=tempfile::tempdir().unwrap();let root=temp.path().canonicalize().unwrap();
    let source="export const profile_probe = 1;\n";
    std::fs::write(root.join("kept.ts"),source).unwrap();
    std::fs::write(root.join("secret.env"),"DUMMY=not-a-secret").unwrap();
    std::fs::write(root.join(".env.local"),"DUMMY=not-a-secret").unwrap();
    std::fs::write(root.join("test.lock"),"dependency").unwrap();
    context_policy::save(&root,ContextPolicy{ignore_rules:String::new(),..ContextPolicy::default()},&context_policy::revision(&root).unwrap()).unwrap();
    let index=IndexState::default();
    let report=code_workspace::execute(&index,&root,&json!({"command":"status"})).unwrap();assert_eq!(report["index"]["files"],0);
    let result=code_workspace::execute(&index,&root,&json!({"command":"rebuild"})).unwrap();
    assert_eq!(result["index"]["files"],1);
    assert_eq!(std::fs::read_to_string(root.join("kept.ts")).unwrap(),source);
    assert!(crate::source_files::read_source(&root,".env.local").is_err());
    assert!(crate::source_files::read_source(&root,"test.lock").is_err());
    std::fs::write(root.join(".codeghost/context.json")," ".repeat(32769)).unwrap();
    assert!(context_policy::load(&root).unwrap_err().contains("32KiB"));
}
