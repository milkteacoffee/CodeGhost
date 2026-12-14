use super::*;
use std::fs;

#[test]
fn legacy_batch_replacements_and_rename_apply_then_restore_exact_bytes() {
    for encoding in ["UTF-16LE","gb18030"] {
        let (_directory,root)=workspace();let original="// 中文\r\nexport const config = 1;\r\nconsole.log(config);\r\n";
        let bytes=crate::encoded_text::write_bytes(None,original,Some(encoding),None,4096).unwrap();fs::write(root.join("a.ts"),&bytes).unwrap();
        let plan=replacements(&root,"编码保真".into(),vec![Replacement{path:"a.ts".into(),old_text:"const config".into(),new_text:"const other".into(),encoding:Some(encoding.into())},
            Replacement{path:"a.ts".into(),old_text:"const other".into(),new_text:"const config".into(),encoding:None}]).unwrap();
        assert_eq!(plan.changes.len(),1);assert_eq!(plan.changes[0].after_bytes().unwrap().unwrap(),bytes);
        let mut policy=crate::source_files::context_policy::ContextPolicy::default();policy.source_encoding=Some(encoding.into());
        crate::source_files::context_policy::save(&root,policy,&crate::source_files::context_policy::revision(&root).unwrap()).unwrap();
        let preview=preview(&root,&IndexState::default(),request()).unwrap();assert_eq!(preview.locations.len(),2);
        let report=apply(&root,&preview.id,&request(),true,false,&mut |_|Ok(())).unwrap();assert_eq!(report.status,"committed");
        let after=fs::read(root.join("a.ts")).unwrap();assert_eq!(crate::encoded_text::decode(&after,Some(encoding)).unwrap().text,original.replace("config","settings"));
        batch_transaction::rollback(&root,&report.id,&mut |_|Ok(())).unwrap();assert_eq!(fs::read(root.join("a.ts")).unwrap(),bytes);
    }
}

fn request() -> RenameRequest {
    RenameRequest { old_name: "config".into(), new_name: "settings".into(), include_comments: false,
        semantic_locations: None, fallback_reason: Some("未配置LSP".into()) }
}

fn workspace() -> (tempfile::TempDir, std::path::PathBuf) {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    (directory, root)
}

#[test]
fn fifteen_file_preview_apply_and_exact_rollback() {
    let (_directory, root) = workspace();
    let original = "export const config = 1;\r\nconsole.log(config, configPath);\r\n// config\r\nconst text = 'config';\r\n";
    for position in 0..15 { fs::write(root.join(format!("module{position}.ts")), original).unwrap(); }
    let preview = preview(&root, &IndexState::default(), request()).unwrap();
    assert_eq!(preview.files.len(), 15);
    assert_eq!(preview.locations.len(), 30);
    assert_eq!(preview.confidence, "syntactic");
    assert_eq!(targets(&root, &preview.id).unwrap().len(), 15);
    for path in &preview.files { assert_eq!(fs::read_to_string(root.join(path)).unwrap(), original); }
    assert!(apply(&root, &preview.id, &request(), false, false, &mut |_| Ok(())).is_err());
    let report = apply(&root, &preview.id, &request(), true, false, &mut |_| Ok(())).unwrap();
    assert_eq!(report.changed.len(), 15);
    for path in &preview.files {
        let source = fs::read_to_string(root.join(path)).unwrap();
        assert!(source.contains("const settings =") && source.contains("settings, configPath"));
        assert!(source.contains("// config") && source.contains("'config'"));
    }
    assert_eq!(batch_transaction::rollback(&root, &report.id, &mut |_| Ok(())).unwrap().reverted.len(), 15);
    for path in &preview.files { assert_eq!(fs::read(root.join(path)).unwrap(), original.as_bytes()); }
}

#[test]
fn semantic_utf16_locations_are_exact_and_deduplicated() {
    let (_directory, root) = workspace();
    let source = "const emoji = '😀'; const config = 1; // config\n";
    fs::write(root.join("a.ts"), source).unwrap();
    let offset = source.find("config").unwrap();
    let location = RenameLocation { relative_path: "a.ts".into(), line: 1, column: source[..offset].encode_utf16().count() + 1 };
    let mut request = request();
    request.semantic_locations = Some(vec![location.clone(), location]);
    let preview = preview(&root, &IndexState::default(), request.clone()).unwrap();
    assert_eq!(preview.confidence, "semantic");
    assert_eq!(preview.locations.len(), 1);
    assert_eq!(apply(&root, &preview.id, &request, false, false, &mut |_| Ok(())).unwrap().status, "committed");
    assert!(fs::read_to_string(root.join("a.ts")).unwrap().contains("settings = 1; // config"));
}

