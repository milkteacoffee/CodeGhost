use super::*;

#[test]
fn browser_html_target_reuses_workspace_and_sensitive_file_guards() {
    let directory = tempfile::tempdir().unwrap();
    let other = tempfile::tempdir().unwrap();
    let state = WorkspaceState::new(directory.path().to_path_buf());
    let workspace = directory.path().to_string_lossy().to_string();
    for name in ["网页 #1.html", "INDEX.HTM"] {
        std::fs::write(directory.path().join(name), b"<script>fixture</script>").unwrap();
        let target = web_file_target(&state, &workspace, name).unwrap();
        let parsed = url::Url::parse(&target).unwrap();
        assert_eq!(parsed.scheme(), "file");
        assert_eq!(parsed.to_file_path().unwrap().canonicalize().unwrap(), directory.path().join(name).canonicalize().unwrap());
        assert!(parsed.fragment().is_none());
    }
    for name in ["program.exe", "run.js", "image.svg", ".env.html"] {
        std::fs::write(directory.path().join(name), b"fixture").unwrap();
        assert!(web_file_target(&state, &workspace, name).is_err());
    }
    for name in ["../outside.html", "https://example.test/index.html", "missing.html", "\\\\server\\index.html"] {
        assert!(web_file_target(&state, &workspace, name).is_err());
    }
    assert!(web_file_target(&state, &other.path().to_string_lossy(), "index.html").is_err());
}
use std::fs;

fn fixture() -> (tempfile::TempDir, WorkspaceState, String) {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    let state = WorkspaceState::new(root.clone());
    (directory, state, root.to_string_lossy().into_owned())
}

#[test]
fn resolves_only_an_existing_regular_file_in_the_explicit_authorized_workspace() {
    let (directory, state, workspace) = fixture();
    let other = tempfile::tempdir().unwrap();
    for name in ["Sorts.java", "报告.pdf", "report.docx", "unknown.format"] {
        let path = directory.path().join(name);
        fs::write(&path, b"fixture").unwrap();
        assert_eq!(
            resolve_artifact(&state, &workspace, name).unwrap(),
            path.canonicalize().unwrap()
        );
        assert_eq!(
            resolve_artifact(&state, &workspace, &path.to_string_lossy()).unwrap(),
            path.canonicalize().unwrap()
        );
    }
    fs::create_dir(directory.path().join("folder.pdf")).unwrap();
    assert_eq!(
        resolve_artifact(&state, &workspace, "folder.pdf").unwrap_err(),
        INVALID_FILE
    );
    assert_eq!(
        resolve_artifact(&state, &workspace, "absent.pdf").unwrap_err(),
        INVALID_FILE
    );
    assert_eq!(
        resolve_artifact(&state, "", "报告.pdf").unwrap_err(),
        INVALID_FILE
    );
    assert_eq!(
        resolve_artifact(&state, ".", "报告.pdf").unwrap_err(),
        INVALID_FILE
    );
    assert_eq!(
        resolve_artifact(&state, &other.path().to_string_lossy(), "report.pdf").unwrap_err(),
        INVALID_FILE
    );
    assert_eq!(
        resolve_artifact(
            &state,
            &workspace,
            &other.path().join("outside.pdf").to_string_lossy()
        )
        .unwrap_err(),
        INVALID_FILE
    );

    // A later tab/global workspace switch must not redirect an old artifact.
    state.set_root(&other.path().to_string_lossy()).unwrap();
    assert_eq!(
        resolve_artifact(&state, &workspace, "报告.pdf").unwrap(),
        directory.path().join("报告.pdf").canonicalize().unwrap()
    );
}

#[test]
fn rejects_remote_protocol_escape_device_and_alternate_stream_names() {
    for value in [
        "",
        " ",
        "../outside.pdf",
        "folder/../../outside.pdf",
        "..\\outside.pdf",
        "https://example.test/report.pdf",
        "file:///C:/repo/report.pdf",
        "mailto:x@example.test",
        "\\\\server\\share\\report.pdf",
        "//server/share/report.pdf",
        "\\\\?\\UNC\\server\\share\\report.pdf",
        "\\\\.\\pipe\\artifact",
        "C:report.pdf",
        "report.pdf:evil.exe",
        "report.pdf::$DATA",
        "report.pdf.",
        "report.pdf ",
        "NUL.pdf",
        "sub/CON",
        "COM1.txt",
        "report\n.pdf",
        "report\0.pdf",
        "bad\".pdf",
    ] {
        assert!(
            validate_local_path(value).is_err(),
            "accepted invalid path {value:?}"
        );
    }
    for value in [
        "C:\\repo\\Sorts.java",
        "\\\\?\\C:\\repo\\报告.pdf",
        "sub/normal name.pdf",
        "./report.pdf",
        "报告 & 财务.pdf",
    ] {
        assert!(
            validate_local_path(value).is_ok(),
            "rejected ordinary filename {value:?}"
        );
    }
}

