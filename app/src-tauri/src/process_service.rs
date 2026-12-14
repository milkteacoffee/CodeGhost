use std::time::{Duration, Instant};
use serde::Serialize;
use tauri_plugin_http::reqwest::{self, redirect::Policy, Url};
use crate::processes::{checked_process_running, ProcessState};

const BODY_LIMIT: usize = 8192;

#[derive(Debug, Serialize)]
pub struct ServiceCheck {
    pub process_id: String,
    pub pid: u32,
    pub url: String,
    pub ready: bool,
    pub http_status: Option<u16>,
    pub elapsed_ms: u128,
    pub body_preview: String,
    pub body_truncated: bool,
    pub error: String,
}

fn local_url(raw: &str) -> Result<Url, String> {
    if raw.len() > 8192 || raw.chars().any(|value| value.is_control() || value.is_whitespace()) {
        return Err("服务检测地址过长或包含空白/控制字符".into());
    }
    let mut url = Url::parse(raw).map_err(|_| "服务检测地址格式不正确")?;
    if !matches!(url.scheme(), "http" | "https") || !url.username().is_empty() || url.password().is_some()
        || !matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"))
        || url.port_or_known_default().is_none_or(|port| port == 0) {
        return Err("服务检测仅允许不带账号密码的本机回环 HTTP/HTTPS 地址".into());
    }
    url.set_fragment(None);
    Ok(url)
}

pub(crate) async fn probe(state: &ProcessState, process_id: &str, pid: u32, raw: &str, timeout: Duration) -> Result<ServiceCheck, String> {
    let url = local_url(raw)?;
    checked_process_running(state, process_id, pid)?;
    let started = Instant::now();
    let mut check = ServiceCheck { process_id: process_id.into(), pid, url: url.to_string(), ready: false,
        http_status: None, elapsed_ms: 0, body_preview: String::new(), body_truncated: false, error: String::new() };
    let result = request(url, timeout).await;
    checked_process_running(state, process_id, pid)?;
    match result {
        Ok((status, body, truncated)) => {
            check.ready = (200..300).contains(&status);
            check.http_status = Some(status);
            check.body_preview = body;
            check.body_truncated = truncated;
            if !check.ready { check.error = format!("HTTP {status}，服务尚未返回成功响应；不跟随重定向"); }
        }
        Err(error) => { check.error = error; }
    }
    check.elapsed_ms = started.elapsed().as_millis();
    Ok(check)
}

async fn request(url: Url, timeout: Duration) -> Result<(u16, String, bool), String> {
    let mut builder = reqwest::Client::builder().no_proxy().cookie_store(false).redirect(Policy::none()).timeout(timeout);
    if url.host_str() == Some("localhost") {
        builder = builder.resolve("localhost", ([127, 0, 0, 1], url.port_or_known_default().unwrap()).into());
    }
    let client = builder.build().map_err(request_error)?;
    let mut response = client.get(url).header("Accept", "text/html, application/json, text/plain;q=0.9").send().await.map_err(request_error)?;
    let status = response.status().as_u16();
    let media = response.headers().get("content-type").and_then(|value| value.to_str().ok()).unwrap_or("").to_lowercase();
    if !(media.starts_with("text/") || media.starts_with("application/json") || media.contains("+json")) {
        return Ok((status, String::new(), false));
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(request_error)? {
        let available = BODY_LIMIT + 1 - bytes.len();
        bytes.extend_from_slice(&chunk[..chunk.len().min(available)]);
        if bytes.len() > BODY_LIMIT { break; }
    }
    let truncated = bytes.len() > BODY_LIMIT;
    bytes.truncate(BODY_LIMIT);
    Ok((status, String::from_utf8_lossy(&bytes).to_string(), truncated))
}

fn request_error(error: reqwest::Error) -> String {
    if error.is_timeout() { "本机服务检测超时，请检查日志后重试".into() }
    else { "本机服务连接或读取失败，请确认监听地址、证书与日志后重试".into() }
}

#[tauri::command]
pub async fn check_process_service(state: tauri::State<'_, ProcessState>, commands: tauri::State<'_, crate::command_cancellation::CommandState>,
    process_id: String, pid: u32, url: String, request_id: String) -> Result<ServiceCheck, String> {
    let ticket = commands.register(Some(request_id))?;
    ticket.run(probe(&state, &process_id, pid, &url, Duration::from_secs(5))).await?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_service_urls_are_bounded_and_loopback_only() {
        for raw in ["http://127.0.0.1:3000/health", "http://localhost:80/", "https://[::1]:443/"] {
            assert!(local_url(raw).is_ok(), "{raw}");
        }
        for raw in ["file:///tmp/a", "http://example.com/", "http://192.168.1.1/", "http://0.0.0.0:3000/",
            "http://user:pass@localhost/", "http://localhost:0/", "http://tauri.localhost/", "http://localhost./", "bad", "http://localhost/\n"] {
            assert!(local_url(raw).is_err(), "{raw}");
        }
        assert!(local_url(&format!("http://localhost/{}", "a".repeat(8200))).is_err());
        assert_eq!(local_url("http://localhost:3000/a#b").unwrap().as_str(), "http://localhost:3000/a");
    }
}