#[test]
fn empty_incomplete_and_invalid_locations_never_fallback() {
    let (_directory, root) = workspace();
    fs::write(root.join("a.ts"), "const config = 1;").unwrap();
    let mut request = request();
    for locations in [Vec::new(), vec![RenameLocation { relative_path: "a.ts".into(), line: 1, column: 7 }; 501],
        vec![RenameLocation { relative_path: "a.ts".into(), line: 2, column: 7 }],
        vec![RenameLocation { relative_path: "a.ts".into(), line: 1, column: 8 }]] {
        request.semantic_locations = Some(locations);
        assert!(preview(&root, &IndexState::default(), request.clone()).is_err());
    }
    assert_eq!(fs::read_to_string(root.join("a.ts")).unwrap(), "const config = 1;");
}

#[test]
fn old_preview_and_parameter_changes_cannot_overwrite_user_edits() {
    let (_directory, root) = workspace();
    fs::write(root.join("a.ts"), "const config = 1;").unwrap();
    let preview = preview(&root, &IndexState::default(), request()).unwrap();
    let mut different = request(); different.new_name = "other".into();
    assert!(apply(&root, &preview.id, &different, true, false, &mut |_| Ok(())).is_err());
    fs::write(root.join("a.ts"), "const config = 2;").unwrap();
    assert!(apply(&root, &preview.id, &request(), true, false, &mut |_| Ok(())).is_err());
    assert_eq!(fs::read_to_string(root.join("a.ts")).unwrap(), "const config = 2;");
}

#[test]
fn include_comments_is_explicit_and_same_name_is_rejected() {
    let (_directory, root) = workspace();
    fs::write(root.join("a.ts"), "const config = 'config'; // config\nconst configPath = 1;").unwrap();
    let mut request = request(); request.include_comments = true;
    let preview = preview(&root, &IndexState::default(), request.clone()).unwrap();
    assert_eq!(preview.locations.len(), 3);
    apply(&root, &preview.id, &request, true, false, &mut |_| Ok(())).unwrap();
    assert_eq!(fs::read_to_string(root.join("a.ts")).unwrap(), "const settings = 'settings'; // settings\nconst configPath = 1;");
    request.new_name = request.old_name.clone();
    assert!(validate_names(&request).is_err());
}

#[test]
fn replacement_preflight_is_exact_and_preserves_unrelated_files() {
    let (_directory, root) = workspace();
    fs::write(root.join("a.ts"), "one").unwrap(); fs::write(root.join("b.ts"), "two").unwrap();
    let edits = vec![Replacement { encoding:None, path: "a.ts".into(), old_text: "one".into(), new_text: "new".into() },
        Replacement { encoding:None, path: "b.ts".into(), old_text: "absent".into(), new_text: "other".into() }];
    assert!(replacements(&root, "替换".into(), edits).is_err());
    assert_eq!(fs::read_to_string(root.join("a.ts")).unwrap(), "one");
    let plan = replacements(&root, "连续替换".into(), vec![
        Replacement { encoding:None, path: "a.ts".into(), old_text: "one".into(), new_text: "new".into() },
        Replacement { encoding:None, path: "a.ts".into(), old_text: "new".into(), new_text: "done".into() }]).unwrap();
    assert_eq!(batch_transaction::execute(&root, plan, &mut |_| Ok(())).unwrap().changed, vec!["a.ts"]);
    assert_eq!(fs::read_to_string(root.join("b.ts")).unwrap(), "two");
}

