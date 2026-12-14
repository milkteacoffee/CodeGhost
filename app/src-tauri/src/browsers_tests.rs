use super::*;

#[test]
fn discovery_is_read_only_whitelisted_and_deduplicated() {
    let directory = tempfile::tempdir().unwrap();
    let edge = directory.path().join("msedge.exe");
    let chrome = directory.path().join("chrome.exe");
    let unrelated = directory.path().join("other.exe");
    for path in [&edge, &chrome, &unrelated] { std::fs::write(path, b"not executable fixture").unwrap(); }
    let found = discover_from(vec![("edge", edge.clone(), "system"), ("edge", edge.clone(), "registry"),
        ("chrome", chrome.clone(), "user"), ("unknown", unrelated.clone(), "registry")], &[]);
    assert_eq!(found.len(), 2);
    assert_eq!(found[0].id, "edge");
    assert_eq!(found[0].source, "system");
    assert_eq!(found[1].name, "Google Chrome");
    assert_eq!(PathBuf::from(&found[0].path), edge.canonicalize().unwrap());
    assert_eq!(std::fs::read(&edge).unwrap(), b"not executable fixture");
    assert!(browser_spec("firefox").is_err());
    assert!(crate::browser_registry::app_paths("unknown.exe").is_empty());
}

#[test]
fn rejects_missing_directories_relative_remote_project_and_wrong_names() {
    let directory = tempfile::tempdir().unwrap();
    let edge = directory.path().join("msedge.exe");
    let wrong = directory.path().join("program.exe");
    let folder = directory.path().join("chrome.exe");
    std::fs::write(&edge, b"fixture").unwrap();
    std::fs::write(&wrong, b"fixture").unwrap();
    std::fs::create_dir(&folder).unwrap();
    assert!(local_executable(&edge, "msedge.exe", &[directory.path().canonicalize().unwrap()]).is_none());
    for path in [PathBuf::from("msedge.exe"), PathBuf::from(r"\\server\share\msedge.exe"),
        PathBuf::from(r"\\?\UNC\server\msedge.exe"), folder, wrong, directory.path().join("missing/msedge.exe")] {
        assert!(local_executable(&path, "msedge.exe", &[]).is_none(), "{path:?}");
    }
    std::fs::remove_file(&edge).unwrap();
    assert!(discover_from(vec![("edge", edge, "system")], &[]).is_empty());
}

#[test]
fn confirmed_path_is_pinned_and_missing_browser_never_falls_back() {
    let installed = vec![InstalledBrowser { id: "edge".into(), name: "Microsoft Edge".into(), path: r"C:\Edge\msedge.exe".into(), source: "system".into() }];
    assert_eq!(selected_executable("edge", Some(r"C:\Edge\msedge.exe"), &installed).unwrap(), Some(PathBuf::from(r"C:\Edge\msedge.exe")));
    assert!(selected_executable("edge", Some(r"D:\Changed\msedge.exe"), &installed).is_err());
    assert!(selected_executable("chrome", None, &installed).is_err());
    assert!(selected_executable("custom", Some(r"C:\evil.exe"), &installed).is_err());
    assert!(selected_executable("default", Some(r"C:\evil.exe"), &installed).is_err());
    assert_eq!(selected_executable("default", None, &installed).unwrap(), None);
    assert_eq!(selected_executable("edge", None, &installed).unwrap(), Some(PathBuf::from(r"C:\Edge\msedge.exe")));
}

#[test]
fn browser_discovery_requires_authorized_workspace() {
    let directory = tempfile::tempdir().unwrap();
    let other = tempfile::tempdir().unwrap();
    let state = WorkspaceState::new(directory.path().to_path_buf());
    assert!(state.root_for(Some(&other.path().to_string_lossy())).is_err());
    assert_eq!(state.root_for(Some(&directory.path().to_string_lossy())).unwrap(), directory.path().canonicalize().unwrap());
}

#[test]
#[ignore = "显式运行本机浏览器元数据探测，不启动或读取浏览器资料"]
fn installed_browser_metadata_probe() {
    let output = std::env::var_os("CODEGHOST_BROWSER_DISCOVERY_REPORT").expect("需要指定独立证据输出文件");
    let found = discover(&[std::env::current_dir().unwrap().canonicalize().unwrap()]);
    for browser in &found {
        assert!(matches!(browser.id.as_str(), "edge" | "chrome"));
        assert!(Path::new(&browser.path).is_file());
    }
    std::fs::write(output, serde_json::to_vec_pretty(&found).unwrap()).unwrap();
    println!("只读识别到{}个浏览器；未启动、未读取个人资料", found.len());
}

#[test]
fn default_browser_launcher_is_absolute_and_never_resolved_from_project_or_path() {
    let directory = tempfile::tempdir().unwrap();
    let system32 = directory.path().join("System32");
    std::fs::create_dir(&system32).unwrap();
    let launcher = system32.join("rundll32.exe");
    std::fs::write(&launcher, b"non-executable fixture").unwrap();
    assert_eq!(default_launcher(Some(directory.path().as_os_str().to_owned()), &[]).unwrap(), launcher.canonicalize().unwrap());
    assert!(default_launcher(None, &[]).is_err());
    assert!(default_launcher(Some("relative".into()), &[]).is_err());
    assert!(default_launcher(Some(directory.path().as_os_str().to_owned()), &[directory.path().canonicalize().unwrap()]).is_err());
    std::fs::remove_file(launcher).unwrap();
    assert!(default_launcher(Some(directory.path().as_os_str().to_owned()), &[]).is_err());
}
