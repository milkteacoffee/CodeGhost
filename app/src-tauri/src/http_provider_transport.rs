use crate::curl_transport::{
    validate_request, validate_request_id, CurlProviderRequest, CurlProviderResponse,
    CurlStreamEvent,
};
use base64::Engine;
use std::collections::HashMap;
use std::error::Error;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri_plugin_http::reqwest::{redirect::Policy, Client, Method};

const MAX_BODY_BYTES: usize = 24 * 1024 * 1024;
const MAX_RESPONSE_BYTES: usize = 32 * 1024 * 1024;
const MAX_PROVIDER_TIMEOUT_MS: u64 = 900_000;
const MAX_OLLAMA_PULL_TIMEOUT_MS: u64 = 2 * 60 * 60 * 1000;
type Cancellation = Box<dyn Fn() + Send>;

#[derive(Clone, Default)]
pub struct HttpProviderState {
    cancellations: Arc<Mutex<HashMap<String, Cancellation>>>,
}

#[tauri::command]
pub async fn http_provider_stream(
    state: tauri::State<'_, HttpProviderState>,
    request: CurlProviderRequest,
    on_chunk: tauri::ipc::Channel<CurlStreamEvent>,
) -> Result<CurlProviderResponse, String> {
    run_approved_http(state.inner(), request, on_chunk).await
}

#[tauri::command]
pub fn abort_http_provider_fetch(
    state: tauri::State<'_, HttpProviderState>,
    request_id: String,
) -> Result<(), String> {
    validate_request_id(&request_id)?;
    if let Some(cancel) = state
        .cancellations
        .lock()
        .map_err(|_| "HTTP_TRANSPORT: 请求状态不可用")?
        .get(&request_id)
    {
        cancel();
    }
    Ok(())
}

fn request_body(request: &CurlProviderRequest) -> Result<Vec<u8>, String> {
    validate_request(request)?;
    if !["GET", "POST"].contains(&request.method.as_str()) {
        return Err("HTTP_TRANSPORT: 请求方法不支持".into());
    }
    let bytes = if let Some(encoded) = &request.body_base64 {
        if encoded.len() > MAX_BODY_BYTES.div_ceil(3) * 4 {
            return Err("HTTP_TRANSPORT: 上传内容超过大小上限".into());
        }
        if !request.body.is_empty() {
            return Err("HTTP_TRANSPORT: 请求内容重复".into());
        }
        base64::engine::general_purpose::STANDARD
            .decode(encoded)
            .map_err(|_| "HTTP_TRANSPORT: 上传内容编码无效")?
    } else {
        request.body.as_bytes().to_vec()
    };
    if bytes.len() > MAX_BODY_BYTES {
        return Err("HTTP_TRANSPORT: 上传内容超过大小上限".into());
    }
    Ok(bytes)
}

async fn run_approved_http(
    state: &HttpProviderState,
    request: CurlProviderRequest,
    channel: tauri::ipc::Channel<CurlStreamEvent>,
) -> Result<CurlProviderResponse, String> {
    let body = request_body(&request)?;
    let request_id = request.request_id.clone();
    let task = {
        let mut cancellations = state
            .cancellations
            .lock()
            .map_err(|_| "HTTP_TRANSPORT: 请求状态不可用")?;
        if cancellations.len() >= 64 {
            return Err("HTTP_TRANSPORT: 并发请求超过上限".into());
        }
        if cancellations.contains_key(&request_id) {
            return Err("HTTP_TRANSPORT: 请求编号重复".into());
        }
        let task = tauri::async_runtime::spawn(send_approved_http(request, body, channel));
        let abort = task.inner().abort_handle();
        cancellations.insert(request_id.clone(), Box::new(move || abort.abort()));
        task
    };
    let result = task
        .await
        .map_err(|_| "HTTP_TRANSPORT: 请求已取消或中断".to_string());
    state
        .cancellations
        .lock()
        .map_err(|_| "HTTP_TRANSPORT: 请求状态不可用")?
        .remove(&request_id);
    result?
}

fn is_loopback(url: &url::Url) -> bool {
    matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"))
}