#[test]
fn textual_preview_requires_explicit_scope_and_confirmation() {
    let (_directory, root) = workspace();
    let original = "local config = 1\nprint(config)\n-- config\nlocal text = 'config'\n";
    fs::write(root.join("main.LUA"), original).unwrap();
    fs::write(root.join("unrelated.lua"), "local unrelated = 1\n").unwrap();
    let syntactic = "const config = 1;\n";
    fs::write(root.join("a.ts"), syntactic).unwrap();
    let mut textual_request = request();
    assert!(preview(&root, &IndexState::default(), textual_request.clone()).err().unwrap()
        .contains("仅文本匹配"));
    textual_request.include_comments = true;
    for name in ["$settings", "set$tings"] {
        textual_request.new_name = name.into();
        assert!(preview(&root, &IndexState::default(), textual_request.clone()).err().unwrap()
            .contains("Lua标识符不支持"), "Lua textual rename must reject {name}");
        assert_eq!(fs::read_to_string(root.join("main.LUA")).unwrap(), original);
        assert_eq!(fs::read_to_string(root.join("a.ts")).unwrap(), syntactic);
    }
    for keyword in ["elseif", "end", "local", "repeat", "then", "until"] {
        textual_request.new_name = keyword.into();
        assert!(preview(&root, &IndexState::default(), textual_request.clone()).err().unwrap()
            .contains("Lua语言关键字"), "Lua textual rename must reject {keyword}");
        assert_eq!(fs::read_to_string(root.join("main.LUA")).unwrap(), original);
        assert_eq!(fs::read_to_string(root.join("a.ts")).unwrap(), syntactic);
    }
    textual_request.new_name = "settings".into();
    let preview = preview(&root, &IndexState::default(), textual_request.clone()).unwrap();
    assert_eq!(preview.confidence, "textual");
    assert_eq!(preview.files, vec!["a.ts", "main.LUA"]);
    assert_eq!(preview.locations.len(), 5);
    assert!(preview.note.contains("可能命中普通文本内容、注释和字符串"));
    assert!(preview.note.contains("逐项核对dry_run文件/位置清单"));
    assert!(preview.note.contains("allow_textual显式确认"));
    assert_eq!(fs::read_to_string(root.join("main.LUA")).unwrap(), original);
    assert_eq!(fs::read_to_string(root.join("a.ts")).unwrap(), syntactic);
    assert!(apply(&root, &preview.id, &textual_request, true, false, &mut |_| Ok(())).unwrap_err()
        .contains("allow_textual"));
    assert!(apply(&root, &preview.id, &textual_request, false, false, &mut |_| Ok(())).unwrap_err()
        .contains("allow_textual"));
    assert_eq!(fs::read_to_string(root.join("main.LUA")).unwrap(), original);
    assert_eq!(fs::read_to_string(root.join("a.ts")).unwrap(), syntactic);
    let report = apply(&root, &preview.id, &textual_request, false, true, &mut |_| Ok(())).unwrap();
    assert_eq!(report.status, "committed");
    assert_eq!(fs::read_to_string(root.join("main.LUA")).unwrap(),
        "local settings = 1\nprint(settings)\n-- settings\nlocal text = 'settings'\n");
    assert_eq!(fs::read_to_string(root.join("a.ts")).unwrap(), "const settings = 1;\n");
}

#[test]
fn textual_or_truncated_references_are_not_executable() {
    let (_directory, root) = workspace();
    fs::write(root.join("a.txt"), "config").unwrap();
    assert!(preview(&root, &IndexState::default(), request()).is_err());
    fs::remove_file(root.join("a.txt")).unwrap();
    fs::write(root.join("a.ts"), "config();\n".repeat(501)).unwrap();
    assert!(preview(&root, &IndexState::default(), request()).is_err());
}

#[test]
fn lua_keywords_are_scoped_to_textual_lua_matches() {
    let (_directory, root) = workspace();
    fs::write(root.join("a.ts"), "const config = 1;\n").unwrap();
    fs::write(root.join("unrelated.lua"), "local unrelated = 1\n").unwrap();
    let mut syntactic = request(); syntactic.new_name = "end".into();
    let syntactic_preview = preview(&root, &IndexState::default(), syntactic).unwrap();
    assert_eq!(syntactic_preview.confidence, "syntactic");
    assert_eq!(syntactic_preview.files, vec!["a.ts"]);

    let mut semantic = request(); semantic.new_name = "end".into();
    semantic.semantic_locations = Some(vec![RenameLocation { relative_path: "a.ts".into(), line: 1, column: 7 }]);
    let semantic_preview = preview(&root, &IndexState::default(), semantic).unwrap();
    assert_eq!(semantic_preview.confidence, "semantic");
    assert_eq!(semantic_preview.files, vec!["a.ts"]);

    for name in ["$settings", "set$tings"] {
        let mut dollar_name = request(); dollar_name.new_name = name.into();
        let dollar_preview = preview(&root, &IndexState::default(), dollar_name).unwrap();
        assert_eq!(dollar_preview.confidence, "syntactic");
        assert_eq!(dollar_preview.files, vec!["a.ts"]);
    }
}

