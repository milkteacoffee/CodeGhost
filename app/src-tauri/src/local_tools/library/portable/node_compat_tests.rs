use super::export;
use super::tests::{destination, op, package};
use crate::local_tools::library::tests::fixture;
use crate::local_tools::{
    contract::{hash, json_bytes},
    csv, engine, files,
};
use std::path::Path;
use std::process::{Command, Output, Stdio};
use std::time::{Duration, Instant};

fn cli(directory: &Path, args: &[&str]) -> Output {
    let node = std::env::var("CODEGHOST_TEST_NODE").unwrap_or_else(|_| "node".into());
    let bootstrap = "import {pathToFileURL} from 'node:url'; delete process.getBuiltinModule; process.argv[1]=pathToFileURL(process.argv[1]).href; const {run}=await import(process.argv[1]); try {console.log(JSON.stringify(run(process.argv.slice(2))));} catch(error) {console.error(JSON.stringify({status:'failed',error:error.message,modelRequests:0}));process.exitCode=1;}";
    let mut child = Command::new(node)
        .args(["--input-type=module", "-e", bootstrap])
        .arg(directory.join("runner.mjs"))
        .args(args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let started = Instant::now();
    while child.try_wait().unwrap().is_none() {
        if started.elapsed() >= Duration::from_secs(10) {
            child.kill().unwrap();
            let output = child.wait_with_output().unwrap();
            panic!(
                "Node compatibility test exceeded 10 seconds: {}",
                String::from_utf8_lossy(&output.stderr)
            );
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    child.wait_with_output().unwrap()
}

fn succeeded(output: Output, status: &str) -> serde_json::Value {
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let receipt: serde_json::Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(receipt["status"], status);
    receipt
}

#[test]
fn node_compat_exported_runner_reuses_three_batches_without_new_process_api() {
    let fixture = fixture();
    let package = package(&fixture, true);
    let exported = destination(&fixture);
    let directory = Path::new(&exported.path);
    export::write(&files::output_root(&exported).unwrap(), &package, &mut op()).unwrap();
    let package_path = directory.join("tool.cgtool.json");
    let package_before = std::fs::read(&package_path).unwrap();
    assert_eq!(package_before, json_bytes(&package).unwrap());
    let lock: serde_json::Value =
        serde_json::from_slice(&std::fs::read(directory.join("runtime-lock.json")).unwrap())
            .unwrap();
    for (name, bytes) in export::runtime_files() {
        assert_eq!(std::fs::read(directory.join(name)).unwrap(), bytes);
        assert_eq!(lock["sha256"][name], hash(bytes));
    }
    let verified = succeeded(
        cli(
            directory,
            &["verify", package_path.to_str().unwrap(), "--allow-local"],
        ),
        "locally_verified",
    );
    assert_eq!(verified["modelRequests"], 0);
    assert!(verified["proofs"]
        .as_array()
        .unwrap()
        .iter()
        .all(|proof| proof["passed"] == true));
    for batch in 0..3 {
        let input = fixture
            .temp
            .path()
            .join(format!("compat-batch-{batch}.csv"));
        let source = format!("sku,warehouse,quantity\r\n000{batch},A,0\r\n").into_bytes();
        std::fs::write(&input, &source).unwrap();
        let output = destination(&fixture);
        let args = [
            "run",
            package_path.to_str().unwrap(),
            "--allow-local",
            "--input",
            input.to_str().unwrap(),
            "--out",
            &output.path,
        ];
        let receipt = succeeded(cli(directory, &args), "succeeded");
        assert_eq!(receipt["modelRequests"], 0);
        assert_eq!(receipt["counts"]["accepted"], 1);
        let native = engine::execute(&package.contract, &[source.clone()], &|| Ok(()))
            .unwrap()
            .output
            .unwrap();
        let actual = std::fs::read(receipt["artifact"]["path"].as_str().unwrap()).unwrap();
        assert_eq!(actual, native);
        assert_eq!(receipt["artifact"]["sha256"], hash(&actual));
        assert_eq!(
            csv::parse(&actual, package.contract.delimiter)
                .unwrap()
                .len(),
            2
        );
        let duplicate = cli(directory, &args);
        assert!(!duplicate.status.success());
        let error: serde_json::Value = serde_json::from_slice(&duplicate.stderr).unwrap();
        assert!(error["error"]
            .as_str()
            .unwrap()
            .contains("Output directory must be empty"));
        assert_eq!(std::fs::read(input).unwrap(), source);
        assert_eq!(
            std::fs::read(receipt["artifact"]["path"].as_str().unwrap()).unwrap(),
            actual
        );
    }
    assert_eq!(std::fs::read(package_path).unwrap(), package_before);
}
