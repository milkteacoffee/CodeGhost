use super::*;

fn run(root: &Path, action: &str, path: &str, target: &str) -> Result<Value, String> {
    let prepared = execute(root, &json!({"action":"prepare","path":path}));
    execute(root, &json!({"action":action,"path":path,"target":target,
        "fingerprint":prepared.ok().map(|item|item["fingerprint"].clone())}))
}

#[test]
fn create_and_conflict_protection() {
    let root = tempfile::tempdir().unwrap();
    assert!(run(root.path(), "createFolder", "", "src").is_ok());
    assert!(run(root.path(), "createFile", "", "src/demo.ts").is_ok());
    fs::write(root.path().join("src/demo.ts"), "keep").unwrap();
    assert!(run(root.path(), "createFile", "", "src/demo.ts").is_err());
    assert_eq!(fs::read_to_string(root.path().join("src/demo.ts")).unwrap(), "keep");
    for target in ["../outside", ".git/config", ".codeghost/x", "a//b", "./x", "bad:stream", "CON", "name.", "missing/x"] {
        assert!(run(root.path(), "createFile", "", target).is_err(), "{target}");
    }
}

#[test]
fn stale_fingerprint_and_invalid_actions_fail_closed() {
    let root = tempfile::tempdir().unwrap(); fs::write(root.path().join("a"), "before").unwrap();
    let prepared = execute(root.path(), &json!({"action":"prepare","path":"a"})).unwrap();
    fs::write(root.path().join("a"), "after").unwrap();
    assert!(execute(root.path(), &json!({"action":"delete","path":"a","fingerprint":prepared["fingerprint"]})).is_err());
    assert!(run(root.path(), "unknown", "a", "b").is_err());
    assert!(execute(root.path(), &json!({})).is_err());
    assert!(run(root.path(), "delete", "", "").is_err());
    assert!(run(root.path(), "delete", "missing", "").is_err());
    fs::File::create(root.path().join("large")).unwrap().set_len(MAX_OPERATION_BYTES+1).unwrap();
    assert!(run(root.path(), "delete", "large", "").is_err());
}

#[cfg(windows)]
#[test]
fn copy_move_rename_and_recoverable_delete() {
    let root = tempfile::tempdir().unwrap(); let root = root.path();
    fs::create_dir(root.join("src")).unwrap(); fs::write(root.join("src/demo.ts"), "const value = 1;\n").unwrap();
    run(root, "copy", "src", "copy").unwrap();
    assert_eq!(fs::read(root.join("src/demo.ts")).unwrap(), fs::read(root.join("copy/demo.ts")).unwrap());
    assert!(run(root, "copy", "src", "copy").is_err());
    assert!(run(root, "copy", "src", "src/nested").is_err());
    assert!(run(root, "rename", "copy/demo.ts", "copy/renamed.ts").is_ok());
    assert!(run(root, "move", "copy/renamed.ts", "moved.ts").is_ok());
    let deleted = run(root, "delete", "moved.ts", "").unwrap();
    assert!(!root.join("moved.ts").exists());
    assert!(Path::new(deleted["recoveryPath"].as_str().unwrap()).is_file());
    let deleted = run(root, "delete", "src", "").unwrap();
    assert!(Path::new(deleted["recoveryPath"].as_str().unwrap()).join("demo.ts").is_file());
    assert!(!root.join("src").exists());
}

#[test]
fn bounded_traversal_refuses_deep_or_protected_children() {
    let root = tempfile::tempdir().unwrap(); fs::create_dir(root.path().join("src")).unwrap();
    fs::create_dir(root.path().join("src/.git")).unwrap();
    assert!(run(root.path(), "prepare", "src", "").is_err());
    fs::remove_dir(root.path().join("src/.git")).unwrap();
    let mut state = Scan { digest: Sha256::new(), entries: MAX_OPERATION_ENTRIES, bytes: 0 };
    assert!(scan(root.path(), "src", &mut state, 0).is_err());
    state.entries = 0; assert!(scan(root.path(), "src", &mut state, MAX_OPERATION_DEPTH+1).is_err());
    assert!(copy_tree(root.path(), (&root.path().join("src"), &root.path().join("copy")), &mut state, MAX_OPERATION_DEPTH+1).is_err());
}

#[cfg(windows)]
#[test]
fn links_hardlinks_and_target_races_are_rejected() {
    use std::os::windows::fs::symlink_dir;
    let root = tempfile::tempdir().unwrap(); let outside = tempfile::tempdir().unwrap();
    fs::write(root.path().join("file"), "original").unwrap();
    fs::hard_link(root.path().join("file"), root.path().join("alias")).unwrap();
    assert!(run(root.path(), "delete", "file", "").is_err());
    fs::remove_file(root.path().join("alias")).unwrap();
    fs::write(root.path().join("existing"), "protected").unwrap();
    assert!(rename_exact(&root.path().join("file"), &root.path().join("existing")).is_err());
    assert_eq!(fs::read_to_string(root.path().join("existing")).unwrap(), "protected");
    if symlink_dir(outside.path(), root.path().join("linked")).is_ok() {
        assert!(run(root.path(), "createFile", "", "linked/escape").is_err());
        assert!(run(root.path(), "delete", "linked", "").is_err());
    }
}

#[cfg(windows)]
#[test]
fn handle_rename_with_pinned_parent() {
    let root = tempfile::tempdir().unwrap();
    fs::write(root.path().join("a"), "a").unwrap();
    rename_exact(&root.path().join("a"), &root.path().join("b")).unwrap();
    let _pin = pin_directory(root.path()).unwrap();
    rename_exact(&root.path().join("b"), &root.path().join("c")).unwrap();
    fs::create_dir(root.path().join("folder")).unwrap();
    fs::write(root.path().join("folder/file"), "file").unwrap();
    rename_exact(&root.path().join("folder"), &root.path().join("folder2")).unwrap();
}

#[cfg(windows)]
#[test]
fn copy_candidate_failure_phases_preserve_original_and_clear_staging() {
    let directory = tempfile::tempdir().unwrap(); let root = directory.path().canonicalize().unwrap();
    fs::write(root.join("source"), "source").unwrap(); fs::write(root.join("existing"), "keep").unwrap();
    let before = fingerprint(&root, "source").unwrap();
    assert!(copy_verified(&root.join("missing"), "source", &root.join("target"), &before).unwrap_err().contains("准备复制"));
    assert!(copy_verified(&root, "missing", &root.join("target"), &before).unwrap_err().contains("复制文件失败"));
    assert!(copy_verified(&root, "source", &root.join("existing"), &before).unwrap_err().contains("未采用"));
    assert!(copy_verified(&root, "source", &root.join("target"), "outdated").unwrap_err().contains("源文件变化"));
    assert!(rename_exact(&root.join("missing"), &root.join("target")).unwrap_err().contains("固定操作对象"));
    assert!(execute(&root.join("missing"), &json!({"action":"createFile","target":"a"})).is_err());
    assert_eq!(fs::read_to_string(root.join("existing")).unwrap(), "keep");
    assert_eq!(fs::read_dir(&root).unwrap().count(), 2);
}
