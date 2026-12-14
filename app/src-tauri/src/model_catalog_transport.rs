use crate::model_catalog::{parse_model_catalog, ModelCatalogEntry};
use std::error::Error;
use std::time::{Duration, Instant};
use tauri_plugin_http::reqwest::{
    header::{HeaderMap, HeaderName, HeaderValue, ACCEPT, AUTHORIZATION},
    redirect::Policy,
    Client, Response,
};

const CATALOG_TIMEOUT: Duration = Duration::from_secs(20);
const ATTEMPT_TIMEOUT: Duration = Duration::from_secs(8);
const MAX_CATALOG_BYTES: usize = 8 * 1024 * 1024;
const MAX_ATTEMPTS: u32 = 3;

pub fn is_local_catalog_provider(provider_id: &str) -> bool {
    matches!(provider_id, "ollama" | "lmstudio" | "llamacpp" | "vllm" | "local-openai")
}

pub fn validate_catalog_auth(provider_id: &str, api_key: &str, endpoint: &str) -> Result<(), String> {
    let local = is_local_catalog_provider(provider_id);
    let loopback = url::Url::parse(endpoint).ok().is_some_and(|url|
        matches!(url.scheme(), "http" | "https") && url.username().is_empty() && url.password().is_none()
        && url.query().is_none() && url.fragment().is_none()
        && matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]" | "::1")));
    if local && !loopback { return Err("本地直连仅允许本机回环地址".to_string()); }
    if api_key.is_empty() && !(local && loopback) { return Err("API Key 不能为空".to_string()); }
    Ok(())
}

struct CatalogFailure {
    message: String,
    retryable: bool,
}

fn invalid(message: &str) -> CatalogFailure {
    CatalogFailure {
        message: format!("CATALOG_INVALID: {message}"),
        retryable: false,
    }
}

fn http_failure(status: u16) -> CatalogFailure {
    CatalogFailure {
        message: format!("CATALOG_HTTP_{status}: supplier catalog request failed"),
        retryable: matches!(status, 408 | 429 | 500 | 502 | 503 | 504),
    }
}

fn transport_failure(error: tauri_plugin_http::reqwest::Error) -> CatalogFailure {
    if error.is_timeout() {
        return CatalogFailure {
            message: "CATALOG_TIMEOUT: supplier catalog request timed out".into(),
            retryable: true,
        };
    }
    let mut source = error.source();
    while let Some(cause) = source {
        let description = cause.to_string().to_ascii_lowercase();
        if ["certificate", "tls", "ssl"]
            .iter()
            .any(|term| description.contains(term))
        {
            return CatalogFailure {
                message: "CATALOG_TLS: supplier TLS certificate or handshake failed".into(),
                retryable: false,
            };
        }
        source = cause.source();
    }
    CatalogFailure {
        message: "CATALOG_NETWORK: could not receive the supplier catalog".into(),
        retryable: error.is_connect() || error.is_body() || error.is_request(),
    }
}

fn catalog_headers(
    provider_id: &str,
    api_key: &str,
    extra: &[String],
) -> Result<HeaderMap, String> {
    let mut headers = HeaderMap::new();
    headers.insert(ACCEPT, HeaderValue::from_static("application/json"));
    let (name, value) = if provider_id == "anthropic" {
        headers.insert("anthropic-version", HeaderValue::from_static("2023-06-01"));
        (HeaderName::from_static("x-api-key"), api_key.to_owned())
    } else {
        (AUTHORIZATION, format!("Bearer {api_key}"))
    };
    if !api_key.is_empty() {
        headers.insert(name, HeaderValue::from_str(&value)
            .map_err(|_| "CATALOG_INVALID: invalid authentication header".to_string())?);
    }
    for line in extra {
        let (name, value) = line
            .split_once(':')
            .ok_or_else(|| "CATALOG_INVALID: invalid custom header".to_string())?;
        let name = HeaderName::from_bytes(name.trim().as_bytes())
            .map_err(|_| "CATALOG_INVALID: invalid custom header name".to_string())?;
        if [
            "host",
            "content-length",
            "transfer-encoding",
            "connection",
            "proxy-authorization",
        ]
        .contains(&name.as_str())
        {
            return Err("CATALOG_INVALID: unsupported transport header".into());
        }
        let value = HeaderValue::from_str(value.trim())
            .map_err(|_| "CATALOG_INVALID: invalid custom header value".to_string())?;
        headers.insert(name, value);
    }
    Ok(headers)
}

