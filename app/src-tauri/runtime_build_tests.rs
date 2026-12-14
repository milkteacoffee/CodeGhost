use super::{configure, runtime_manifest};
use std::fs;
use std::path::Path;
use std::process::{Command, Output};

#[test]
fn configure_child_entry() {
    if std::env::var("CODEGHOST_RUNTIME_BUILD_CHILD").as_deref() == Ok("1") { configure(); }
}

fn temporary() -> tempfile::TempDir {
    tempfile::tempdir_in(fs::canonicalize(std::env::temp_dir()).unwrap()).unwrap()
}

fn run(profile: &str, manifest: Option<&Path>) -> Output {
    run_for_target(profile, manifest, "windows")
}

fn run_for_target(profile: &str, manifest: Option<&Path>, target: &str) -> Output {
    let mut command = Command::new(std::env::current_exe().unwrap());
    command.args(["--exact", "runtime_build::tests::configure_child_entry", "--nocapture"])
        .env("CODEGHOST_RUNTIME_BUILD_CHILD", "1").env("PROFILE", profile).env("CARGO_CFG_TARGET_OS", target)
        .env_remove("CODEGHOST_COMPLETE_RUNTIME_MANIFEST");
    if let Some(path) = manifest { command.env("CODEGHOST_COMPLETE_RUNTIME_MANIFEST", path); }
    #[cfg(windows)] {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    command.output().unwrap()
}

#[test]
fn release_manifest_is_mandatory_and_failed_inputs_never_emit_an_anchor() {
    assert!(run("debug", None).status.success());
    assert!(!run("release", None).status.success());
    assert!(!run("release", Some(Path::new("relative.json"))).status.success());
    let directory = temporary();
    let manifest = directory.path().join("runtime.json");
    assert!(!run("release", Some(&manifest)).status.success());
    for bytes in [b"not json".to_vec(), b"{}".to_vec(), vec![b' '; 8_000_001]] {
        fs::write(&manifest, bytes).unwrap();
        let output = run("release", Some(&manifest));
        assert!(!output.status.success());
        assert!(!String::from_utf8_lossy(&output.stdout).contains("cargo:rustc-env="));
    }
    #[cfg(windows)] {
        let link = directory.path().join("linked");
        let target = temporary();
        fs::write(target.path().join("runtime.json"), "{}").unwrap();
        assert!(Command::new("cmd").args(["/c", "mklink", "/J"])
            .arg(&link).arg(target.path()).output().unwrap().status.success());
        assert!(!run("release", Some(&link.join("runtime.json"))).status.success());
        fs::remove_dir(link).unwrap();
    }
}

#[test]
fn mac_system_runtime_is_explicit_and_never_accepts_windows_components() {
    let output = run_for_target("release", None, "macos");
    assert!(output.status.success());
    let text = String::from_utf8_lossy(&output.stdout);
    assert!(text.contains("CODEGHOST_RUNTIME_PROFILE=macos-system"));
    assert!(!text.contains("CODEGHOST_RUNTIME_MANIFEST_SHA256="));
    assert!(!run_for_target("release", Some(Path::new("windows-runtime.json")), "macos").status.success());
    for target in ["windows", "", "unknown", "linux"] {
        assert!(!run_for_target("release", None, target).status.success());
    }
}

#[test]
fn valid_contract_emits_exact_sha256_compile_anchor() {
    let directory = temporary();
    let manifest = directory.path().join("runtime.json");
    let components = [("webview2", "msedge.sf.dl.delivery.mp.microsoft.com"), ("node", "nodejs.org")]
        .map(|(id, host)| runtime_manifest::RuntimeComponent { id: id.into(), version: "1.2.3".into(),
            source_url: format!("https://{host}/fixture"), archive_sha256: "a".repeat(64), license: "fixture terms".into() }).to_vec();
    let files = ["webview2/msedgewebview2.exe", "webview2/msedge.dll", "webview2/icudtl.dat", "webview2/CodeGhost-redistribution-terms.html",
        "node/node.exe", "node/LICENSE", "node/node_modules/npm/bin/npm-cli.js", "node/node_modules/npm/bin/npx-cli.js"]
        .map(|path| runtime_manifest::RuntimeFile { path: format!("runtimes/{path}"), bytes: 1, sha256: "b".repeat(64) }).to_vec();
    let bytes = serde_json::to_vec(&runtime_manifest::RuntimeManifest { schema_version: 1, platform: "windows-x64".into(), components, files }).unwrap();
    fs::write(&manifest, &bytes).unwrap();
    let output = run("release", Some(&manifest));
    assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
    use sha2::{Digest, Sha256};
    assert!(String::from_utf8_lossy(&output.stdout).contains(&format!("cargo:rustc-env=CODEGHOST_RUNTIME_MANIFEST_SHA256={:x}", Sha256::digest(bytes))));
}

#[test]
fn system_manifest_emits_an_explicit_distinct_profile_and_anchor() {
    let directory = temporary();
    let path = directory.path().join("runtime.json");
    let manifest = runtime_manifest::RuntimeManifest { schema_version: 2, platform: "windows-x64".into(),
        components: vec![runtime_manifest::RuntimeComponent { id: "node".into(), version: "24.22.2".into(),
            source_url: "https://nodejs.org/fixture.zip".into(), archive_sha256: "a".repeat(64), license: "fixture terms".into() }],
        files: runtime_manifest::NODE_FILES.iter().map(|path| runtime_manifest::RuntimeFile {
            path: (*path).into(), bytes: 1, sha256: "b".repeat(64) }).collect() };
    let bytes = serde_json::to_vec(&manifest).unwrap();
    fs::write(&path, &bytes).unwrap();
    let output = run("release", Some(&path));
    assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
    let stdout = String::from_utf8_lossy(&output.stdout);
    assert!(stdout.contains("cargo:rustc-env=CODEGHOST_RUNTIME_PROFILE=windows-system"));
    use sha2::{Digest, Sha256};
    assert!(stdout.contains(&format!("cargo:rustc-env=CODEGHOST_RUNTIME_MANIFEST_SHA256={:x}", Sha256::digest(bytes))));
}
