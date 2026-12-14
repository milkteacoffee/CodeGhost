use crate::{knowledge::{self, ReadRequest, Request}, knowledge_files::Directory, knowledge_model::{self as model, Category, Draft}, workspace::WorkspaceState};
use serde_json::{json, Value};
use std::{fs, path::Path};

fn draft(title: &str, content: &str) -> Draft { Draft { title: title.into(), content: content.into(), category: Category::Decision } }
fn state(root: &Path) -> WorkspaceState { WorkspaceState::new(root.to_path_buf()) }
fn execute(root: &Path, request: Request) -> Value {
    knowledge::execute(&state(root), &root.to_string_lossy(), request, true).unwrap()
}
fn create(root: &Path, title: &str, content: &str) -> model::Document {
    serde_json::from_value(execute(root, Request::Create { draft: draft(title, content) })["document"].clone()).unwrap()
}

#[test]
fn knowledge_empty_reads_do_not_create_metadata() {
    let directory = tempfile::tempdir().unwrap();
    let result = execute(directory.path(), Request::List { offset: None, limit: None });
    assert_eq!(result["total"], 0);
    assert_eq!(execute(directory.path(), Request::Search { query: "架构".into(), limit: None })["total"], 0);
    assert!(!directory.path().join(".codeghost").exists());
}

#[test]
fn knowledge_roundtrip_markdown_and_all_categories() {
    let directory = tempfile::tempdir().unwrap();
    for category in [Category::Decision, Category::Pitfall, Category::Concept, Category::Convention] {
        let draft = Draft { category, ..draft(category.name(), "正文\n\n- 可编辑\n") };
        let response = execute(directory.path(), Request::Create { draft });
        let document: model::Document = serde_json::from_value(response["document"].clone()).unwrap();
        assert_eq!(document.draft.category, category);
        assert_eq!(document.draft.content, "正文\n\n- 可编辑\n");
        assert_eq!(document.revision.sha256, model::hash(&fs::read(directory.path().join(&document.path)).unwrap()));
        assert!(!document.revision.workspace_identity.contains(&*directory.path().to_string_lossy()));
    }
}

#[test]
fn knowledge_prepare_is_readonly_and_create_does_not_clobber() {
    let directory = tempfile::tempdir().unwrap();
    let prepared = knowledge::execute(&state(directory.path()), &directory.path().to_string_lossy(), Request::Prepare { draft: draft("架构", "说明") }, false).unwrap();
    assert!(!directory.path().join(".codeghost").exists());
    let saved = create(directory.path(), "架构", "第一份");
    assert_eq!(prepared["path"], saved.path);
    assert!(knowledge::execute(&state(directory.path()), &directory.path().to_string_lossy(), Request::Create { draft: draft("架构", "第二份") }, true).unwrap_err().contains("不会覆盖"));
    assert_eq!(Directory::open(directory.path(), false).unwrap().unwrap().read(&saved.path).unwrap().draft.content, "第一份");
}

#[test]
fn knowledge_readonly_channel_rejects_writes_before_directory_creation() {
    let directory = tempfile::tempdir().unwrap();
    let error = knowledge::execute(&state(directory.path()), &directory.path().to_string_lossy(), Request::Create { draft: draft("禁止", "正文") }, false).unwrap_err();
    assert!(error.contains("禁止写入"));
    assert!(!directory.path().join(".codeghost").exists());
    assert!(serde_json::from_value::<ReadRequest>(json!({"operation":"create","draft":{"title":"禁止","category":"decision","content":"正文"}})).is_err());
}

#[test]
fn knowledge_requires_explicit_authorized_workspace() {
    let directory = tempfile::tempdir().unwrap();
    let other = tempfile::tempdir().unwrap();
    for input in ["".into(), ".".into(), other.path().to_string_lossy().to_string()] {
        assert!(knowledge::execute(&state(directory.path()), &input, Request::List { offset: None, limit: None }, true).is_err());
    }
    assert!(!other.path().join(".codeghost").exists());
}

#[test]
fn knowledge_path_validation_rejects_traversal_aliases_and_streams() {
    for name in ["../outside.md", "folder/note.md", "folder\\note.md", "NUL.md", "com1.md", "name:stream.md", ".hidden.md", "note .md", "note..md", "note.MD", "note.md/other", "note\0.md"] {
        assert!(model::validate_path(&format!("{}{name}", model::PREFIX)).is_err(), "{name:?}");
    }
    assert!(model::validate_path(".git/config.md").is_err());
    assert!(model::validate_path(".codeghost/knowledge/架构.md").is_ok());
}

