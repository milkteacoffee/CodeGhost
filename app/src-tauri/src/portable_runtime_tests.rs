use super::*;
use crate::runtime_manifest::{RuntimeComponent, RuntimeFile};

fn fixture() -> (tempfile::TempDir, RuntimeManifest, String) {
    fixture_for(1)
}

fn fixture_for(schema_version: u32) -> (tempfile::TempDir, RuntimeManifest, String) {
    let directory = tempfile::tempdir().unwrap();
    let components = [("node", "https://nodejs.org/node.zip"),
        ("webview2", "https://msedge.sf.dl.delivery.mp.microsoft.com/webview.cab")].into_iter()
        .filter(|(id, _)| schema_version == 1 || *id == "node").map(|(id, source)| RuntimeComponent {
            id: id.into(), version: "1.2.3".into(), source_url: source.into(), archive_sha256: "a".repeat(64), license: "official terms".into(),
        }).collect();
    let paths = ["webview2/msedgewebview2.exe", "webview2/msedge.dll", "webview2/icudtl.dat", "node/node.exe", "node/LICENSE",
        "webview2/CodeGhost-redistribution-terms.html",
        "node/node_modules/npm/bin/npm-cli.js", "node/node_modules/npm/bin/npx-cli.js"];
    let mut files = Vec::new();
    for path in paths.into_iter().filter(|path| schema_version == 1 || path.starts_with("node/")) {
        let relative = format!("runtimes/{path}");
        let target = directory.path().join(&relative);
        fs::create_dir_all(target.parent().unwrap()).unwrap();
        let bytes = if path.ends_with(".exe") {
            let mut bytes = vec![0; 70]; bytes[..2].copy_from_slice(b"MZ"); bytes[60..64].copy_from_slice(&64u32.to_le_bytes());
            bytes[64..70].copy_from_slice(&[b'P', b'E', 0, 0, 0x64, 0x86]); bytes
        } else { b"offline contract fixture".to_vec() };
        fs::write(&target, &bytes).unwrap();
        files.push(RuntimeFile { path: relative, bytes: bytes.len() as u64, sha256: format!("{:x}", Sha256::digest(bytes)) });
    }
    let manifest = RuntimeManifest { schema_version, platform: "windows-x64".into(), components, files };
    let hash = save(directory.path(), &manifest);
    (directory, manifest, hash)
}

fn save(root: &Path, manifest: &RuntimeManifest) -> String {
    let bytes = serde_json::to_vec(manifest).unwrap();
    fs::write(root.join("portable-runtime.json"), &bytes).unwrap();
    format!("{:x}", Sha256::digest(bytes))
}

#[test]
fn system_profile_keeps_node_pinned_without_claiming_a_bundled_webview() {
    let (directory, mut manifest, hash) = fixture_for(2);
    let runtime = verify(directory.path(), &hash).unwrap();
    assert!(runtime.system_webview);
    let environment = runtime.environment(None).unwrap();
    assert!(environment.iter().any(|(name, value)| *name == "WEBVIEW2_RELEASE_CHANNELS" && value == "0"));
    assert!(!environment.iter().any(|(name, _)| *name == "WEBVIEW2_BROWSER_EXECUTABLE_FOLDER"));
    assert!(runtime.invocation(OsStr::new("npm"), &[]).unwrap().0.ends_with("runtimes/node/node.exe"));
    assert!(!directory.path().join("runtimes/webview2").exists());
    manifest.schema_version = 1;
    assert!(runtime_manifest::validate(&manifest).is_err());
    manifest.schema_version = 2;
    manifest.files.pop();
    assert!(runtime_manifest::validate(&manifest).is_err());
}

#[test]
fn system_profile_cannot_accept_loose_webview_files_or_a_swapped_mode_anchor() {
    let (directory, mut manifest, hash) = fixture_for(2);
    manifest.schema_version = 1;
    save(directory.path(), &manifest);
    assert!(verify(directory.path(), &hash).is_err());
    manifest.schema_version = 2;
    let hash = save(directory.path(), &manifest);
    let injected = directory.path().join("runtimes/webview2");
    fs::create_dir(&injected).unwrap();
    fs::write(injected.join("msedgewebview2.exe"), "untrusted executable").unwrap();
    assert!(verify(directory.path(), &hash).is_err());
}

#[test]
fn inherited_runtime_overrides_are_removed_only_from_the_child_process_environment() {
    let names = ["PATH", "USERPROFILE", "NODE_OPTIONS", "Node_Path", "WEBVIEW2_BROWSER_EXECUTABLE_FOLDER",
        "webview2_release_channels", "WEBVIEW2_NEW_OVERRIDE"];
    let removed = inherited_overrides(names.into_iter().map(OsString::from));
    assert_eq!(removed.len(), 5);
    assert!(!removed.contains(&OsString::from("PATH")));
    assert!(!removed.contains(&OsString::from("USERPROFILE")));
}