fn is_local_ollama_pull(method: &str, url: &url::Url) -> bool {
    method == "POST" && url.scheme() == "http" && is_loopback(url)
        && url.path() == "/api/pull" && url.query().is_none() && url.fragment().is_none()
}

async fn send_approved_http(
    mut request: CurlProviderRequest,
    body: Vec<u8>,
    channel: tauri::ipc::Channel<CurlStreamEvent>,
) -> Result<CurlProviderResponse, String> {
    let url = url::Url::parse(&request.url).map_err(|_| "HTTP_TRANSPORT: 地址无效")?;
    let mut shield=crate::model_broker::inject(&request.method,&request.url,&request.body,&mut request.headers)?;
    if shield.active() && request.body_base64.is_some(){return Err("模型凭据仅允许文本请求".into())}
    let model_pull = is_local_ollama_pull(&request.method, &url);
    let max_timeout_ms = if model_pull { MAX_OLLAMA_PULL_TIMEOUT_MS } else { MAX_PROVIDER_TIMEOUT_MS };
    let mut client = Client::builder()
        .http1_only()
        .cookie_store(false)
        .redirect(Policy::none())
        .connect_timeout(Duration::from_millis(
            request
                .connect_timeout_ms
                .unwrap_or(12_000)
                .clamp(3_000, 60_000),
        ))
        .timeout(Duration::from_millis(
            request.timeout_ms.unwrap_or(MAX_PROVIDER_TIMEOUT_MS).clamp(1_000, max_timeout_ms),
        ));
    if is_loopback(&url) || shield.active() {
        client = client.no_proxy();
        if shield.active() && !is_loopback(&url){client=client.dns_resolver(Arc::new(crate::web_fetch::PublicDns));}
    }
    if model_pull {
        client = client.read_timeout(Duration::from_secs(180));
    }
    let client = client
        .build()
        .map_err(|_| "HTTP_TRANSPORT: 无法建立请求客户端")?;
    let method = Method::from_bytes(request.method.as_bytes())
        .map_err(|_| "HTTP_TRANSPORT: 请求方法无效")?;
    let mut builder = client.request(method, &request.url).body(body);
    for (name, value) in request.headers {
        builder = builder.header(name.as_str(), value);
    }
    let mut response = builder.send().await.map_err(transport_failure)?;
    let status = response.status().as_u16();
    let headers = response
        .headers()
        .iter()
        .filter(|(_,v)| shield.safe(v.as_bytes()))
        .filter_map(|(name, value)| {
            value
                .to_str()
                .ok()
                .map(|value| (name.to_string(), value.to_string()))
        })
        .collect();
    channel
        .send(CurlStreamEvent::Headers { status, headers })
        .map_err(|_| "HTTP_TRANSPORT: 响应接收已关闭")?;
    let mut received = 0usize;
    while let Some(bytes) = response
        .chunk()
        .await
        .map_err(|_| "STREAM_INTERRUPTED: 模型响应接收中断，请检查任务记录后继续")?
    {
        received = received.saturating_add(bytes.len());
        if received > MAX_RESPONSE_BYTES {
            return Err("HTTP_TRANSPORT: 响应超过大小上限".into());
        }
        channel
            .send(CurlStreamEvent::Data {
                bytes: shield.push(&bytes)?,
            })
            .map_err(|_| "HTTP_TRANSPORT: 响应接收已关闭")?;
    }
    let tail=shield.finish();
    if !tail.is_empty(){channel.send(CurlStreamEvent::Data{bytes:tail}).map_err(|_|"响应接收已关闭")?;}
    Ok(CurlProviderResponse {
        status,
        status_text: String::new(),
        body: String::new(),
    })
}

