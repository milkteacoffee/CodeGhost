use super::*;
use std::{io::Read, net::TcpListener, sync::Arc, thread};

fn server(responses: Vec<String>) -> (String, thread::JoinHandle<Vec<String>>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let worker = thread::spawn(move || {
        let mut requests = Vec::new();
        for response in responses {
            let started = Instant::now();
            let mut stream = loop {
                if let Ok((stream, _)) = listener.accept() {
                    break stream;
                }
                assert!(
                    started.elapsed() < Duration::from_secs(5),
                    "未收到预期续传请求"
                );
                thread::sleep(Duration::from_millis(5));
            };
            stream.set_nonblocking(false).unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(2)))
                .unwrap();
            let mut request = Vec::new();
            let mut buffer = [0; 2048];
            while !request.ends_with(b"\r\n\r\n") {
                let count = stream.read(&mut buffer).unwrap();
                if count == 0 {
                    break;
                }
                request.extend_from_slice(&buffer[..count]);
            }
            requests.push(String::from_utf8(request).unwrap().to_ascii_lowercase());
            stream.write_all(response.as_bytes()).unwrap();
            stream.flush().unwrap();
            thread::sleep(Duration::from_millis(30));
        }
        requests
    });
    (url, worker)
}

fn full() -> String {
    "HTTP/1.1 200 OK\r\nContent-Length: 7\r\nETag: \"same\"\r\nConnection: close\r\n\r\nMZhello"
        .into()
}
fn partial() -> String {
    "HTTP/1.1 200 OK\r\nContent-Length: 7\r\nETag: \"same\"\r\nConnection: close\r\n\r\nMZ".into()
}
fn range(headers: &str, body: &str) -> String {
    format!("HTTP/1.1 206 Partial Content\r\nETag: \"same\"\r\n{headers}\r\nConnection: close\r\n\r\n{body}")
}
fn connection() -> Client {
    Client::builder()
        .no_proxy()
        .redirect(tauri_plugin_http::reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(2))
        .build()
        .unwrap()
}
fn policy() -> (u32, Duration, Duration) {
    (5, Duration::ZERO, Duration::from_secs(10))
}

#[test]
fn range_parser_rejects_ambiguous_out_of_bound_and_unsatisfied_ranges() {
    assert_eq!(range_bounds("bytes 2-6/7"), Some((2, 6, 7)));
    for value in [
        "bytes */7",
        "bytes 2-1/7",
        "bytes 0-7/7",
        "bytes 0-80000000/80000001",
        "bytes -1-2/3",
        "bytes 0-0/0",
        "items 0-1/2",
        "bytes 0-x/4",
        "bytes 0-1/x",
        "bytes 0-1",
    ] {
        assert!(range_bounds(value).is_none(), "{value}");
    }
}

#[test]
fn unknown_length_and_weak_validator_resume_without_if_range() {
    tauri::async_runtime::block_on(async {
        let first = "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nETag: W/\"same\"\r\nConnection: close\r\n\r\n2\r\nMZ\r\n".into();
        let second = range("Content-Range: bytes 2-6/7\r\nContent-Length: 5", "hello")
            .replace("ETag: \"same\"\r\n", "");
        let (url, worker) = server(vec![first, second]);
        let state = UpdateState::default();
        let client = connection();
        let mut file = tempfile::tempfile().unwrap();
        assert_eq!(
            download_with_policy(
                DownloadSource {
                    client: &client,
                    url: &url,
                    state: &state
                },
                &mut file,
                |_| {},
                policy()
            )
            .await
            .unwrap(),
            7
        );
        file.rewind().unwrap();
        let mut body = String::new();
        file.read_to_string(&mut body).unwrap();
        assert_eq!(body, "MZhello");
        let requests = worker.join().unwrap();
        assert!(requests[1].contains("range: bytes=2-"));
        assert!(!requests[1].contains("if-range:"));
    });
}

