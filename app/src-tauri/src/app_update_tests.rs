use super::*;
use serde_json::json;
use std::{
    io::{Read, Write},
    net::TcpListener,
};

fn test_client() -> Client {
    Client::builder()
        .no_proxy()
        .redirect(Policy::none())
        .connect_timeout(Duration::from_secs(3))
        .timeout(Duration::from_secs(3))
        .build()
        .unwrap()
}

fn reply(raw: Vec<u8>) -> (String, std::thread::JoinHandle<()>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let address = listener.local_addr().unwrap();
    let thread = std::thread::spawn(move || {
        let started = Instant::now();
        loop {
            if let Ok((mut stream, _)) = listener.accept() {
                stream.set_nonblocking(false).unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_secs(3)))
                    .unwrap();
                stream
                    .set_write_timeout(Some(Duration::from_secs(3)))
                    .unwrap();
                let mut request = [0; 2048];
                let _ = stream.read(&mut request);
                let _ = stream.write_all(&raw);
                return;
            }
            assert!(started.elapsed() < Duration::from_secs(5));
            std::thread::sleep(Duration::from_millis(5));
        }
    });
    (format!("http://{address}"), thread)
}

#[test]
fn update_busy_lease_and_cancellation_are_bounded() {
    assert!(client().is_ok());
    let state = UpdateState::default();
    let lease = state.start().unwrap();
    assert!(state.start().is_err());
    state.cancelled.store(true, Ordering::SeqCst);
    assert!(state.check_cancelled().is_err());
    drop(lease);
    let _next = state.start().unwrap();
    assert!(state.check_cancelled().is_ok());
}

#[test]
fn candidate_is_bound_to_the_current_official_hash() {
    let input = DownloadInput {
        manifest_signature: None,
        version: "0.0.0.322".into(),
        sha256: "a".repeat(64),
    };
    let mut value = json!({"code":0,"data":{"product":"codeghost","release":{"published":true,"version":"0.0.0.322","sha256":"a".repeat(64),"channel":"preview","format":"portable-exe","signed":false,"download_url":portable_update::DOWNLOAD_URL}}});
    assert!(bind_release(&value, &input).is_ok());
    assert!(bind_release(&value, &DownloadInput {
        manifest_signature: Some("a".repeat(128)), ..self::input()
    }).is_err());
    value["data"]["release"]["sha256"] = json!("b".repeat(64));
    assert!(bind_release(&value, &input).unwrap_err().contains("已变化"));
    value["data"]["release"]["version"] = json!("0.0.0.323");
    assert!(bind_release(&value, &input).is_err());
    value["data"]["release"]["published"] = json!(false);
    assert!(bind_release(&value, &input).is_err());
}

