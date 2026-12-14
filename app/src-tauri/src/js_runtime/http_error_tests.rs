use std::{io::{Read, Write}, net::TcpListener, time::{Duration, Instant}};

fn failed_fetch(url: &str) -> String {
    let directory = tempfile::tempdir().unwrap();
    let source = format!(r#"(async()=>{{
        try {{ await fetch({url},{{headers:{{Authorization:'Bearer synthetic-private-value'}}}});
            throw new Error('请求意外成功'); }}
        catch(error) {{ return JSON.stringify({{message:error.message}}); }}
    }})()"#, url=serde_json::to_string(url).unwrap());
    let result = tauri::async_runtime::block_on(super::super::evaluate(&source, directory.path())).unwrap();
    result["message"].as_str().unwrap().to_owned()
}

#[test]
fn connection_failure_is_classified_without_disclosing_request_details() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}/synthetic-private-value", listener.local_addr().unwrap());
    drop(listener);
    let message = failed_fetch(&url);
    assert!(message.starts_with("TRANSPORT_NETWORK:"), "{message}");
    assert!(!message.contains("synthetic-private-value") && !message.contains("127.0.0.1"));
}

#[test]
fn tls_handshake_failure_remains_distinguishable_and_keeps_certificate_validation() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("https://{}/?token=synthetic-private-value", listener.local_addr().unwrap());
    listener.set_nonblocking(true).unwrap();
    let server = std::thread::spawn(move || {
        let deadline = Instant::now() + Duration::from_secs(5);
        let mut socket = loop {
            match listener.accept() {
                Ok((socket, _)) => break socket,
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock && Instant::now() < deadline => {
                    std::thread::sleep(Duration::from_millis(5));
                }
                Err(error) => panic!("未收到合成TLS请求：{error}"),
            }
        };
        socket.set_nonblocking(false).unwrap();
        socket.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
        socket.set_write_timeout(Some(Duration::from_secs(2))).unwrap();
        let mut hello = [0; 4096];
        let bytes = socket.read(&mut hello).unwrap();
        assert!(bytes > 0 && hello[0] == 22, "应发送TLS握手，不能降级为HTTP");
        socket.write_all(b"HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").unwrap();
    });
    let message = failed_fetch(&url);
    server.join().unwrap();
    assert!(message.starts_with("TRANSPORT_TLS:"), "{message}");
    assert!(!message.contains("synthetic-private-value") && !message.contains("127.0.0.1"));
}
