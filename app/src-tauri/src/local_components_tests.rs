use super::*;
use std::fs;

fn filename(name: &str) -> String {
    if cfg!(windows) { format!("{name}.exe") } else { name.to_string() }
}

fn tool(directory: &Path, name: &str) -> PathBuf {
    fs::create_dir_all(directory).unwrap();
    let path = directory.join(filename(name));
    fs::write(&path, "not executed").unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).unwrap();
    }
    path
}

fn component<'report>(report: &'report LocalComponentReport, id: &str) -> &'report LocalComponent {
    report.components.iter().find(|item| item.id == id).unwrap()
}

#[test]
fn discovery_is_metadata_only_and_distinguishes_java_from_java_lsp() {
    let fixture = tempfile::tempdir().unwrap();
    let bin = fixture.path().join("tools 中文 空格");
    let java = tool(&bin, "java");
    tool(&bin, "python3");
    fs::write(bin.join("project.bat"), "echo must-not-run").unwrap();
    let report = inspect(&[bin], &[], &|_| false);
    assert_eq!(component(&report, "java").command.as_deref(), Some(java.to_str().unwrap()));
    assert!(component(&report, "python").command.is_some());
    assert!(component(&report, "jdtls").command.is_none());
    assert_eq!(report.components.len(), catalog::COMPONENTS.len());
    assert_eq!(report.checked_directories, 1);
    assert!(report.warnings.is_empty());
    assert!(fs::read_to_string(java).unwrap().contains("not executed"));
}

#[test]
fn bundled_tools_are_preferred_and_do_not_require_system_path() {
    let fixture = tempfile::tempdir().unwrap();
    tool(fixture.path(), "node");
    let report = inspect(&[fixture.path().to_path_buf()], &[], &|name| matches!(name, "node" | "npm"));
    assert_eq!(component(&report, "node").command.as_deref(), Some("node"));
    assert_eq!(component(&report, "npm").source.as_deref(), Some("bundled"));
    assert!(component(&report, "rust-analyzer").command.is_none());
}

#[test]
fn runtime_resolution_reuses_exact_names_and_never_interprets_arbitrary_commands() {
    let fixture = tempfile::tempdir().unwrap();
    let expected = tool(fixture.path(), "javac");
    let paths = [fixture.path().to_path_buf()];
    assert_eq!(find_named_command(&["javac"], &paths, &[]), Some(expected));
    assert!(find_named_command(&["java"], &paths, &[]).is_none());
    for invalid in ["java --version", "./java", "my-project-script", "npm; calc", "rust-analyzer"] {
        assert!(resolve_runtime(std::ffi::OsStr::new(invalid)).is_none());
    }
}

#[test]
fn runtime_resolution_integrates_with_shared_command_builder_without_modifying_system_path() {
    use std::process::Stdio;
    use std::time::{Duration, Instant};
    const PROBE: &str = "CODEGHOST_LOCAL_COMPONENT_TEST_HOME";
    if let Some(home) = std::env::var_os(PROBE) {
        let expected = PathBuf::from(home).join("bin").join(filename("java"));
        let command = crate::process_command::background_command("java");
        assert_eq!(command.get_program(), expected.as_os_str());
        assert!(crate::terminal::command_exists("java".into()));
        assert!(fs::read_to_string(expected).unwrap().contains("not executed"));
        return;
    }
    let fixture = tempfile::tempdir().unwrap();
    tool(&fixture.path().join("bin"), "java");
    let mut command = crate::process_command::background_command(std::env::current_exe().unwrap());
    command.args(["--exact", "local_components::tests::runtime_resolution_integrates_with_shared_command_builder_without_modifying_system_path"])
        .env(PROBE, fixture.path()).env("PATH", "").env("JAVA_HOME", fixture.path())
        .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    let mut child = command.spawn().unwrap();
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        if let Some(status) = child.try_wait().unwrap() { assert!(status.success()); break; }
        if Instant::now() >= deadline {
            let _ = child.kill(); let _ = child.wait();
            panic!("隔离运行工具解析测试超时");
        }
        std::thread::sleep(Duration::from_millis(10));
    }
}

#[test]
fn project_relative_missing_and_duplicate_directories_cannot_supply_components() {
    let fixture = tempfile::tempdir().unwrap();
    let project = fixture.path().join("project");
    tool(&project.join("bin"), "rust-analyzer");
    let safe = fixture.path().join("safe");
    let expected = tool(&safe, "rust-analyzer");
    let paths = vec![PathBuf::new(), PathBuf::from("."), project.join("bin"), fixture.path().join("missing"), safe.clone(), safe];
    let report = inspect(&paths, &[project], &|_| false);
    assert_eq!(component(&report, "rust-analyzer").command.as_deref(), Some(expected.to_str().unwrap()));
    assert_eq!(report.checked_directories, 1);
    assert!(report.warnings.iter().any(|warning| warning.contains("4 个")));
}

#[test]
fn bounded_scanning_declares_omissions_instead_of_claiming_absence() {
    let fixture = tempfile::tempdir().unwrap();
    let mut paths = vec![fixture.path().join("missing"); MAX_DIRECTORIES];
    let hidden = fixture.path().join("outside-limit");
    tool(&hidden, "gopls");
    paths.push(hidden);
    let report = inspect(&paths, &[], &|_| false);
    assert_eq!(report.omitted_directories, 1);
    assert!(component(&report, "gopls").command.is_none());
    assert!(report.warnings.iter().any(|warning| warning.contains("原 129") && warning.contains("省略 1")));
}

