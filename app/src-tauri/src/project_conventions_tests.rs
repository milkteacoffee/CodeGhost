use super::*;
use std::fs;

fn write(root: &Path, path: &str, text: impl AsRef<[u8]>) {
    let target = root.join(path);
    fs::create_dir_all(target.parent().unwrap()).unwrap();
    fs::write(target, text).unwrap();
}

fn read(root: &Path, previous: Option<Vec<Previous>>) -> Conventions {
    let workspace = WorkspaceState::new(root.to_path_buf());
    scan(
        &workspace,
        workspace.root().unwrap().to_str().unwrap(),
        previous,
    )
    .unwrap()
}

#[test]
fn discovers_project_specific_rules_configs_and_wrappers_without_evaluating_them() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    for path in [
        "AGENTS.md",
        "CLAUDE.md",
        "GEMINI.md",
        ".codeghost/rules.md",
        ".github/copilot-instructions.md",
        "README.md",
        "app/AGENTS.md",
    ] {
        write(root, path, "unrelated");
    }
    for path in [
        "CONTRIBUTING.md",
        "docs/编码规范.md",
        "doc/code-style.md",
        ".cursor/rules/java.mdc",
        ".editorconfig",
        "eslint.config.mjs",
        "src/utils/date.ts",
        "client.py",
        "packages/core/shared/math.go",
        "server/src/main/java/org/company/core/DateUtils.java",
        "src/api/http.ts",
        "src/common/io.rs",
    ] {
        write(root, path, "do not run");
    }
    let result = read(root, None);
    let files: Vec<_> = result
        .files
        .iter()
        .map(|f| (f.kind, f.path.as_str()))
        .collect();
    assert!(!result.partial);
    assert_eq!(files.len(), 12, "{files:?}");
    assert!(files[..4].iter().all(|(kind, _)| *kind == Kind::Guide));
    assert!(files[4..6].iter().all(|(kind, _)| *kind == Kind::Config));
    assert!(files[6..].iter().all(|(kind, _)| *kind == Kind::Helper));
    assert!(result
        .files
        .iter()
        .all(|f| f.content.as_deref() == Some("do not run")));
    write(root, "README.md", "## 编码规范\n以小写开头");
    assert!(read(root, None).files.iter().any(|f| f.path == "README.md"));
}

#[test]
fn stamps_omit_unchanged_content_and_do_not_hide_edits_additions_or_deletions() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    assert!(read(root, None).files.is_empty());
    for path in ["utils/a.py", "utils/b.py", "utils/c.py"] {
        write(root, path, "text");
    }
    let first = read(root, None);
    let previous = first
        .files
        .into_iter()
        .map(|f| Previous {
            path: f.path,
            stamp: f.stamp,
        })
        .collect();
    write(root, "utils/a.py", "next");
    fs::remove_file(root.join("utils/b.py")).unwrap();
    write(root, "utils/d.py", "text");
    let result = read(root, Some(previous));
    let json = serde_json::to_value(&result).unwrap();
    assert_eq!(result.files.len(), 3);
    assert_eq!(json["files"][0]["content"], "next");
    assert_eq!(json["files"][1]["path"], "utils/c.py");
    assert!(json["files"][1].get("content").is_none());
    assert_eq!(json["files"][2]["content"], "text");
    assert_eq!(json["files"][2]["kind"], "helper");
}

#[test]
fn observes_project_exclusions_and_refuses_unauthorized_roots_links_and_binary_files() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("project");
    let external = dir.path().join("external");
    write(&external, "utils/outside.py", "outside");
    write(&root, ".gitignore", "utils/ignored.py\n");
    write(
        &root,
        ".codeghost/context.json",
        r#"{"ignoreRules":"src/excluded/"}"#,
    );
    for path in [
        "src/excluded/utils/avoid.py",
        "src/utils/secrets.ts",
        "utils/ignored.py",
        "api/credentials.js",
        "dist/utils.ts",
        "node_modules/pkg/lib/tool.ts",
        "utils/format.spec.ts",
        "vendor/utils.py",
        "src/utils/.env",
        ".ssh/api/client.ts",
        ".dgb-local/lib/a.go",
        "tests/utils/data.py",
    ] {
        write(&root, path, "should never appear");
    }
    write(&root, "utils/binary.ts", [0, 1, 2, 3]);
    fs::hard_link(
        external.join("utils/outside.py"),
        root.join("utils/hard.py"),
    )
    .unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(&external, root.join("linked")).unwrap();
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        assert!(std::process::Command::new("powershell.exe")
            .args(["-NoProfile","-NonInteractive","-Command","$ErrorActionPreference='Stop'; New-Item -ItemType Junction -Path $env:CG_FIXTURE_LINK -Target $env:CG_FIXTURE_TARGET | Out-Null"])
            .env("CG_FIXTURE_LINK",root.join("linked")).env("CG_FIXTURE_TARGET",&external)
            .creation_flags(0x08000000).status().unwrap().success());
    }
    let result = read(&root, None);
    assert!(result.partial);
    assert!(
        result.files.is_empty(),
        "{:?}",
        result.files.iter().map(|f| &f.path).collect::<Vec<_>>()
    );
    let workspace = WorkspaceState::new(root.clone());
    assert!(scan(
        &workspace,
        external.canonicalize().unwrap().to_str().unwrap(),
        None
    )
    .is_err());
    assert!(scan(&workspace, "", None).is_err());
    write(&root, ".codeghost/context.json", "not json");
    assert!(scan(
        &workspace,
        root.canonicalize().unwrap().to_str().unwrap(),
        None
    )
    .is_err());
}

#[test]
fn budgets_limit_files_and_text_even_when_previous_entries_are_supplied() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    write(root, "编码规范.md", "先复用工具类。\n".repeat(2_000));
    for i in 0..MAX_FILES + 1 {
        write(root, &format!("src/utils/{i}.py"), "def test(): pass");
    }
    let result = read(root, None);
    assert!(result.partial);
    assert_eq!(result.files.len(), MAX_FILES);
    let text = result.files[0].content.as_ref().unwrap();
    assert!(text.ends_with('\n') && text.len() <= FILE_BYTES);
    for i in 0..MAX_FILES + 1 {
        write(
            root,
            &format!("src/utils/{i}.py"),
            "def test(): pass\n".repeat(1000),
        );
    }
    let result = read(root, None);
    assert!(result.partial);
    assert!(result.files.len() < MAX_FILES);
    assert!(
        result
            .files
            .iter()
            .map(|f| f.content.as_ref().unwrap().len())
            .sum::<usize>()
            <= TOTAL_BYTES
    );
    let count = result.files.len();
    let previous = result
        .files
        .into_iter()
        .map(|f| Previous {
            path: f.path,
            stamp: f.stamp,
        })
        .collect();
    let result = read(root, Some(previous));
    assert!(result.partial);
    assert_eq!(result.files.len(), count);
    assert!(result.files.iter().all(|f| f.content.is_none()));
}

#[test]
fn root_guides_survive_directory_limits_and_utf16_truncation() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    for i in 0..=MAX_DIRECTORIES {
        fs::create_dir(root.join(format!("a{i}"))).unwrap();
    }
    let line = "先复用工具类。\n";
    let content: Vec<_> = format!("\u{feff}{}", line.repeat(2000))
        .encode_utf16()
        .flat_map(u16::to_le_bytes)
        .collect();
    write(root, "ZZZ编码规范.md", content);
    let result = read(root, None);
    assert!(result.partial);
    let guide = result.files[0].content.as_ref().unwrap();
    assert!(guide.len() <= FILE_BYTES);
    assert!(guide.ends_with(line));
}