/// 桌面与原生CLI共用固定错误分类，不把底层URL、代理认证或请求头写入错误信息。
pub(crate) fn transport_failure(error: tauri_plugin_http::reqwest::Error) -> String {
    if error.is_timeout() {
        return "TRANSPORT_TIMEOUT: 连接模型服务器超时，请检查地址、网络与代理".into();
    }
    let mut tls = false;
    let mut proxy = false;
    let https = error.url().is_some_and(|url| url.scheme() == "https");
    let mut source = error.source();
    while let Some(cause) = source {
        let detail = cause.to_string().to_ascii_lowercase();
        tls |= [
            "certificate",
            "tls",
            "ssl",
            "handshake",
            "security framework",
            "security-framework",
        ]
        .iter()
        .any(|term| detail.contains(term));
        tls |= https && cause.is::<native_tls::Error>();
        proxy |= detail.contains("proxy") || detail.contains("tunnel");
        source = cause.source();
    }
    if tls {
        "TRANSPORT_TLS: TLS 证书或握手失败，请检查系统时间、证书与中转站 HTTPS 配置".into()
    } else if proxy {
        "TRANSPORT_PROXY: 系统代理连接失败，请检查代理地址、认证与可用性".into()
    } else {
        "TRANSPORT_NETWORK: 无法连接模型服务器，请检查地址、DNS、网络与代理".into()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn long_download_timeout_is_scoped_to_the_loopback_pull_endpoint() {
        for address in ["http://127.0.0.1:11434/api/pull", "http://localhost:4000/api/pull", "http://[::1]:11434/api/pull"] {
            let url = url::Url::parse(address).unwrap();
            assert!(is_local_ollama_pull("POST", &url));
            assert!(!is_local_ollama_pull("GET", &url));
        }
        for address in ["http://relay.example.test/api/pull", "https://localhost/api/pull",
            "http://localhost/api/generate", "http://localhost/api/pull?other=1"] {
            assert!(!is_local_ollama_pull("POST", &url::Url::parse(address).unwrap()));
        }
    }

    fn request() -> CurlProviderRequest {
        CurlProviderRequest {
            insecure_http_origin: Some("http://relay.example.test:8080".into()),
            body_base64: None,
            timeout_ms: None,
            connect_timeout_ms: None,
            request_id: "http_synthetic_1".into(),
            url: "http://relay.example.test:8080/v1/chat/completions".into(),
            method: "POST".into(),
            headers: vec![("Authorization".into(), "Bearer synthetic-key".into())],
            body: "{}".into(),
        }
    }
    #[test]
    fn native_http_stream_preserves_binary_and_refuses_redirects() {
        use std::io::{Read, Write};
        use std::net::TcpListener;
        for status in [200, 302, 401, 429, 503] {
            let server = TcpListener::bind("127.0.0.1:0").unwrap();
            let origin = format!("http://{}", server.local_addr().unwrap());
            let worker = std::thread::spawn(move || {
                let (mut socket, _) = server.accept().unwrap();
                socket
                    .set_read_timeout(Some(Duration::from_secs(5)))
                    .unwrap();
                let mut input = Vec::new();
                loop {
                    let mut buffer = [0u8; 1024];
                    let count = socket.read(&mut buffer).unwrap();
                    if count == 0 {
                        break;
                    }
                    input.extend_from_slice(&buffer[..count]);
                    if input.windows(4).any(|bytes| bytes == b"\r\n\r\n") && input.ends_with(b"{}")
                    {
                        break;
                    }
                }
                assert!(String::from_utf8_lossy(&input).contains("Bearer synthetic-key"));
                write!(socket, "HTTP/1.1 {status} Fixture\r\nContent-Length: 4\r\nContent-Type: application/octet-stream\r\nRetry-After: 17\r\nLocation: http://127.0.0.1:9/forbidden\r\nConnection: close\r\n\r\n").unwrap();
                socket.write_all(&[0, 255, 128, 65]).unwrap();
            });
            let mut config = request();
            config.url = format!("{origin}/v1/images/generations");
            config.insecure_http_origin = Some(origin);
            let events = Arc::new(Mutex::new(Vec::new()));
            let captured = events.clone();
            let channel = tauri::ipc::Channel::new(move |body| {
                if let tauri::ipc::InvokeResponseBody::Json(value) = body {
                    captured
                        .lock()
                        .unwrap()
                        .push(serde_json::from_str::<serde_json::Value>(&value).unwrap());
                }
                Ok(())
            });
            let state = HttpProviderState::default();
            let result =
                tauri::async_runtime::block_on(run_approved_http(&state, config, channel)).unwrap();
            assert_eq!(result.status, status);
            let events = events.lock().unwrap();
            assert_eq!(events[0]["status"], status);
            let bytes: Vec<u8> = events
                .iter()
                .filter(|event| event["kind"] == "data")
                .flat_map(|event| {
                    event["bytes"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .map(|value| value.as_u64().unwrap() as u8)
                })
                .collect();
            assert_eq!(bytes, [0, 255, 128, 65]);
            assert!(state.cancellations.lock().unwrap().is_empty());
            worker.join().unwrap();
        }
    }

    #[test]
    fn http_stream_cancel_closes_peer_and_cleans_request_state() {
        use std::io::{Read, Write};
        use std::net::TcpListener;
        let server = TcpListener::bind("127.0.0.1:0").unwrap();
        let origin = format!("http://{}", server.local_addr().unwrap());
        let (headers_sent, headers_seen) = std::sync::mpsc::channel();
        let worker = std::thread::spawn(move || {
            let (mut socket, _) = server.accept().unwrap();
            socket
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            let mut input = Vec::new();
            while !input.ends_with(b"\r\n\r\n{}") {
                let mut byte = [0u8; 1];
                socket.read_exact(&mut byte).unwrap();
                input.push(byte[0]);
                assert!(input.len() < 8192);
            }
            socket
                .write_all(
                    b"HTTP/1.1 200 OK\r\nContent-Length: 100000\r\nConnection: close\r\n\r\nfirst",
                )
                .unwrap();
            let mut byte = [0u8; 1];
            match socket.read(&mut byte) {
                Ok(0) => (),
                Err(error)
                    if matches!(
                        error.kind(),
                        std::io::ErrorKind::ConnectionReset | std::io::ErrorKind::ConnectionAborted
                    ) =>
                {
                    ()
                }
                other => panic!("取消未关闭本机连接：{other:?}"),
            }
        });
        let channel = tauri::ipc::Channel::new(move |body| {
            if let tauri::ipc::InvokeResponseBody::Json(raw) = body {
                let value: serde_json::Value = serde_json::from_str(&raw).unwrap();
                if value["kind"] == "headers" {
                    headers_sent.send(()).unwrap();
                }
            }
            Ok(())
        });
        let mut config = request();
        config.url = format!("{origin}/v1/chat/completions");
        config.insecure_http_origin = Some(origin);
        let state = HttpProviderState::default();
        let pending_state = state.clone();
        let pending = tauri::async_runtime::spawn(async move {
            run_approved_http(&pending_state, config, channel).await
        });
        headers_seen.recv_timeout(Duration::from_secs(5)).unwrap();
        state
            .cancellations
            .lock()
            .unwrap()
            .get("http_synthetic_1")
            .unwrap()();
        assert!(tauri::async_runtime::block_on(pending).unwrap().is_err());
        assert!(state.cancellations.lock().unwrap().is_empty());
        worker.join().unwrap();
    }

    #[test]
    fn native_model_stream_delivers_sse_before_completion_over_http11() {
        use std::io::{Read, Write};
        use std::net::TcpListener;
        let server = TcpListener::bind("127.0.0.1:0").unwrap();
        let origin = format!("http://{}", server.local_addr().unwrap());
        let (observed, wait_for_chunk) = std::sync::mpsc::channel();
        let first = "data: 思考中\n\n".as_bytes();
        let last = b"data: [DONE]\n\n";
        let worker = std::thread::spawn(move || {
            let (mut socket, _) = server.accept().unwrap();
            socket
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            let mut input = Vec::new();
            while !input.ends_with(b"\r\n\r\n{}") {
                let mut byte = [0u8; 1];
                socket.read_exact(&mut byte).unwrap();
                input.push(byte[0]);
                assert!(input.len() < 8192);
            }
            let input = String::from_utf8(input).unwrap();
            assert!(input.starts_with("POST /v1/chat/completions HTTP/1.1\r\n"));
            assert!(input.contains("Bearer synthetic-key"));
            write!(socket, "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n", first.len() + last.len()).unwrap();
            socket.write_all(&first[..7]).unwrap();
            socket.flush().unwrap();
            wait_for_chunk.recv_timeout(Duration::from_secs(5)).unwrap();
            socket.write_all(&first[7..]).unwrap();
            socket.write_all(last).unwrap();
        });
        let received = Arc::new(Mutex::new(Vec::new()));
        let captured = received.clone();
        let channel = tauri::ipc::Channel::new(move |body| {
            if let tauri::ipc::InvokeResponseBody::Json(raw) = body {
                let event: serde_json::Value = serde_json::from_str(&raw).unwrap();
                if event["kind"] == "data" {
                    let bytes: Vec<u8> = event["bytes"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .map(|value| value.as_u64().unwrap() as u8)
                        .collect();
                    captured.lock().unwrap().extend_from_slice(&bytes);
                    let _ = observed.send(());
                }
            }
            Ok(())
        });
        let mut config = request();
        config.url = format!("{origin}/v1/chat/completions");
        config.insecure_http_origin = Some(origin);
        let state = HttpProviderState::default();
        assert_eq!(
            tauri::async_runtime::block_on(run_approved_http(&state, config, channel))
                .unwrap()
                .status,
            200
        );
        assert_eq!(*received.lock().unwrap(), [first, last].concat());
        assert!(state.cancellations.lock().unwrap().is_empty());
        worker.join().unwrap();
    }

    #[test]
    fn native_model_transport_classifies_real_tls_network_and_timeout_without_secrets() {
        use std::io::{Read, Write};
        use std::net::TcpListener;
        for kind in ["TLS", "NETWORK", "TIMEOUT"] {
            let server = TcpListener::bind("127.0.0.1:0").unwrap();
            let address = server.local_addr().unwrap();
            let worker = if kind == "NETWORK" {
                drop(server);
                None
            } else {
                Some(std::thread::spawn(move || {
                    let (mut socket, _) = server.accept().unwrap();
                    socket
                        .set_read_timeout(Some(Duration::from_secs(5)))
                        .unwrap();
                    let mut input = [0u8; 1024];
                    let _ = socket.read(&mut input).unwrap();
                    if kind == "TLS" {
                        let _ = socket
                            .write_all(b"HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\n\r\n");
                    } else {
                        std::thread::sleep(Duration::from_millis(1300));
                    }
                }))
            };
            let scheme = if kind == "TLS" { "https" } else { "http" };
            let mut config = request();
            config.url =
                format!("{scheme}://{address}/v1/chat/completions?secret=synthetic-private");
            config.insecure_http_origin = Some(format!("http://{address}"));
            config.timeout_ms = Some(if kind == "TIMEOUT" { 1000 } else { 5000 });
            let state = HttpProviderState::default();
            let channel = tauri::ipc::Channel::new(|_| Ok(()));
            let error = tauri::async_runtime::block_on(run_approved_http(&state, config, channel))
                .unwrap_err();
            assert!(
                error.starts_with(&format!("TRANSPORT_{kind}:")),
                "{kind}: {error}"
            );
            assert!(!error.contains("synthetic-private"));
            assert!(!error.contains("synthetic-key"));
            assert!(!error.contains(&address.to_string()));
            assert!(state.cancellations.lock().unwrap().is_empty());
            if let Some(worker) = worker {
                worker.join().unwrap();
            }
        }
    }

    #[test]
    fn http_requires_exact_origin_approval_and_preserves_binary_uploads() {
        assert_eq!(request_body(&request()).unwrap(), b"{}");
        let mut https = request();
        https.url = "https://relay.example.test/v1/messages".into();
        https.insecure_http_origin = None;
        assert_eq!(request_body(&https).unwrap(), b"{}");
        let mut config = request();
        config.insecure_http_origin = None;
        assert!(request_body(&config).is_err());
        for origin in [
            "http://relay.example.test",
            "https://relay.example.test:8080",
            "http://other.example.test:8080",
        ] {
            config.insecure_http_origin = Some(origin.into());
            assert!(request_body(&config).is_err());
        }
        config = request();
        config.body.clear();
        config.body_base64 = Some("AP+AQQ==".into());
        assert_eq!(request_body(&config).unwrap(), vec![0, 255, 128, 65]);
        config.body_base64 = Some("invalid?".into());
        assert!(request_body(&config).is_err());
        config = request();
        config.url = "http://user:secret@relay.example.test:8080/v1".into();
        assert!(request_body(&config).is_err());
    }
}