#[test]
fn knowledge_limits_validate_before_writing() {
    for draft in [draft("", "正文"), draft(" title", "正文"), draft("a\nb", "正文"), draft("有效", ""), draft("有效", "bad\0body"), draft(&"a".repeat(101), "正文"), draft("有效", &"x".repeat(model::MAX_BYTES))] {
        assert!(model::encode(&draft).is_err());
    }
    let directory = tempfile::tempdir().unwrap();
    for count in [0, 11, usize::MAX] {
        assert!(knowledge::read(directory.path(), ReadRequest::Search { query: "词".into(), limit: Some(count) }).is_err());
    }
    for query in ["", "!!!", &"a".repeat(513)] {
        assert!(knowledge::read(directory.path(), ReadRequest::Search { query: query.into(), limit: None }).is_err());
    }
}

#[test]
fn knowledge_external_markdown_remains_editable() {
    let directory = tempfile::tempdir().unwrap();
    let files = Directory::open(directory.path(), true).unwrap().unwrap();
    fs::write(files.path.join("external.md"), "# 外部知识\n\n编辑器写入的正文").unwrap();
    let document = files.read(".codeghost/knowledge/external.md").unwrap();
    assert!(document.metadata_inferred);
    assert_eq!(document.draft.title, "外部知识");
    assert_eq!(document.draft.content, "# 外部知识\n\n编辑器写入的正文");
}

#[test]
fn knowledge_bm25_search_is_scoped_and_reports_omission() {
    let directory = tempfile::tempdir().unwrap();
    for index in 0..8 { create(directory.path(), &format!("架构{index}"), &format!("长期架构保持模块边界 {}", "a".repeat(1300))); }
    fs::write(directory.path().join("secret.md"), "独占秘密").unwrap();
    let result = execute(directory.path(), Request::Search { query: "长期架构".into(), limit: Some(3) });
    assert_eq!(result["returned"], 3);
    assert_eq!(result["total"], 8);
    assert_eq!(result["omitted"], 5);
    assert!(result["items"][0]["omittedChars"].as_u64().unwrap() > 0);
    assert_eq!(execute(directory.path(), Request::Search { query: "独占秘密".into(), limit: None })["total"], 0);
    assert!(!directory.path().join(".codeghost/index").exists());
}

#[test]
fn knowledge_search_observes_git_ignore_and_external_changes() {
    let directory = tempfile::tempdir().unwrap();
    let document = create(directory.path(), "缓存约定", "oldtoken");
    fs::write(directory.path().join(&document.path), "newtoken").unwrap();
    assert_eq!(execute(directory.path(), Request::Search { query: "oldtoken".into(), limit: None })["total"], 0);
    assert_eq!(execute(directory.path(), Request::Search { query: "newtoken".into(), limit: None })["total"], 1);
    fs::write(directory.path().join(".gitignore"), ".codeghost/knowledge/\n").unwrap();
    let result = execute(directory.path(), Request::Search { query: "newtoken".into(), limit: None });
    assert_eq!(result["total"], 0);
    assert_eq!(result["ignored"], 1);
    assert_eq!(execute(directory.path(), Request::List { offset: None, limit: None })["total"], 1);
}

#[test]
fn knowledge_list_paginates_and_discloses_unreadable_documents() {
    let directory = tempfile::tempdir().unwrap();
    for index in 0..4 { create(directory.path(), &format!("分页{index}"), "正文"); }
    let folder = directory.path().join(".codeghost/knowledge");
    fs::write(folder.join("binary.md"), [0xff, 0xfe]).unwrap();
    fs::write(folder.join("large.md"), vec![b'a'; model::MAX_BYTES + 1]).unwrap();
    let result = execute(directory.path(), Request::List { offset: Some(1), limit: Some(2) });
    assert_eq!(result["total"], 4);
    assert_eq!(result["returned"], 2);
    assert_eq!(result["omitted"], 2);
    assert_eq!(result["nextOffset"], 3);
    assert_eq!(result["skipped"].as_array().unwrap().len(), 2);
}

#[test]
fn knowledge_stale_content_hash_refuses_same_size_same_mtime_overwrite() {
    let directory = tempfile::tempdir().unwrap();
    let document = create(directory.path(), "并发", "aaaa");
    let path = directory.path().join(&document.path);
    let modified = fs::metadata(&path).unwrap().modified().unwrap();
    fs::write(&path, model::encode(&draft("并发", "bbbb")).unwrap()).unwrap();
    fs::OpenOptions::new().write(true).open(&path).unwrap().set_times(fs::FileTimes::new().set_modified(modified)).unwrap();
    let result = execute(directory.path(), Request::Update { path: document.path, draft: draft("并发", "cccc"), expected: document.revision });
    assert_eq!(result["status"], "conflict");
    assert_eq!(result["latest"]["content"], "bbbb");
    assert!(fs::read_to_string(path).unwrap().ends_with("bbbb"));
}