async fn read_catalog(
    mut response: Response,
    max_bytes: usize,
) -> Result<Vec<ModelCatalogEntry>, CatalogFailure> {
    if !response.status().is_success() {
        return Err(http_failure(response.status().as_u16()));
    }
    if response
        .content_length()
        .is_some_and(|size| size > max_bytes as u64)
    {
        return Err(invalid("model directory exceeds the response limit"));
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(transport_failure)? {
        if chunk.len() > max_bytes.saturating_sub(bytes.len()) {
            return Err(invalid("model directory exceeds the response limit"));
        }
        bytes.extend_from_slice(&chunk);
    }
    let body =
        serde_json::from_slice(&bytes).map_err(|_| invalid("response was not valid JSON"))?;
    parse_model_catalog(&body).map_err(|message| CatalogFailure {
        message,
        retryable: false,
    })
}

async fn request_catalog(
    client: &Client,
    endpoint: &str,
    headers: HeaderMap,
    timeout: Duration,
    max_bytes: usize,
) -> Result<Vec<ModelCatalogEntry>, String> {
    let started = Instant::now();
    let mut last = "CATALOG_TIMEOUT: supplier catalog request timed out".to_owned();
    for attempt in 0..MAX_ATTEMPTS {
        let Some(remaining) = timeout
            .checked_sub(started.elapsed())
            .filter(|remaining| !remaining.is_zero())
        else {
            break;
        };
        let result = match client
            .get(endpoint)
            .headers(headers.clone())
            .timeout(remaining.min(ATTEMPT_TIMEOUT))
            .send()
            .await
        {
            Ok(response) => read_catalog(response, max_bytes).await,
            Err(error) => Err(transport_failure(error)),
        };
        match result {
            Ok(entries) => return Ok(entries),
            Err(failure) => {
                last = failure.message;
                if !failure.retryable || attempt + 1 == MAX_ATTEMPTS {
                    break;
                }
            }
        }
        let delay = Duration::from_millis(150 * u64::from(attempt + 1));
        if started.elapsed().saturating_add(delay) >= timeout {
            break;
        }
        tauri::async_runtime::spawn_blocking(move || std::thread::sleep(delay))
            .await
            .map_err(|_| "CATALOG_ACCESS: catalog retry unavailable".to_string())?;
    }
    Err(last)
}

pub async fn fetch_model_catalog(
    provider_id: &str,
    api_key: &str,
    endpoint: &str,
    extra: &[String],
) -> Result<Vec<ModelCatalogEntry>, String> {
    let headers = catalog_headers(provider_id, api_key, extra)?;
    let client = Client::builder()
        .redirect(Policy::none())
        .http1_only()
        .connect_timeout(Duration::from_secs(5))
        .timeout(CATALOG_TIMEOUT)
        .build()
        .map_err(|_| "CATALOG_ACCESS: native catalog transport unavailable".to_string())?;
    request_catalog(
        &client,
        endpoint,
        headers,
        CATALOG_TIMEOUT,
        MAX_CATALOG_BYTES,
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::thread::{self, JoinHandle};

    struct Reply {
        status: u16,
        body: String,
        delay: Duration,
        headers: String,
        content_length: bool,
    }

    fn reply(status: u16, body: &str) -> Reply {
        Reply {
            status,
            body: body.into(),
            delay: Duration::ZERO,
            headers: String::new(),
            content_length: true,
        }
    }

    fn fixture(replies: Vec<Reply>) -> (String, JoinHandle<Vec<String>>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let endpoint = format!("http://{}/v1/models", listener.local_addr().unwrap());
        let worker = thread::spawn(move || {
            let mut requests = Vec::new();
            let deadline = Instant::now() + Duration::from_secs(5);
            for reply in replies {
                let mut stream = loop {
                    match listener.accept() {
                        Ok((stream, _)) => break stream,
                        Err(error)
                            if error.kind() == std::io::ErrorKind::WouldBlock
                                && Instant::now() < deadline =>
                        {
                            thread::sleep(Duration::from_millis(2))
                        }
                        Err(error) => panic!("fixture accept: {error}"),
                    }
                };
                stream.set_nonblocking(false).unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_secs(1)))
                    .unwrap();
                let mut request = Vec::new();
                let mut buffer = [0; 1024];
                while !request.windows(4).any(|part| part == b"\r\n\r\n") && request.len() < 32_768
                {
                    let size = stream.read(&mut buffer).unwrap();
                    assert_ne!(size, 0);
                    request.extend_from_slice(&buffer[..size]);
                }
                requests.push(String::from_utf8(request).unwrap());
                thread::sleep(reply.delay);
                let length = if reply.content_length {
                    format!("Content-Length: {}\r\n", reply.body.len())
                } else {
                    String::new()
                };
                let response = format!(
                    "HTTP/1.1 {} Fixture\r\n{length}{}Connection: close\r\n\r\n{}",
                    reply.status, reply.headers, reply.body
                );
                let _ = stream.write_all(response.as_bytes());
            }
            requests
        });
        (endpoint, worker)
    }

    fn request(
        endpoint: &str,
        timeout: Duration,
        limit: usize,
    ) -> Result<Vec<ModelCatalogEntry>, String> {
        tauri::async_runtime::block_on(async {
            let client = Client::builder()
                .redirect(Policy::none())
                .http1_only()
                .no_proxy()
                .build()
                .unwrap();
            request_catalog(
                &client,
                endpoint,
                catalog_headers("custom", "synthetic-test-key", &[]).unwrap(),
                timeout,
                limit,
            )
            .await
        })
    }

    #[test]
    fn native_http_directory_preserves_models_capabilities_and_authentication() {
        let (endpoint, worker) = fixture(vec![reply(
            200,
            r#"{"data":[{"id":"native-text","output_modalities":["text"]},{"id":"native-image","output_modalities":["image"]}]}"#,
        )]);
        let entries = request(&endpoint, Duration::from_secs(2), MAX_CATALOG_BYTES).unwrap();
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0].id, "native-text");
        assert_eq!(entries[1].capabilities["outputType"], "image");
        let requests = worker.join().unwrap();
        assert_eq!(requests.len(), 1);
        assert!(requests[0].starts_with("GET /v1/models HTTP/1.1\r\n"));
        assert!(requests[0]
            .to_ascii_lowercase()
            .contains("authorization: bearer synthetic-test-key\r\n"));
    }

    #[test]
    fn transient_http_failure_recovers_with_same_native_request() {
        let (endpoint, worker) = fixture(vec![
            reply(503, "private upstream detail"),
            reply(200, r#"{"data":[{"id":"recovered"}]}"#),
        ]);
        assert_eq!(
            request(&endpoint, Duration::from_secs(2), MAX_CATALOG_BYTES).unwrap()[0].id,
            "recovered"
        );
        assert_eq!(worker.join().unwrap().len(), 2);
    }

    #[test]
    fn persistent_transient_failure_stops_at_three_attempts_without_private_details() {
        let (endpoint, worker) =
            fixture((0..3).map(|_| reply(502, "private-key-and-host")).collect());
        assert_eq!(
            request(&endpoint, Duration::from_secs(2), MAX_CATALOG_BYTES)
                .err()
                .unwrap(),
            "CATALOG_HTTP_502: supplier catalog request failed"
        );
        assert_eq!(worker.join().unwrap().len(), 3);
    }

    #[test]
    fn rejected_credentials_or_missing_route_are_not_retried_or_echoed() {
        for status in [401, 403, 404] {
            let (endpoint, worker) = fixture(vec![reply(
                status,
                "synthetic-test-key private upstream body",
            )]);
            assert_eq!(
                request(&endpoint, Duration::from_secs(2), MAX_CATALOG_BYTES)
                    .err()
                    .unwrap(),
                format!("CATALOG_HTTP_{status}: supplier catalog request failed")
            );
            assert_eq!(worker.join().unwrap().len(), 1);
        }
    }

    #[test]
    fn redirects_do_not_forward_credentials() {
        let target = TcpListener::bind("127.0.0.1:0").unwrap();
        target.set_nonblocking(true).unwrap();
        let mut redirect = reply(302, "");
        redirect.headers = format!(
            "Location: http://{}/capture\r\n",
            target.local_addr().unwrap()
        );
        let (endpoint, worker) = fixture(vec![redirect]);
        assert!(
            request(&endpoint, Duration::from_secs(2), MAX_CATALOG_BYTES)
                .err()
                .unwrap()
                .starts_with("CATALOG_HTTP_302:")
        );
        assert_eq!(worker.join().unwrap().len(), 1);
        assert_eq!(
            target.accept().err().unwrap().kind(),
            std::io::ErrorKind::WouldBlock
        );
    }

    #[test]
    fn invalid_empty_and_oversized_catalogs_have_bounded_safe_failures() {
        for (body, expected) in [
            ("<html>private upstream error</html>", "CATALOG_INVALID:"),
            (r#"{"data":[]}"#, "CATALOG_EMPTY:"),
        ] {
            let (endpoint, worker) = fixture(vec![reply(200, body)]);
            let error = request(&endpoint, Duration::from_secs(2), MAX_CATALOG_BYTES)
                .err()
                .unwrap();
            assert!(error.starts_with(expected));
            assert!(!error.contains("private"));
            assert_eq!(worker.join().unwrap().len(), 1);
        }
        for content_length in [true, false] {
            let mut oversized = reply(200, &"x".repeat(2048));
            oversized.content_length = content_length;
            let (endpoint, worker) = fixture(vec![oversized]);
            assert_eq!(
                request(&endpoint, Duration::from_secs(2), 1024)
                    .err()
                    .unwrap(),
                "CATALOG_INVALID: model directory exceeds the response limit"
            );
            assert_eq!(worker.join().unwrap().len(), 1);
        }
    }

    #[test]
    fn deadline_limits_slow_supplier_and_retry_wait() {
        let mut slow = reply(200, r#"{"data":[{"id":"late"}]}"#);
        slow.delay = Duration::from_millis(180);
        let (endpoint, worker) = fixture(vec![slow]);
        let started = Instant::now();
        assert!(
            request(&endpoint, Duration::from_millis(50), MAX_CATALOG_BYTES)
                .err()
                .unwrap()
                .starts_with("CATALOG_TIMEOUT:")
        );
        assert!(started.elapsed() < Duration::from_secs(1));
        assert_eq!(worker.join().unwrap().len(), 1);
    }

    #[test]
    fn custom_headers_and_anthropic_auth_are_preserved_with_safe_validation() {
        let headers = catalog_headers(
            "anthropic",
            "synthetic-key",
            &[
                "x-tenant: group-a".into(),
                "anthropic-version: 2023-06-01".into(),
            ],
        )
        .unwrap();
        assert_eq!(headers["x-api-key"], "synthetic-key");
        assert_eq!(headers["x-tenant"], "group-a");
        assert_eq!(headers["anthropic-version"], "2023-06-01");
        assert!(!headers.contains_key(AUTHORIZATION));
        for extra in [
            "x-test: secret\r\nx-other: injected",
            "Host: unapproved.example",
            "malformed-secret",
            "Content-Length: 99",
        ] {
            let error = catalog_headers("custom", "synthetic-key", &[extra.into()])
                .err()
                .unwrap();
            assert!(error.starts_with("CATALOG_INVALID:"));
            assert!(!error.contains("secret"));
            assert!(!error.contains("unapproved"));
        }
        assert!(catalog_headers("custom", "secret\nvalue", &[]).is_err());
    }

    #[test]
    fn keyless_local_catalogs_never_fabricate_auth_or_allow_remote_hosts() {
        for provider in ["ollama", "lmstudio", "llamacpp", "vllm", "local-openai"] {
            assert!(is_local_catalog_provider(provider));
            for endpoint in ["http://127.0.0.1:1234/v1/models", "https://localhost/v1/models", "http://[::1]:8080/v1/models"] {
                assert!(validate_catalog_auth(provider, "", endpoint).is_ok());
            }
            assert!(!catalog_headers(provider, "", &[]).unwrap().contains_key(AUTHORIZATION));
            for endpoint in ["invalid", "file:///models", "https://remote.test/models", "http://user@localhost/models", "http://localhost/models?secret=x", "http://localhost/models#fragment"] {
                assert!(validate_catalog_auth(provider, "synthetic-key", endpoint).is_err());
            }
        }
        assert!(validate_catalog_auth("deepseek", "", "https://api.deepseek.com/models").is_err());
        assert!(!is_local_catalog_provider("deepseek"));
        assert!(validate_catalog_auth("custom", "synthetic-key", "https://relay.test/models").is_ok());
        assert_eq!(catalog_headers("lmstudio", "synthetic-key", &[]).unwrap()[AUTHORIZATION], "Bearer synthetic-key");
    }
}