#[test]
fn complete_runtime_verifies_and_resolves_only_known_bare_programs() {
    let (directory, _, hash) = fixture();
    let runtime = verify(directory.path(), &hash).unwrap();
    assert!(!directory.path().join("runtimes/python").exists());
    for name in ["node", "node.exe", "NODE.EXE", "npm", "npm.cmd", "npx.cmd"] {
        let (program, args) = runtime.invocation(OsStr::new(name), &["a b".into(), "&literal".into()]).unwrap();
        assert!(program.starts_with(directory.path()));
        assert_eq!(&args[args.len() - 2..], &["a b", "&literal"]);
        if name.starts_with("npm") || name.starts_with("npx") { assert_eq!(args.len(), 3); }
        else { assert_eq!(args.len(), 2); }
    }
    for name in ["D:/workspace/node.exe", "./python", "python", "python.exe", "python3", "python3.exe", "git", "pip", "py", "node --eval", "npm.bat"] {
        assert!(runtime.invocation(OsStr::new(name), &[]).is_none());
    }
    let environment = runtime.environment(Some(OsStr::new("C:/Windows/System32"))).unwrap();
    let paths: Vec<_> = std::env::split_paths(&environment[0].1).collect();
    assert_eq!(paths[0], directory.path().join("runtimes/node"));
    assert_eq!(paths.len(), 2);
    assert_eq!(paths[1], PathBuf::from("C:/Windows/System32"));
    assert!(!environment.iter().any(|(name, _)| name.starts_with("PYTHON") || name.starts_with("PIP")));
    assert_eq!(runtime.environment(None).unwrap().len(), 2);
}

#[test]
fn runtime_rejects_missing_modified_extra_or_mismatched_files() {
    for mutation in 0..8 {
        let (directory, mut manifest, hash) = fixture();
        let expected = match mutation {
            0 => { fs::remove_file(directory.path().join("runtimes/node/LICENSE")).unwrap(); hash },
            1 => { fs::write(directory.path().join("runtimes/node/LICENSE"), "changed").unwrap(); hash },
            2 => { fs::write(directory.path().join("runtimes/node/extra.dll"), "extra").unwrap(); hash },
            3 => "f".repeat(64),
            4 => { manifest.files[0].bytes += 1; save(directory.path(), &manifest) },
            5 => { manifest.files[0].sha256 = "0".repeat(64); save(directory.path(), &manifest) },
            6 => { manifest.files.retain(|file| !file.path.ends_with("LICENSE")); save(directory.path(), &manifest) },
            _ => { fs::write(directory.path().join("portable-runtime.json"), "{}").unwrap(); hash },
        };
        assert!(verify(directory.path(), &expected).is_err(), "mutation {mutation}");
    }
    assert!(verify(Path::new("relative"), &"a".repeat(64)).is_err());
    assert!(verify(Path::new("D:/"), "bad hash").is_err());
}

#[test]
fn manifest_rejects_unsafe_contracts_without_relaxing_required_files() {
    for mutation in 0..17 {
        let (_directory, mut manifest, _) = fixture();
        match mutation {
            0 => manifest.schema_version = 2,
            1 => manifest.platform = "windows-arm64".into(),
            2 => { manifest.components.pop(); },
            3 => manifest.components[0].id = "other".into(),
            4 => manifest.components[0].id = manifest.components[1].id.clone(),
            5 => manifest.components[0].version = "".into(),
            6 => manifest.components[0].source_url = "http://nodejs.org/node.zip".into(),
            7 => manifest.components[0].license.clear(),
            8 => manifest.files[0].bytes = 512_000_001,
            9 => manifest.files[0].sha256 = "G".repeat(64),
            10 => manifest.files.push(manifest.files[0].clone()),
            11 => manifest.files.clear(),
            12 => manifest.components[0].version = "...".into(),
            13 => manifest.components[0].archive_sha256.clear(),
            14 => manifest.components[0].id = "python".into(),
            15 => manifest.files[0].path = "runtimes/python/python.exe".into(),
            _ => {
                let mut component = manifest.components[0].clone(); component.id = "python".into();
                component.source_url = "https://api.nuget.org/python.zip".into(); manifest.components.push(component);
            },
        }
        assert!(runtime_manifest::validate(&manifest).is_err(), "mutation {mutation}");
    }
    for path in ["", ".", "../a", "a/../b", "a//b", "/absolute", "a:stream", "NUL.txt", "COM1", "lpt².txt", "a.", "a ", "a?b", "a|b", "a<b", "a*b", "a/b/"] {
        assert!(!runtime_manifest::valid_path(path), "{path}");
    }
    assert!(!runtime_manifest::valid_path(&format!("a{}b", char::from(92))));
    assert!(!runtime_manifest::valid_path(&format!("a{}b", char::from(0))));
    assert!(runtime_manifest::valid_path("node/中文 空格.js"));
    for url in ["https://nodejs.org.evil/node.zip", "https://nodejs.org@evil/node.zip", "https://nodejs.org/node.zip?x", "https://nodejs.org/node.zip#x"] {
        assert!(!runtime_manifest::valid_source("node", url));
    }
    assert!(!runtime_manifest::valid_source("unknown", "https://nodejs.org/a"));
    assert!(!runtime_manifest::valid_source("python", "https://api.nuget.org/python.zip"));
}