#[test]
fn knowledge_explicit_rebase_saves_and_stale_second_window_conflicts() {
    let directory = tempfile::tempdir().unwrap();
    let document = create(directory.path(), "编辑", "原文");
    let updated = execute(directory.path(), Request::Update { path: document.path.clone(), draft: draft("编辑", "窗口甲"), expected: document.revision.clone() });
    assert_eq!(updated["status"], "saved");
    let conflict = execute(directory.path(), Request::Update { path: document.path.clone(), draft: draft("编辑", "窗口乙"), expected: document.revision });
    assert_eq!(conflict["status"], "conflict");
    let latest: model::Document = serde_json::from_value(conflict["latest"].clone()).unwrap();
    let merged = execute(directory.path(), Request::Update { path: latest.path, draft: draft("编辑", "窗口甲\n窗口乙"), expected: latest.revision });
    assert_eq!(merged["status"], "saved");
    assert_eq!(merged["document"]["content"], "窗口甲\n窗口乙");
}

#[test]
fn knowledge_deleted_file_and_other_workspace_revisions_never_overwrite() {
    let directory = tempfile::tempdir().unwrap();
    let other = tempfile::tempdir().unwrap();
    let document = create(directory.path(), "隔离", "甲");
    let second = create(other.path(), "隔离", "乙");
    assert_eq!(execute(other.path(), Request::Update { path: second.path, draft: draft("隔离", "越权"), expected: document.revision.clone() })["status"], "conflict");
    fs::remove_file(directory.path().join(&document.path)).unwrap();
    let result = execute(directory.path(), Request::Update { path: document.path.clone(), draft: draft("隔离", "草稿"), expected: document.revision });
    assert_eq!(result["status"], "conflict");
    assert!(result["latest"].is_null());
    assert!(!directory.path().join(document.path).exists());
}

#[test]
fn knowledge_rejects_hardlinked_document() {
    let directory = tempfile::tempdir().unwrap();
    let document = create(directory.path(), "链接", "不能改");
    fs::hard_link(directory.path().join(&document.path), directory.path().join("outside.md")).unwrap();
    let files = Directory::open(directory.path(), false).unwrap().unwrap();
    assert!(files.read(&document.path).unwrap_err().contains("硬链接"));
    assert!(files.update(&document.path, &document.revision, "改动").unwrap_err().contains("硬链接"));
    assert!(fs::read_to_string(directory.path().join("outside.md")).unwrap().ends_with("不能改"));
}

#[test]
fn knowledge_rejects_metadata_file_and_invalid_requests() {
    let directory = tempfile::tempdir().unwrap();
    fs::write(directory.path().join(".codeghost"), "not a directory").unwrap();
    assert!(Directory::open(directory.path(), true).is_err());
    for value in [json!({"operation":"create","draft":{"title":"a","category":"unknown","content":"b"}}), json!({"operation":"list","workspace":"outside"}), json!({"operation":"update","path":"x","draft":{},"expected":{}})] {
        assert!(serde_json::from_value::<Request>(value).is_err());
    }
}

#[test]
fn knowledge_generic_file_writes_cannot_bypass_confirmation() {
    let directory = tempfile::tempdir().unwrap();
    let document = create(directory.path(), "保护", "原始正文");
    let workspace = state(directory.path());
    let write = crate::fs_tools::write_file_in_workspace(&workspace, document.path.clone(), "绕过".into(), None);
    let replace = crate::fs_tools::replace_text_in_workspace(&workspace, document.path.clone(), "原始".into(), "绕过".into(), None, None);
    let remove = crate::fs_tools::delete_file_in_workspace(&workspace, document.path.clone(), None);
    assert!(!write.success && !replace.success && !remove.success);
    assert!(workspace.resolve_for_write_for(None, ".CodeGhost/Knowledge/new.md").is_err());
    assert!(workspace.resolve_for_write_for(None, ".codeghost/knowledge/new.md").is_err());
    assert!(workspace.resolve_for_write_for(None, "src/new.md").is_ok());
    assert_eq!(Directory::open(directory.path(), false).unwrap().unwrap().read(&document.path).unwrap().draft.content, "原始正文");
}