#[test]
fn malformed_code_reserved_name_and_semantic_string_are_rejected() {
    let (_directory, root) = workspace();
    fs::write(root.join("a.ts"), "const config = 'config';").unwrap();
    let mut string_request = request();
    string_request.semantic_locations = Some(vec![RenameLocation { relative_path: "a.ts".into(), line: 1, column: 17 }]);
    assert!(preview(&root, &IndexState::default(), string_request).is_err());
    let mut reserved = request(); reserved.new_name = "null".into();
    assert!(preview(&root, &IndexState::default(), reserved).is_err());
    fs::write(root.join("broken.ts"), "const = config;").unwrap();
    assert!(preview(&root, &IndexState::default(), request()).is_err());
}

#[test]
fn rename_identifier_position_and_file_limits_are_enforced_before_writes() {
    let (_directory, root) = workspace();
    for name in ["".to_string(), "x".repeat(129), "1config".into(), "bad/name".into()] {
        let mut invalid = request(); invalid.new_name = name;
        assert!(validate_names(&invalid).is_err());
    }
    for name in ["_settings", "$settings", "设置"] {
        let mut valid = request(); valid.new_name = name.into();
        validate_names(&valid).unwrap();
    }
    let location = |line, column| RenameLocation { relative_path: "a.ts".into(), line, column };
    for invalid in [location(0, 1), location(1, 0), location(3, 1), location(1, 2), location(1, 80)] {
        assert!(byte_offset("😀 config\n", &invalid).is_err());
    }
    assert_eq!(byte_offset("first\nconfig", &location(2, 1)).unwrap(), 6);
    assert!(!whole_identifier("configPath", 0, "config"));
    assert!(!whole_identifier("myconfig", 2, "config"));
    let mut large = request();
    large.semantic_locations = Some((0..61).map(|position| RenameLocation {
        relative_path: format!("module{position}.ts"), line: 1, column: 7,
    }).collect());
    assert!(preview(&root, &IndexState::default(), large).err().unwrap().contains("60文件"));
    assert!(fs::read_dir(&root).unwrap().next().is_none());
}

#[test]
fn tampered_previews_and_replacement_bounds_never_modify_source() {
    let (_directory, root) = workspace();
    fs::write(root.join("a.ts"), "const config = 1;").unwrap();
    let observed = preview(&root, &IndexState::default(), request()).unwrap();
    let original: SavedPreview = refactor_store::load(&root, "previews", &observed.id).unwrap();
    for field in ["root", "id", "old-name", "comments"] {
        let mut corrupt = original.clone();
        match field {
            "root" => corrupt.root_identity = "other".into(),
            "id" => corrupt.plan.id = "other".into(),
            "old-name" => corrupt.request.old_name = "other".into(),
            "comments" => corrupt.request.include_comments = true,
            _ => unreachable!(),
        }
        refactor_store::save(&root, "previews", &observed.id, &corrupt).unwrap();
        assert!(apply(&root, &observed.id, &request(), true, false, &mut |_| Ok(())).is_err());
        if matches!(field, "root" | "id") { assert!(targets(&root, &observed.id).is_err()); }
    }
    assert!(replacements(&root, "empty".into(), vec![]).is_err());
    let edits = (0..61).map(|_| Replacement { encoding:None, path: "a.ts".into(), old_text: "config".into(), new_text: "settings".into() }).collect();
    assert!(replacements(&root, "too-many".into(), edits).is_err());
    for path in ["missing.ts", "binary.ts"] {
        if path == "binary.ts" { fs::write(root.join(path), [255]).unwrap(); }
        let edits = vec![Replacement { encoding:None, path: path.into(), old_text: "config".into(), new_text: "settings".into() }];
        assert!(replacements(&root, "invalid".into(), edits).is_err());
    }
    assert_eq!(fs::read_to_string(root.join("a.ts")).unwrap(), "const config = 1;");
}