#[test]
fn guards_sensitive_names_without_reading_any_file_contents() {
    for name in [
        ".env",
        ".ENV.production",
        "nested/.env.local",
        "credentials.json",
        "credential.yaml",
        "secret.toml",
        "secrets.yml",
        "private.pem",
        "store.PFX",
        "private.key",
        ".aws/config",
        ".ssh/id_ed25519",
        ".npmrc",
        ".git-credentials",
        ".docker/config",
        ".git/config",
        "gcloud/config",
        "credentials",
        "auth.json",
        "tokens.json",
    ] {
        assert!(sensitive_path(name), "missed sensitive filename {name}");
    }
    for name in [
        ".env.example",
        ".env.sample",
        ".env.template",
        "docs/report.pdf",
        "src/Sorts.java",
        "config/theme.json",
    ] {
        assert!(!sensitive_path(name), "blocked ordinary filename {name}");
    }
    let (directory, state, workspace) = fixture();
    // Synthetic fixtures only; production guards never read their contents.
    fs::write(directory.path().join(".env"), b"synthetic fixture").unwrap();
    assert_eq!(
        resolve_artifact(&state, &workspace, ".env").unwrap_err(),
        SENSITIVE_FILE
    );
}

#[test]
fn source_and_active_formats_need_a_deliberate_app_choice_and_executables_are_reveal_only() {
    for extension in [
        "java", "js", "py", "pyw", "ts", "bat", "cmd", "ps1", "sh", "html", "htm", "svg", "hta",
        "vbs", "unknown",
    ] {
        let path = PathBuf::from(format!("artifact.{extension}"));
        assert_eq!(
            validate_action(&path, Action::Default).unwrap_err(),
            CHOOSE_APPLICATION
        );
        assert!(validate_action(&path, Action::OpenWith).is_ok());
        assert!(validate_action(&path, Action::Reveal).is_ok());
    }
    for extension in [
        "exe",
        "com",
        "msi",
        "scr",
        "lnk",
        "url",
        "jar",
        "class",
        "application",
        "msix",
    ] {
        let path = PathBuf::from(format!("artifact.{extension}"));
        assert_eq!(
            validate_action(&path, Action::Default).unwrap_err(),
            EXECUTABLE_FILE
        );
        assert_eq!(
            validate_action(&path, Action::OpenWith).unwrap_err(),
            EXECUTABLE_FILE
        );
        assert!(validate_action(&path, Action::Reveal).is_ok());
    }
    for extension in ["PDF", "docx", "xlsx", "pptx", "png", "mp4", "txt"] {
        let path = PathBuf::from(format!("artifact.{extension}"));
        assert!(validate_action(&path, Action::Default).is_ok());
        assert!(validate_action(&path, Action::OpenWith).is_ok());
    }
}

#[cfg(any(unix, windows))]
#[test]
fn canonical_targets_cannot_escape_or_bypass_sensitive_file_or_execution_guards() {
    let (directory, state, workspace) = fixture();
    let other = tempfile::tempdir().unwrap();
    let outside = other.path().join("outside.pdf");
    let secret = directory.path().join(".env");
    let executable = directory.path().join("program.exe");
    for path in [&outside, &secret, &executable] {
        fs::write(path, b"synthetic fixture").unwrap();
    }
    #[cfg(unix)]
    use std::os::unix::fs::symlink as link;
    #[cfg(windows)]
    use std::os::windows::fs::symlink_file as link;
    let escaped = directory.path().join("escaped.pdf");
    if let Err(error) = link(&outside, &escaped) {
        // Windows without developer mode/admin cannot create test symlinks.
        if cfg!(windows)
            && (error.kind() == std::io::ErrorKind::PermissionDenied || error.raw_os_error() == Some(1314))
        {
            eprintln!("Windows 未授予创建文件符号链接的权限，未执行此用例");
            return;
        }
        panic!("failed to create test symlink: {error}");
    }
    link(&secret, directory.path().join("secret-alias.pdf")).unwrap();
    link(&executable, directory.path().join("program-alias.pdf")).unwrap();
    assert_eq!(
        resolve_artifact(&state, &workspace, "escaped.pdf").unwrap_err(),
        INVALID_FILE
    );
    assert_eq!(
        resolve_artifact(&state, &workspace, "secret-alias.pdf").unwrap_err(),
        SENSITIVE_FILE
    );
    let canonical = resolve_artifact(&state, &workspace, "program-alias.pdf").unwrap();
    assert_eq!(
        validate_action(&canonical, Action::Default).unwrap_err(),
        EXECUTABLE_FILE
    );
}