#[test]
fn windows_store_aliases_and_directories_are_not_executables() {
    let fixture = tempfile::tempdir().unwrap();
    let store = fixture.path().join("Microsoft").join("WindowsApps");
    tool(&store, "python");
    let other = fixture.path().join("other");
    fs::create_dir_all(other.join(filename("node"))).unwrap();
    let report = inspect(&[store, other], &[], &|_| false);
    assert!(component(&report, "python").command.is_none());
    assert!(component(&report, "node").command.is_none());
}

#[test]
fn path_order_is_stable_and_server_arguments_are_fixed() {
    let fixture = tempfile::tempdir().unwrap();
    let first = fixture.path().join("first");
    let second = fixture.path().join("second");
    let expected = tool(&first, "typescript-language-server");
    tool(&second, "typescript-language-server");
    let report = inspect(&[first, second], &[], &|_| false);
    let server = component(&report, "typescript-language-server");
    assert_eq!(server.command.as_deref(), Some(expected.to_str().unwrap()));
    assert_eq!(server.args, ["--stdio"]);
    assert!(server.extensions.iter().any(|extension| extension == ".tsx"));
    let encoded = serde_json::to_value(&report).unwrap();
    assert!(encoded.get("workspacePath").is_some());
    assert!(encoded.get("checkedDirectories").is_some());
}

#[test]
fn launch_revalidation_rejects_missing_moved_tampered_or_project_executables() {
    let fixture = tempfile::tempdir().unwrap();
    let bin = fixture.path().join("bin");
    let server = tool(&bin, "pyright-langserver");
    let spec = catalog::COMPONENTS.iter().find(|spec| spec.id == "pyright-langserver").unwrap();
    let paths = [bin];
    assert!(validate_server(spec, server.to_str().unwrap(), &["--stdio".into()], &paths, &[]).is_ok());
    assert!(validate_server(spec, "pyright-langserver", &["--stdio".into()], &paths, &[]).is_err());
    assert!(validate_server(spec, server.to_str().unwrap(), &["--other".into()], &paths, &[]).is_err());
    assert!(validate_server(spec, server.to_str().unwrap(), &["--stdio".into()], &paths, &[fixture.path().to_path_buf()]).is_err());
    fs::rename(&server, server.with_extension("moved")).unwrap();
    assert!(validate_server(spec, server.to_str().unwrap(), &["--stdio".into()], &paths, &[]).is_err());
    assert!(validate_automatic_server("manual-custom", "anything", &[], fixture.path()).is_ok());
    assert!(validate_automatic_server("auto-local-lsp-unknown", "anything", &[], fixture.path()).is_err());
}

#[test]
fn requested_workspaces_require_authorization_before_scanning() {
    let fixture = tempfile::tempdir().unwrap();
    let project = fixture.path().join("project");
    let other = fixture.path().join("other");
    fs::create_dir_all(&project).unwrap();
    fs::create_dir_all(&other).unwrap();
    let workspace = WorkspaceState::new(project);
    let requested = Some(other.to_string_lossy().into_owned());
    assert!(discover_local_components_in_workspace(None, requested.clone()).is_err());
    assert!(discover_local_components_in_workspace(Some(&workspace), requested).is_err());
}

#[test]
fn catalog_ids_and_extensions_are_unique_and_bounded() {
    let mut ids = HashSet::new();
    for spec in catalog::COMPONENTS {
        assert!(ids.insert(spec.id));
        assert!(spec.commands.iter().all(|command| command.chars().all(|letter| letter.is_ascii_alphanumeric() || letter == '-')));
        assert!(spec.extensions.iter().all(|extension| extension.starts_with('.')));
        assert!(spec.kind == "runtime" || spec.kind == "languageServer");
    }
    assert!(catalog::COMPONENTS.len() <= 64);
}

#[cfg(windows)]
#[test]
fn npm_cmd_wrappers_are_found_without_execution_and_can_launch_through_existing_runner() {
    use std::process::Stdio;
    use std::time::{Duration, Instant};
    let fixture = tempfile::tempdir().unwrap();
    let script = fixture.path().join("typescript-language-server.cmd");
    let marker = fixture.path().join("executed.txt");
    fs::write(&script, format!("@echo off\r\necho executed>\"{}\"\r\necho wrapper-ready\r\n", marker.display())).unwrap();
    let report = inspect(&[fixture.path().to_path_buf()], &[], &|_| false);
    let discovered = component(&report, "typescript-language-server").command.as_ref().unwrap();
    assert!(!marker.exists());
    let mut child = crate::process_command::background_command(discovered).stdout(Stdio::piped()).spawn().unwrap();
    let deadline = Instant::now() + Duration::from_secs(3);
    loop {
        if child.try_wait().unwrap().is_some() { break; }
        if Instant::now() >= deadline {
            child.kill().unwrap();
            child.wait().unwrap();
            panic!("固定 cmd 包装器执行超时");
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    let output = child.wait_with_output().unwrap();
    assert!(output.status.success());
    assert!(String::from_utf8_lossy(&output.stdout).contains("wrapper-ready"));
    assert!(marker.exists());
}

#[cfg(unix)]
#[test]
fn executable_permissions_and_symlink_targets_are_rechecked() {
    use std::os::unix::{fs::symlink, fs::PermissionsExt};
    let fixture = tempfile::tempdir().unwrap();
    let project = fixture.path().join("project");
    let inside = tool(&project, "rust-analyzer");
    let outside = fixture.path().join("outside");
    fs::create_dir_all(&outside).unwrap();
    symlink(&inside, outside.join("rust-analyzer")).unwrap();
    let report = inspect(&[outside], &[project], &|_| false);
    assert!(component(&report, "rust-analyzer").command.is_none());
    fs::set_permissions(&inside, fs::Permissions::from_mode(0o644)).unwrap();
    assert!(!executable(&inside, &[]));
}