#[test]
fn knowledge_same_content_with_new_mtime_still_requires_review() {
    let directory = tempfile::tempdir().unwrap();
    let document = create(directory.path(), "时间戳", "同样内容");
    let path = directory.path().join(&document.path);
    let modified = fs::metadata(&path).unwrap().modified().unwrap() + std::time::Duration::from_secs(1);
    fs::OpenOptions::new().write(true).open(path).unwrap().set_times(fs::FileTimes::new().set_modified(modified)).unwrap();
    assert_eq!(execute(directory.path(), Request::Update { path: document.path, draft: draft("时间戳", "草稿"), expected: document.revision })["status"], "conflict");
}

#[test]
fn knowledge_directory_replacement_and_deleted_directory_are_conflicts() {
    let directory = tempfile::tempdir().unwrap();
    let document = create(directory.path(), "目录", "原文");
    let folder = directory.path().join(".codeghost").join("knowledge");
    let backup = directory.path().join(".codeghost").join("knowledge-backup");
    fs::rename(&folder, &backup).unwrap();
    fs::create_dir(&folder).unwrap();
    fs::copy(backup.join(model::validate_path(&document.path).unwrap()), folder.join(model::validate_path(&document.path).unwrap())).unwrap();
    assert_eq!(execute(directory.path(), Request::Update { path: document.path.clone(), draft: draft("目录", "不能覆盖"), expected: document.revision.clone() })["status"], "conflict");
    fs::remove_file(folder.join(model::validate_path(&document.path).unwrap())).unwrap();
    fs::remove_dir(folder).unwrap();
    let result = execute(directory.path(), Request::Update { path: document.path, draft: draft("目录", "草稿"), expected: document.revision });
    assert_eq!(result["status"], "conflict");
    assert!(result["latest"].is_null());
}

#[test]
#[ignore = "由知识跨进程回归显式启动"]
fn knowledge_child_writer() {
    let root = std::env::var_os("CODEGHOST_KNOWLEDGE_TEST_ROOT").expect("需要隔离夹具");
    let root = Path::new(&root);
    let document: model::Document = serde_json::from_slice(&fs::read(root.join("revision.json")).unwrap()).unwrap();
    let text = std::env::var("CODEGHOST_KNOWLEDGE_TEST_TEXT").unwrap();
    let result = knowledge::execute(&state(root), &root.to_string_lossy(), Request::Update { path: document.path, draft: draft("跨进程", &text), expected: document.revision }, true);
    match result {
        Ok(value) => println!("knowledge-write-status:{}", value["status"].as_str().unwrap()),
        Err(error) => println!("knowledge-write-status:rejected:{error}"),
    }
}

#[test]
fn knowledge_independent_processes_never_overwrite_stale_revision() {
    let directory = tempfile::tempdir().unwrap();
    let document = create(directory.path(), "跨进程", "原文");
    fs::write(directory.path().join("revision.json"), serde_json::to_vec(&document).unwrap()).unwrap();
    let mut children = Vec::new();
    for text in ["甲窗口", "乙窗口"] {
        let mut command = crate::process_command::background_command(std::env::current_exe().unwrap());
        command.args(["knowledge_tests::knowledge_child_writer", "--exact", "--ignored", "--nocapture"])
            .env("CODEGHOST_KNOWLEDGE_TEST_ROOT", directory.path()).env("CODEGHOST_KNOWLEDGE_TEST_TEXT", text)
            .stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::piped());
        children.push(command.spawn().unwrap());
    }
    let mut saved = 0;
    for child in children {
        let output = child.wait_with_output().unwrap();
        assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
        let output = String::from_utf8_lossy(&output.stdout);
        if output.contains("knowledge-write-status:saved") { saved += 1; }
        else { assert!(output.contains("knowledge-write-status:conflict") || output.contains("knowledge-write-status:rejected"), "{output}"); }
    }
    assert_eq!(saved, 1);
    let latest = Directory::open(directory.path(), false).unwrap().unwrap().read(&document.path).unwrap();
    assert!(["甲窗口", "乙窗口"].contains(&latest.draft.content.as_str()));
}

#[cfg(windows)]
#[test]
fn knowledge_windows_rejects_junction_and_case_alias() {
    let directory = tempfile::tempdir().unwrap();
    let outside = tempfile::tempdir().unwrap();
    fs::create_dir(directory.path().join(".codeghost")).unwrap();
    let mut command = crate::process_command::background_command("cmd");
    let output = command.args(["/c", "mklink", "/J"]).arg(directory.path().join(".codeghost").join("knowledge")).arg(outside.path()).output().unwrap();
    assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
    assert!(Directory::open(directory.path(), true).is_err());
    let other = tempfile::tempdir().unwrap();
    fs::create_dir(other.path().join(".CodeGhost")).unwrap();
    assert!(Directory::open(other.path(), true).is_err());
    assert!(fs::read_dir(outside.path()).unwrap().next().is_none());
}