#[test]
fn unsolicited_partial_response_and_readonly_destination_fail_closed() {
    tauri::async_runtime::block_on(async {
        for response in [
            range("Content-Range: bytes 0-6/7\r\nContent-Length: 7", "MZhello"),
            full(),
        ] {
            let (url, worker) = server(vec![response]);
            let state = UpdateState::default();
            let client = connection();
            let target = tempfile::NamedTempFile::new().unwrap();
            let mut file = File::open(target.path()).unwrap();
            let error = download_with_policy(
                DownloadSource {
                    client: &client,
                    url: &url,
                    state: &state,
                },
                &mut file,
                |_| {},
                policy(),
            )
            .await
            .unwrap_err();
            assert!(
                error.contains("HTTP 206") || error.contains("磁盘权限"),
                "{error}"
            );
            assert_eq!(worker.join().unwrap().len(), 1);
            assert_eq!(file.metadata().unwrap().len(), 0);
        }
    });
}

#[test]
fn interrupted_body_resumes_at_exact_byte_and_keeps_one_file() {
    tauri::async_runtime::block_on(async {
        let (url, worker) = server(vec![
            partial(),
            range("Content-Range: bytes 2-6/7\r\nContent-Length: 5", "hello"),
        ]);
        let state = UpdateState::default();
        let client = connection();
        let mut file = tempfile::tempfile().unwrap();
        let mut events = Vec::new();
        let bytes = download_with_policy(
            DownloadSource {
                client: &client,
                url: &url,
                state: &state,
            },
            &mut file,
            |event| events.push(event),
            policy(),
        )
        .await
        .unwrap();
        assert_eq!(bytes, 7);
        file.rewind().unwrap();
        let mut body = String::new();
        file.read_to_string(&mut body).unwrap();
        assert_eq!(body, "MZhello");
        let requests = worker.join().unwrap();
        assert_eq!(requests.len(), 2);
        assert!(!requests[0].contains("range:"));
        assert!(requests[1].contains("range: bytes=2-"));
        assert!(requests[1].contains("if-range: \"same\""));
        assert_eq!(
            events
                .iter()
                .filter(|event| event["phase"] == "retrying")
                .count(),
            1
        );
        assert_eq!(events.last().unwrap()["phase"], "verifying");
    });
}

#[test]
fn ignoring_range_restarts_instead_of_appending_a_second_executable() {
    tauri::async_runtime::block_on(async {
        let (url, worker) = server(vec![partial(), full()]);
        let state = UpdateState::default();
        let client = connection();
        let mut file = tempfile::tempfile().unwrap();
        assert_eq!(
            download_with_policy(
                DownloadSource {
                    client: &client,
                    url: &url,
                    state: &state
                },
                &mut file,
                |_| {},
                policy()
            )
            .await
            .unwrap(),
            7
        );
        file.rewind().unwrap();
        let mut body = String::new();
        file.read_to_string(&mut body).unwrap();
        assert_eq!(body, "MZhello");
        worker.join().unwrap();
    });
}

#[test]
fn changed_or_invalid_partial_response_is_not_retried_or_verified() {
    tauri::async_runtime::block_on(async {
        for response in [
            range("Content-Range: bytes 1-5/7\r\nContent-Length: 5", "hello"),
            range("Content-Range: bytes 2-6/8\r\nContent-Length: 5", "hello"),
            range("Content-Range: bytes 2-6/7\r\nContent-Length: 4", "hell"),
            range("Content-Range: invalid\r\nContent-Length: 5", "hello"),
            range("Content-Range: bytes 2-6/7\r\nContent-Length: 5", "hello")
                .replace("\"same\"", "\"changed\""),
            "HTTP/1.1 416 Range Not Satisfiable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                .into(),
        ] {
            let (url, worker) = server(vec![partial(), response]);
            let state = UpdateState::default();
            let client = connection();
            let mut file = tempfile::tempfile().unwrap();
            let mut verified = false;
            let error = download_with_policy(
                DownloadSource {
                    client: &client,
                    url: &url,
                    state: &state,
                },
                &mut file,
                |event| {
                    verified |= event["phase"] == "verifying";
                },
                policy(),
            )
            .await
            .unwrap_err();
            assert!(error.contains("版本"), "{error}");
            assert!(!verified);
            assert_eq!(worker.join().unwrap().len(), 2);
        }
    });
}

