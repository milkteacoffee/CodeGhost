use super::export;
use super::tests::{destination, op, package};
use crate::local_tools::library::tests::fixture;
use crate::local_tools::{contract::hash, files};
use std::path::Path;
use std::process::{Command, Output, Stdio};
use std::time::{Duration, Instant};

fn probe(runner: &Path, args: &[&str]) -> Output {
    let node = std::env::var("CODEGHOST_TEST_NODE").unwrap_or_else(|_| "node".into());
    let script = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../scripts/local-tool-output-authorization.fixture.mjs");
    let mut child = Command::new(node)
        .arg(script)
        .arg(runner)
        .args(args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let started = Instant::now();
    while child.try_wait().unwrap().is_none() {
        if started.elapsed() >= Duration::from_secs(15) {
            child.kill().unwrap();
            let output = child.wait_with_output().unwrap();
            panic!(
                "Output authorization probe timed out: {}",
                String::from_utf8_lossy(&output.stderr)
            );
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    child.wait_with_output().unwrap()
}

#[test]
fn exported_runner_keeps_output_directory_identity_and_empty_grant() {
    let fixture = fixture();
    let package = package(&fixture, true);
    let exported = destination(&fixture);
    let directory = Path::new(&exported.path);
    export::write(&files::output_root(&exported).unwrap(), &package, &mut op()).unwrap();
    let package_path = directory.join("tool.cgtool.json");
    let package_before = std::fs::read(&package_path).unwrap();
    let lock: serde_json::Value =
        serde_json::from_slice(&std::fs::read(directory.join("runtime-lock.json")).unwrap())
            .unwrap();
    for (name, bytes) in export::runtime_files() {
        assert_eq!(std::fs::read(directory.join(name)).unwrap(), bytes);
        assert_eq!(lock["sha256"][name], hash(bytes));
    }
    let input = fixture.temp.path().join("authorized-input.csv");
    let input_bytes = b"sku,warehouse,quantity\r\n0077,Z,0\r\n";
    std::fs::write(&input, input_bytes).unwrap();
    for mode in ["populate", "replace", "replace-empty"] {
        let output = destination(&fixture);
        let output_path = Path::new(&output.path);
        let response = probe(
            &directory.join("runner.mjs"),
            &[
                package_path.to_str().unwrap(),
                input.to_str().unwrap(),
                &output.path,
                mode,
            ],
        );
        assert!(
            !response.status.success(),
            "{}",
            String::from_utf8_lossy(&response.stdout)
        );
        assert!(response.stdout.is_empty());
        let receipt: serde_json::Value = serde_json::from_slice(&response.stderr).unwrap();
        assert_eq!(receipt["status"], "failed");
        assert_eq!(receipt["modelRequests"], 0);
        assert_eq!(receipt["mutationApplied"], true);
        assert!(receipt["error"]
            .as_str()
            .unwrap()
            .contains("Output directory"));
        assert!(!output_path.join("result.csv").exists());
        if mode != "replace-empty" {
            assert_eq!(
                std::fs::read(output_path.join("unrelated.txt")).unwrap(),
                b"keep foreign file"
            );
        } else {
            assert_eq!(std::fs::read_dir(output_path).unwrap().count(), 0);
        }
        if mode != "populate" {
            assert_eq!(
                std::fs::read_dir(format!("{}-original", output.path))
                    .unwrap()
                    .count(),
                0
            );
        }
    }
    assert_eq!(std::fs::read(input).unwrap(), input_bytes);
    assert_eq!(std::fs::read(package_path).unwrap(), package_before);
}