#[test]
fn streaming_download_enforces_bounds_cancellation_and_network_failures() {
    tauri::async_runtime::block_on(async {
        for (raw, expected) in [
            (b"HTTP/1.1 200 OK\r\nContent-Length: 7\r\nConnection: close\r\n\r\nMZhello".to_vec(), true),
            (b"HTTP/1.1 302 Found\r\nContent-Length: 0\r\nLocation: https://example.invalid/\r\nConnection: close\r\n\r\n".to_vec(), false),
            (b"HTTP/1.1 503 Error\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_vec(), false),
            (b"HTTP/1.1 200 OK\r\nContent-Length: 80000001\r\nConnection: close\r\n\r\n".to_vec(), false),
            (b"HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_vec(), false),
            (b"HTTP/1.1 200 OK\r\nContent-Length: 50\r\nConnection: close\r\n\r\nMZ".to_vec(), false),
            (b"HTTP/1.1 200 OK\r\nConnection: close\r\n\r\nMZhello".to_vec(), true),
        ] {
            let (url, server) = reply(raw);
            let response = test_client().get(url).send().await.unwrap();
            let mut file = tempfile::tempfile().unwrap(); let state = UpdateState::default();
            let mut progress = Vec::new();
            let result = save_download(response, &mut file, &state, |phase, received, total| progress.push((phase.to_owned(), received, total))).await;
            assert_eq!(result.is_ok(), expected, "{result:?}");
            if expected { assert_eq!(result.unwrap(), 7); assert_eq!(progress.last().unwrap().0, "verifying"); }
            server.join().unwrap();
        }
        let (url, server) = reply(
            b"HTTP/1.1 200 OK\r\nContent-Length: 7\r\nConnection: close\r\n\r\nMZhello".to_vec(),
        );
        let response = test_client().get(url).send().await.unwrap();
        let state = UpdateState::default();
        state.cancelled.store(true, Ordering::SeqCst);
        assert!(save_download(
            response,
            &mut tempfile::tempfile().unwrap(),
            &state,
            |_, _, _| {}
        )
        .await
        .unwrap_err()
        .contains("取消"));
        server.join().unwrap();
    });
}

#[test]
fn helper_spawn_failure_keeps_the_current_process_alive() {
    let directory = tempfile::tempdir().unwrap();
    fs::write(directory.path().join("helper.exe"), b"not-an-executable").unwrap();
    let prepared = PreparedUpdate {
        directory,
        ticket: Ticket {
            release: Release {
                manifest_signature: None,
                version: "0.0.0.322".into(),
                sha256: "a".repeat(64),
            },
            target: PathBuf::from("C:/fixture/CodeGhost.exe"),
            previous_sha256: "b".repeat(64),
            launcher_pid: 1,
            launcher_created: 1,
        },
        bytes: 10,
    };
    assert_eq!(receipt(&prepared).bytes, 10);
    assert!(wait_helper(prepared).is_err());
}

fn input() -> DownloadInput {
    DownloadInput {
        manifest_signature: None,
        version: "0.0.0.322".into(),
        sha256: "a".repeat(64),
    }
}

fn manifest(sha256: &str) -> serde_json::Value {
    json!({"code":0,"data":{"product":"codeghost","release":{"published":true,"version":"0.0.0.322","sha256":sha256,"channel":"preview","format":"portable-exe","signed":false,"download_url":portable_update::DOWNLOAD_URL}}})
}

fn http_body(bytes: &[u8]) -> Vec<u8> {
    let mut raw = format!(
        "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        bytes.len()
    )
    .into_bytes();
    raw.extend_from_slice(bytes);
    raw
}

#[test]
fn official_manifest_streaming_rejects_http_oversize_json_and_stale_candidates() {
    tauri::async_runtime::block_on(async {
        for (raw, expected) in [
            (
                http_body(manifest(&input().sha256).to_string().as_bytes()),
                true,
            ),
            (
                b"HTTP/1.1 503 Error\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_vec(),
                false,
            ),
            (http_body(&vec![b' '; 65537]), false),
            (http_body(b"not-json"), false),
            (
                http_body(manifest(&"b".repeat(64)).to_string().as_bytes()),
                false,
            ),
        ] {
            let (url, server) = reply(raw);
            assert_eq!(
                official_release(&test_client(), &url, &input())
                    .await
                    .is_ok(),
                expected
            );
            server.join().unwrap();
        }
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        drop(listener);
        let error = official_release(&test_client(), &url, &input())
            .await
            .unwrap_err();
        assert!(error.contains("连接官网失败"), "{error}");
    });
}

#[test]
fn download_orchestration_uses_isolated_directory_verifies_and_cancels_without_replacing() {
    tauri::async_runtime::block_on(async {
        for mode in ["success", "cancel", "hash", "origin", "root"] {
            let directory = tempfile::tempdir().unwrap();
            let target = directory.path().join("原包 中文 空格.exe");
            fs::write(
                &target,
                if mode == "origin" {
                    b"not-exe".as_slice()
                } else {
                    b"MZold".as_slice()
                },
            )
            .unwrap();
            let payload = directory.path().join("fixture-payload.exe");
            fs::write(&payload, b"MZnew").unwrap();
            let hash = portable_update::hash_file(&payload).unwrap();
            let expected = if mode == "hash" { "b".repeat(64) } else { hash };
            let (config_url, config_server) =
                reply(http_body(manifest(&expected).to_string().as_bytes()));
            let root = directory.path().join("updates");
            if mode == "root" {
                fs::write(&root, b"not-directory").unwrap();
            }
            let mut download_server = None;
            let download_url = if mode == "root" {
                "http://127.0.0.1:1".to_owned()
            } else {
                let (url, server) = reply(http_body(b"MZnew"));
                download_server = Some(server);
                url
            };
            let state = UpdateState::default();
            let connection = test_client();
            let context = DownloadContext {
                state: &state,
                root: root.clone(),
                origin: (target.clone(), 1, 1),
                client: &connection,
                config_url: &config_url,
                download_url: &download_url,
            };
            let mut progress = Vec::new();
            let result = download_update(
                context,
                DownloadInput {
                    manifest_signature: None,
                    version: input().version,
                    sha256: expected.clone(),
                },
                |event| {
                    progress.push(event);
                    if mode == "cancel" {
                        state.cancelled.store(true, Ordering::SeqCst);
                    }
                },
            )
            .await;
            assert_eq!(
                result.is_ok(),
                mode == "success",
                "{mode}: {:?}",
                result.as_ref().err()
            );
            assert!(!state.busy.load(Ordering::SeqCst));
            assert_eq!(
                fs::read(&target).unwrap(),
                if mode == "origin" {
                    b"not-exe".as_slice()
                } else {
                    b"MZold".as_slice()
                }
            );
            config_server.join().unwrap();
            if let Some(server) = download_server {
                server.join().unwrap();
            }
            if mode == "success" {
                let receipt = result.unwrap();
                assert_eq!(receipt.sha256, expected);
                assert_eq!(receipt.bytes, 5);
                assert_eq!(progress.last().unwrap()["phase"], "verifying");
                let prepared = state.prepared.lock().unwrap();
                let prepared = prepared.as_ref().unwrap();
                assert_eq!(prepared.ticket.target, target);
                portable_update::verify_file(
                    &prepared.directory.path().join("package.exe"),
                    &receipt.sha256,
                )
                .unwrap();
                assert_eq!(
                    fs::read(prepared.directory.path().join("helper.exe")).unwrap(),
                    b"MZold"
                );
            } else {
                assert!(state.prepared.lock().unwrap().is_none());
                if mode != "root" {
                    assert_eq!(fs::read_dir(&root).unwrap().count(), 0);
                }
            }
        }
    });
}

struct OriginEnvironment {
    launcher: Option<std::ffi::OsString>,
    pid: Option<std::ffi::OsString>,
}

impl OriginEnvironment {
    fn clear() -> Self {
        let saved = Self {
            launcher: std::env::var_os("CODEGHOST_PORTABLE_LAUNCHER"),
            pid: std::env::var_os("CODEGHOST_PORTABLE_LAUNCHER_PID"),
        };
        std::env::remove_var("CODEGHOST_PORTABLE_LAUNCHER");
        std::env::remove_var("CODEGHOST_PORTABLE_LAUNCHER_PID");
        saved
    }
}

impl Drop for OriginEnvironment {
    fn drop(&mut self) {
        for (key, value) in [
            ("CODEGHOST_PORTABLE_LAUNCHER", &self.launcher),
            ("CODEGHOST_PORTABLE_LAUNCHER_PID", &self.pid),
        ] {
            if let Some(value) = value {
                std::env::set_var(key, value);
            } else {
                std::env::remove_var(key);
            }
        }
    }
}

fn prepared_fixture() -> PreparedUpdate {
    let executable = std::env::current_exe().unwrap();
    let directory = tempfile::tempdir_in(executable.parent().unwrap()).unwrap();
    fs::write(
        directory.path().join("helper.exe"),
        b"invalid-helper-fixture",
    )
    .unwrap();
    PreparedUpdate {
        directory,
        ticket: Ticket {
            release: Release {
                manifest_signature: None,
                version: "0.0.0.322".into(),
                sha256: "a".repeat(64),
            },
            target: PathBuf::from("C:/fixture/CodeGhost.exe"),
            previous_sha256: "b".repeat(64),
            launcher_pid: 1,
            launcher_created: 1,
        },
        bytes: 10,
    }
}

#[test]
fn native_commands_bind_origin_and_preserve_prepared_candidate_on_mismatch() {
    let _environment = OriginEnvironment::clear();
    assert!(!codeghost_update_capability().supported);
    let current = std::env::current_exe().unwrap();
    std::env::set_var("CODEGHOST_PORTABLE_LAUNCHER", &current);
    assert!(origin().is_err());
    std::env::set_var("CODEGHOST_PORTABLE_LAUNCHER_PID", "not-pid");
    assert!(origin().is_err());
    std::env::set_var("CODEGHOST_PORTABLE_LAUNCHER_PID", "0");
    assert!(origin().is_err());
    std::env::set_var(
        "CODEGHOST_PORTABLE_LAUNCHER_PID",
        std::process::id().to_string(),
    );
    assert!(codeghost_update_capability().supported);
    assert_eq!(origin().unwrap().0, current);
    let fixture = tempfile::tempdir().unwrap();
    let wrong = fixture.path().join("different.exe");
    fs::write(&wrong, b"MZnot-the-running-process").unwrap();
    std::env::set_var("CODEGHOST_PORTABLE_LAUNCHER", &wrong);
    assert!(!codeghost_update_capability().supported);
    let app = tauri::test::mock_builder()
        .manage(UpdateState::default())
        .invoke_handler(invoke_handler)
        .build(tauri::test::mock_context(tauri::test::noop_assets()))
        .unwrap();
    let window = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .unwrap();
    let request = |command: &str, body| tauri::webview::InvokeRequest {
        cmd: command.into(),
        callback: tauri::ipc::CallbackFn(0),
        error: tauri::ipc::CallbackFn(1),
        url: "http://tauri.localhost".parse().unwrap(),
        body: tauri::ipc::InvokeBody::Json(body),
        headers: Default::default(),
        invoke_key: tauri::test::INVOKE_KEY.into(),
    };
    for (command, body, success) in [
        ("codeghost_update_capability", json!({}), true),
        ("cancel_codeghost_update", json!({}), true),
        (
            "download_codeghost_update",
            json!({"input":{"version":"0.0.0.322","sha256":"a".repeat(64)}}),
            false,
        ),
        (
            "install_codeghost_update",
            json!({"sha256":"a".repeat(64)}),
            false,
        ),
    ] {
        assert_eq!(
            tauri::test::get_ipc_response(&window, request(command, body)).is_ok(),
            success,
            "{command}"
        );
    }
    progress_reporter(app.handle())(
        json!({"sha256":"a".repeat(64),"phase":"verifying","received":10,"total":10}),
    );
    tauri::async_runtime::block_on(async {
        assert!(
            download_codeghost_update(app.handle().clone(), app.state(), input(), None)
                .await
                .is_err()
        );
        std::env::set_var("CODEGHOST_PORTABLE_LAUNCHER", &current);
        let state = app.state::<UpdateState>();
        let lease = state.start().unwrap();
        assert!(
            download_codeghost_update(app.handle().clone(), state.clone(), input(), None)
                .await
                .is_err()
        );
        assert!(
            install_codeghost_update(app.handle().clone(), state.clone(), "a".repeat(64))
                .await
                .is_err()
        );
        cancel_codeghost_update(state.clone()).unwrap();
        assert!(state.cancelled.load(Ordering::SeqCst));
        drop(lease);
        assert!(
            install_codeghost_update(app.handle().clone(), state.clone(), "a".repeat(64))
                .await
                .unwrap_err()
                .contains("先下载")
        );
        *state.prepared.lock().unwrap() = Some(prepared_fixture());
        assert!(
            install_codeghost_update(app.handle().clone(), state.clone(), "b".repeat(64))
                .await
                .unwrap_err()
                .contains("不一致")
        );
        assert!(state.prepared.lock().unwrap().is_some());
        assert!(
            install_codeghost_update(app.handle().clone(), state.clone(), "a".repeat(64))
                .await
                .unwrap_err()
                .contains("无法启动")
        );
        assert!(state.prepared.lock().unwrap().is_none());
        *state.prepared.lock().unwrap() = Some(prepared_fixture());
        cancel_codeghost_update(state.clone()).unwrap();
        assert!(state.prepared.lock().unwrap().is_none());
    });
}

#[test]
fn helper_progress_child_fixture() {
    let Some(root) = std::env::var_os("CODEGHOST_HELPER_PROGRESS_FIXTURE") else {
        return;
    };
    let root = PathBuf::from(root);
    let expected = std::env::var("CODEGHOST_HELPER_PROGRESS_HASH").unwrap();
    let mode = std::env::var("CODEGHOST_HELPER_PROGRESS_MODE").unwrap();
    let mut output = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(root.join("ready"))
        .unwrap();
    for step in 1..=12 {
        use std::io::{Seek, Write};
        let bytes = if mode == "stale" { 1 } else { step };
        let hash = if mode == "wrong" {
            "b".repeat(64)
        } else {
            expected.clone()
        };
        let marker = format!("checking:{hash}:{bytes}");
        output.rewind().unwrap();
        output.write_all(marker.as_bytes()).unwrap();
        output.set_len(marker.len() as u64).unwrap();
        std::thread::sleep(Duration::from_millis(40));
    }
    if mode == "advancing" {
        use std::io::{Seek, Write};
        output.rewind().unwrap();
        output.write_all(expected.as_bytes()).unwrap();
        output.set_len(expected.len() as u64).unwrap();
    }
}

#[test]
fn native_install_reaches_helper_without_dialog_plugin_and_does_not_exit_on_failure() {
    let app = tauri::test::mock_builder().manage(UpdateState::default())
        .build(tauri::test::mock_context(tauri::test::noop_assets())).unwrap();
    let mut prepared = prepared_fixture();
    // 使用小于安装包上限的系统查询命令作为假助手，参数无效时立即退出。
    let helper = prepared.directory.path().join("helper.exe");
    let system = PathBuf::from(std::env::var_os("SystemRoot").unwrap()).join("System32");
    fs::copy(system.join("where.exe"), &helper).unwrap();
    prepared.ticket.previous_sha256 = portable_update::hash_file(&helper).unwrap();
    portable_update::write_ticket(prepared.directory.path(), &prepared.ticket).unwrap();
    *app.state::<UpdateState>().prepared.lock().unwrap() = Some(prepared);
    let result = tauri::async_runtime::block_on(install_codeghost_update(app.handle().clone(), app.state(), "a".repeat(64)));
    assert!(result.unwrap_err().contains("更新助手未就绪"));
    assert!(!app.state::<UpdateState>().busy.load(Ordering::SeqCst));
}

#[test]
fn native_helper_advancing_progress_renews_wait_without_treating_it_as_ready() {
    for mode in ["advancing", "stale", "wrong", "absolute"] {
        let prepared = prepared_fixture();
        let mut command = Command::new(std::env::current_exe().unwrap());
        command
            .args([
                "--exact",
                "app_update::tests::helper_progress_child_fixture",
                "--nocapture",
            ])
            .env(
                "CODEGHOST_HELPER_PROGRESS_FIXTURE",
                prepared.directory.path(),
            )
            .env(
                "CODEGHOST_HELPER_PROGRESS_HASH",
                &prepared.ticket.release.sha256,
            )
            .env("CODEGHOST_HELPER_PROGRESS_MODE", mode)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000);
        }
        let child = command.spawn().unwrap();
        let result = wait_for_ready_limits(
            prepared,
            child,
            Duration::from_millis(200),
            if mode == "absolute" {
                Duration::from_millis(300)
            } else {
                Duration::from_secs(3)
            },
        );
        if mode == "advancing" {
            assert!(result.is_ok());
        } else {
            let (prepared, error) = result.err().unwrap();
            assert!(error.contains("未就绪"));
            assert!(prepared.directory.path().join("cancel").exists());
        }
    }
}

fn listing_child() -> Child {
    Command::new(std::env::current_exe().unwrap())
        .arg("--list")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap()
}

#[test]
fn helper_handshake_requires_expected_hash_and_has_bounded_failure() {
    let prepared = prepared_fixture();
    fs::write(
        prepared.directory.path().join("ready"),
        &prepared.ticket.release.sha256,
    )
    .unwrap();
    assert!(wait_for_ready(prepared, listing_child(), Duration::from_secs(1)).is_ok());
    for timeout in [Duration::ZERO, Duration::from_secs(2)] {
        let prepared = prepared_fixture();
        fs::write(prepared.directory.path().join("ready"), b"wrong-hash").unwrap();
        let (prepared, error) = wait_for_ready(prepared, listing_child(), timeout)
            .err()
            .unwrap();
        assert!(error.contains("未就绪"));
        assert!(prepared.directory.path().join("cancel").exists());
    }
    let prepared = prepared_fixture();
    fs::remove_file(prepared.directory.path().join("helper.exe")).unwrap();
    fs::hard_link(
        std::env::current_exe().unwrap(),
        prepared.directory.path().join("helper.exe"),
    )
    .unwrap();
    assert!(wait_helper(prepared).is_err());
}