#[test]
fn transient_http_retries_are_bounded_but_permissions_and_redirects_fail_closed() {
    tauri::async_runtime::block_on(async {
        let unavailable =
            "HTTP/1.1 503 Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_owned();
        let (url, worker) = server(vec![unavailable.clone(), full()]);
        let state = UpdateState::default();
        let client = connection();
        let mut file = tempfile::tempfile().unwrap();
        assert!(download_with_policy(
            DownloadSource {
                client: &client,
                url: &url,
                state: &state
            },
            &mut file,
            |_| {},
            policy()
        )
        .await
        .is_ok());
        assert_eq!(worker.join().unwrap().len(), 2);
        let (url, worker) = server(vec![unavailable.clone(), unavailable.clone(), unavailable]);
        let error = download_with_policy(
            DownloadSource {
                client: &client,
                url: &url,
                state: &state,
            },
            &mut file,
            |_| {},
            (3, Duration::ZERO, Duration::from_secs(10)),
        )
        .await
        .unwrap_err();
        assert!(error.contains("重连 2 次"));
        assert_eq!(worker.join().unwrap().len(), 3);
        for status in [302, 403, 404] {
            let (url, worker) = server(vec![format!(
                "HTTP/1.1 {status} Refused\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
            )]);
            assert!(download_with_policy(
                DownloadSource {
                    client: &client,
                    url: &url,
                    state: &state
                },
                &mut file,
                |_| {},
                policy()
            )
            .await
            .unwrap_err()
            .contains(&status.to_string()));
            assert_eq!(worker.join().unwrap().len(), 1);
        }
    });
}

#[test]
fn cancellation_interrupts_waiting_headers_body_and_retry_backoff() {
    tauri::async_runtime::block_on(async {
        for stage in ["headers", "body", "backoff"] {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let url = format!("http://{}", listener.local_addr().unwrap());
            let state = Arc::new(UpdateState::default());
            let cancellation = state.clone();
            let worker = thread::spawn(move || {
                let (mut stream, _) = listener.accept().unwrap();
                let mut request = [0; 2048];
                let _ = stream.read(&mut request);
                if stage == "body" {
                    stream
                        .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 7\r\n\r\n")
                        .unwrap();
                }
                if stage == "backoff" {
                    stream.write_all(b"HTTP/1.1 503 Unavailable\r\nContent-Length: 0\r\nRetry-After: 1\r\n\r\n").unwrap();
                }
                thread::sleep(Duration::from_millis(80));
                cancellation.cancel();
                thread::sleep(Duration::from_millis(100));
            });
            let client = connection();
            let mut file = tempfile::tempfile().unwrap();
            let started = Instant::now();
            let error = download_with_policy(
                DownloadSource {
                    client: &client,
                    url: &url,
                    state: &state,
                },
                &mut file,
                |_| {},
                policy(),
            )
            .await
            .unwrap_err();
            assert!(error.contains("取消"), "{stage}: {error}");
            assert!(started.elapsed() < Duration::from_millis(700));
            worker.join().unwrap();
        }
    });
}

#[test]
fn deadline_size_and_encoding_errors_do_not_trigger_more_requests() {
    tauri::async_runtime::block_on(async {
        let state = UpdateState::default();
        let client = connection();
        let mut file = tempfile::tempfile().unwrap();
        assert!(download_with_policy(
            DownloadSource {
                client: &client,
                url: "http://127.0.0.1:1",
                state: &state
            },
            &mut file,
            |_| {},
            (5, Duration::ZERO, Duration::ZERO)
        )
        .await
        .unwrap_err()
        .contains("整体时限"));
        for response in ["HTTP/1.1 200 OK\r\nContent-Length: 80000001\r\nConnection: close\r\n\r\n", "HTTP/1.1 200 OK\r\nContent-Encoding: gzip\r\nContent-Length: 2\r\nConnection: close\r\n\r\nMZ"] {
            let (url, worker) = server(vec![response.into()]);
            assert!(download_with_policy(DownloadSource { client: &client, url: &url, state: &state }, &mut file, |_| {}, policy()).await.is_err()); assert_eq!(worker.join().unwrap().len(), 1);
        }
    });
}