#[test]
fn runtime_requires_real_x64_pe_for_every_entrypoint() {
    for mutation in 0..5 {
        let (directory, mut manifest, _) = fixture();
        let target = directory.path().join("runtimes/node/node.exe");
        let mut bytes = fs::read(&target).unwrap();
        match mutation {
            0 => bytes.truncate(10),
            1 => bytes[0] = 0,
            2 => bytes[60..64].copy_from_slice(&1_000_001u32.to_le_bytes()),
            3 => bytes[68] = 0x4c,
            _ => bytes.truncate(66),
        }
        fs::write(&target, &bytes).unwrap();
        let entry = manifest.files.iter_mut().find(|entry| entry.path.ends_with("node.exe")).unwrap();
        entry.bytes = bytes.len() as u64; entry.sha256 = format!("{:x}", Sha256::digest(&bytes));
        let hash = save(directory.path(), &manifest);
        assert!(verify(directory.path(), &hash).is_err());
    }
}

#[cfg(windows)]
#[test]
fn verified_files_remain_locked_until_runtime_is_released() {
    let (directory, _, hash) = fixture();
    let runtime = verify(directory.path(), &hash).unwrap();
    assert!(fs::write(directory.path().join("runtimes/node/node.exe"), "replacement").is_err());
    assert!(fs::remove_file(directory.path().join("portable-runtime.json")).is_err());
    assert!(fs::rename(directory.path().join("runtimes/node"), directory.path().join("moved-node")).is_err());
    drop(runtime);
    fs::write(directory.path().join("runtimes/node/node.exe"), "released").unwrap();
}

#[test]
fn invalid_manifest_bytes_and_limits_remain_fail_closed() {
    assert_eq!(io_error(std::io::Error::other("controlled I/O failure")), "controlled I/O failure");
    let (directory, mut manifest, _) = fixture();
    fs::write(directory.path().join("portable-runtime.json"), "{").unwrap();
    let invalid_hash = format!("{:x}", Sha256::digest(b"{"));
    assert!(verify(directory.path(), &invalid_hash).err().unwrap().contains("清单无法解析"));
    fs::write(directory.path().join("portable-runtime.json"), vec![0; runtime_manifest::MAX_MANIFEST_BYTES as usize + 1]).unwrap();
    assert!(verify(directory.path(), &invalid_hash).is_err());
    for entry in &mut manifest.files { entry.bytes = 512_000_000; }
    assert!(runtime_manifest::validate(&manifest).is_err());
    assert_eq!(descriptor()["releaseAccepted"], false);
    assert_eq!(descriptor()["platform"], "windows-x64");
    report_failure("test-only diagnostic", false);
    if option_env!("CODEGHOST_RUNTIME_MANIFEST_SHA256").is_none() { initialize().unwrap(); }
}

#[test]
fn handle_type_and_read_failures_are_visible() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("write-only");
    let mut file = File::create(&path).unwrap();
    assert!(digest(&mut file).is_err());
    assert!(locked(&path, true).is_err());
    assert!(locked(directory.path(), false).is_err());
    assert!(locked(&directory.path().join("absent"), false).is_err());
    assert!(verify(&directory.path().join("absent"), &"a".repeat(64)).is_err());
}

#[cfg(windows)]
#[test]
fn runtime_rejects_unrepresentable_filenames() {
    use std::os::windows::ffi::OsStringExt;
    let (directory, _, hash) = fixture();
    let invalid = OsString::from_wide(&[0xd800, 0x2e, 0x64, 0x6c, 0x6c]);
    fs::write(directory.path().join("runtimes/node").join(invalid), "fixture").unwrap();
    assert!(verify(directory.path(), &hash).is_err());
}

#[cfg(windows)]
#[test]
fn local_paths_only_and_webview_acl_preserve_verified_content() {
    let (directory, _, hash) = fixture();
    let slash = char::from(92);
    for root in [format!("{slash}{slash}server{slash}share"), format!("{slash}{slash}?{slash}GLOBALROOT{slash}Device") ] {
        assert!(verify(Path::new(&root), &hash).is_err());
    }
    let runtime = verify(directory.path(), &hash).unwrap();
    grant_webview_access(&directory.path().join("runtimes/webview2")).unwrap();
    assert!(verify(directory.path(), &hash).is_ok());
    assert!(grant_webview_access(&directory.path().join("missing")).is_err());
    drop(runtime);
}

#[cfg(windows)]
#[test]
fn runtime_rejects_junctions_without_following_external_targets() {
    let (directory, _, hash) = fixture();
    let outside = tempfile::tempdir().unwrap();
    let link = directory.path().join("runtimes/node/linked");
    use std::os::windows::process::CommandExt;
    let quote = char::from(34);
    let status = crate::process_command::background_command("cmd.exe")
        .raw_arg(format!("/d /c mklink /J {quote}{}{quote} {quote}{}{quote}", link.display(), outside.path().display())).status().unwrap();
    assert!(status.success());
    assert!(verify(directory.path(), &hash).is_err());
    fs::remove_dir(link).unwrap();
}
