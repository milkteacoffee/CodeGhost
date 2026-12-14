use crate::process_command::background_command;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::process::{Child, Stdio};
use std::sync::{Arc, Mutex};

const MAX_REQUEST_BODY_BYTES: usize = 24 * 1024 * 1024;
const MAX_RESPONSE_BODY_BYTES: usize = 32 * 1024 * 1024;

#[derive(Clone, Default)]
pub struct CurlRequestState {
    children: Arc<Mutex<HashMap<String, Arc<Mutex<Child>>>>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CurlProviderRequest {
    #[serde(default)]
    pub insecure_http_origin: Option<String>,
    #[serde(default)]
    pub body_base64: Option<String>,
    #[serde(default)]
    pub timeout_ms: Option<u64>,
    #[serde(default)]
    pub connect_timeout_ms: Option<u64>,
    pub request_id: String,
    pub url: String,
    pub method: String,
    pub headers: Vec<(String, String)>,
    pub body: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CurlProviderResponse {
    pub status: u16,
    pub status_text: String,
    pub body: String,
}

#[derive(Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum CurlStreamEvent {
    Headers { status: u16, headers: Vec<(String, String)> },
    Data { bytes: Vec<u8> },
}

#[tauri::command]
pub async fn curl_provider_fetch(
    state: tauri::State<'_, CurlRequestState>,
    request: CurlProviderRequest,
) -> Result<CurlProviderResponse, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || run_curl_request(&state, request, None))
        .await
        .map_err(|_| "CURL_TRANSPORT: local compatibility request did not complete".to_string())?
}

#[tauri::command]
pub async fn curl_provider_stream(
    state: tauri::State<'_, CurlRequestState>,
    request: CurlProviderRequest,
    on_chunk: tauri::ipc::Channel<CurlStreamEvent>,
) -> Result<CurlProviderResponse, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || run_curl_request(&state, request, Some(on_chunk)))
        .await
        .map_err(|_| "CURL_TRANSPORT: local compatibility request did not complete".to_string())?
}

#[tauri::command]
pub fn abort_curl_provider_fetch(
    state: tauri::State<'_, CurlRequestState>,
    request_id: String,
) -> Result<(), String> {
    validate_request_id(&request_id)?;
    let child = state
        .children
        .lock()
        .map_err(|_| "CURL_TRANSPORT: request state is unavailable".to_string())?
        .get(&request_id)
        .cloned();
    if let Some(child) = child {
        let _ = child
            .lock()
            .map_err(|_| "CURL_TRANSPORT: request process is unavailable".to_string())?
            .kill();
    }
    Ok(())
}

fn run_curl_request(
    state: &CurlRequestState,
    request: CurlProviderRequest,
    on_chunk: Option<tauri::ipc::Channel<CurlStreamEvent>>,
) -> Result<CurlProviderResponse, String> {
    validate_request(&request)?;
    let streaming = on_chunk.is_some();
    let marker = format!("__CODEGHOST_HTTP_STATUS_{}__", request.request_id);
    let mut config = curl_config(&request, &marker)?;
    if on_chunk.is_some() { config.push_str("include\nsuppress-connect-headers\n"); }

    let program = curl_program()?;
    let connect_timeout = format!("{:.3}", request.connect_timeout_ms.unwrap_or(12_000).clamp(3_000, 60_000) as f64 / 1000.0);

    let mut child = background_command(program)
        .args([
            "--config",
            "-",
            "--silent",
            "--show-error",
            "--no-buffer",
            "--http1.1",
            "--connect-timeout",
            &connect_timeout,
            "--max-time",
            "900",
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|_| "CURL_TRANSPORT: Windows curl.exe is unavailable".to_string())?;

    let mut stdin = child
        .stdin
        .take()
        .ok_or_else(|| "CURL_TRANSPORT: failed to start local compatibility request".to_string())?;
    stdin
        .write_all(config.as_bytes())
        .map_err(|_| "CURL_TRANSPORT: failed to prepare local compatibility request".to_string())?;
    drop(stdin);

    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "CURL_TRANSPORT: failed to read local compatibility response".to_string())?;
    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| "CURL_TRANSPORT: failed to read local compatibility response".to_string())?;
    let child = Arc::new(Mutex::new(child));
    state
        .children
        .lock()
        .map_err(|_| "CURL_TRANSPORT: request state is unavailable".to_string())?
        .insert(request.request_id.clone(), child.clone());

    let reader_child = child.clone();
    let stdout_task = std::thread::spawn(move || {
        let result = if let Some(channel) = on_chunk { read_streaming(stdout, channel) }
        else { read_limited(stdout, MAX_RESPONSE_BODY_BYTES) };
        if result.is_err() { if let Ok(mut child) = reader_child.lock() { let _ = child.kill(); } }
        result
    });
    let stderr_task = std::thread::spawn(move || read_limited(stderr, 8 * 1024));
    let exit_status = loop {
        let status = child
            .lock()
            .map_err(|_| "CURL_TRANSPORT: request process is unavailable".to_string())?
            .try_wait()
            .map_err(|_| "CURL_TRANSPORT: local compatibility request failed".to_string())?;
        if let Some(status) = status {
            break status;
        }
        std::thread::sleep(std::time::Duration::from_millis(20));
    };
    let stdout_result = stdout_task.join();
    let _stderr = stderr_task.join();
    state
        .children
        .lock()
        .map_err(|_| "CURL_TRANSPORT: request state is unavailable".to_string())?
        .remove(&request.request_id);
    let stdout = stdout_result.map_err(|_| "CURL_TRANSPORT: failed to read local compatibility response".to_string())??;

    if !exit_status.success() {
        return Err("CURL_TRANSPORT: local compatibility request failed".to_string());
    }

    let output = String::from_utf8(stdout)
        .map_err(|_| "CURL_TRANSPORT: provider response was not valid UTF-8".to_string())?;
    let marker_index = output
        .rfind(&marker)
        .ok_or_else(|| "CURL_TRANSPORT: provider did not return an HTTP status".to_string())?;
    let status = output[marker_index + marker.len()..]
        .trim()
        .parse::<u16>()
        .ok()
        .filter(|status| (100..=599).contains(status))
        .ok_or_else(|| "CURL_TRANSPORT: provider returned an invalid HTTP status".to_string())?;

    Ok(CurlProviderResponse {
        status,
        status_text: String::new(),
        body: if streaming { String::new() } else { output[..marker_index].to_string() },
    })
}

#[cfg(target_os = "windows")]
fn curl_program() -> Result<std::path::PathBuf, String> {
    let system_root = std::env::var_os("SystemRoot")
        .ok_or_else(|| "CURL_TRANSPORT: Windows system directory is unavailable".to_string())?;
    let executable = std::path::PathBuf::from(system_root)
        .join("System32")
        .join("curl.exe");
    if !executable.is_file() {
        return Err("CURL_TRANSPORT: Windows curl.exe is unavailable".to_string());
    }
    Ok(executable)
}

#[cfg(not(target_os = "windows"))]
fn curl_program() -> Result<std::path::PathBuf, String> {
    Ok(std::path::PathBuf::from("curl"))
}

fn read_limited(mut reader: impl Read, limit: usize) -> Result<Vec<u8>, String> {
    let mut output = Vec::new();
    reader
        .by_ref()
        .take((limit + 1) as u64)
        .read_to_end(&mut output)
        .map_err(|_| "CURL_TRANSPORT: failed to read local compatibility response".to_string())?;
    if output.len() > limit {
        return Err("CURL_TRANSPORT: provider response exceeded the safety limit".to_string());
    }
    Ok(output)
}

fn read_streaming(reader: impl Read, channel: tauri::ipc::Channel<CurlStreamEvent>) -> Result<Vec<u8>, String> {
    let mut reader = BufReader::new(reader);
    let mut header_bytes = 0;
    loop {
        let mut line = String::new();
        reader.read_line(&mut line).map_err(|_| "CURL_TRANSPORT: invalid HTTP headers")?;
        header_bytes += line.len();
        let status = line.split_whitespace().nth(1).and_then(|value| value.parse::<u16>().ok())
            .filter(|status| (100..=599).contains(status)).ok_or("CURL_TRANSPORT: missing HTTP status")?;
        let mut headers = Vec::new();
        loop {
            line.clear();
            if reader.read_line(&mut line).map_err(|_| "CURL_TRANSPORT: invalid HTTP headers")? == 0 { return Err("CURL_TRANSPORT: incomplete HTTP headers".into()); }
            header_bytes += line.len();
            if header_bytes > 65536 { return Err("CURL_TRANSPORT: HTTP headers too large".into()); }
            if line.trim().is_empty() { break; }
            if let Some((name, value)) = line.split_once(':') {
                if name.eq_ignore_ascii_case("retry-after") || name.eq_ignore_ascii_case("content-type") {
                    headers.push((name.trim().to_string(), value.trim().to_string()));
                }
            }
        }
        if status < 200 { continue; }
        channel.send(CurlStreamEvent::Headers { status, headers }).map_err(|_| "CURL_TRANSPORT: stream receiver closed")?;
        break;
    }
    let mut output = Vec::new();
    let mut chunk = [0_u8; 8192];
    loop {
        let count = reader.read(&mut chunk).map_err(|_| "CURL_TRANSPORT: response interrupted")?;
        if count == 0 { break; }
        if output.len() + count > MAX_RESPONSE_BODY_BYTES { return Err("CURL_TRANSPORT: provider response exceeded the safety limit".into()); }
        output.extend_from_slice(&chunk[..count]);
        channel.send(CurlStreamEvent::Data { bytes: chunk[..count].to_vec() }).map_err(|_| "CURL_TRANSPORT: stream receiver closed")?;
    }
    Ok(output)
}

fn curl_config(request: &CurlProviderRequest, marker: &str) -> Result<String, String> {
    let mut config = String::new();
    config.push_str(&format!("url = {}\n", curl_config_value(&request.url)?));
    config.push_str(&format!("request = {}\n", curl_config_value(&request.method)?));
    config.push_str("header = \"Expect:\"\n");
    for (name, value) in &request.headers {
        config.push_str(&format!(
            "header = {}\n",
            curl_config_value(&format!("{name}: {value}"))?
        ));
    }
    config.push_str(&format!(
        "data-raw = {}\n",
        curl_config_value(&request.body)?
    ));
    config.push_str(&format!(
        "write-out = {}\n",
        curl_config_value(&format!("{marker}%{{http_code}}"))?
    ));
    Ok(config)
}

fn curl_config_value(value: &str) -> Result<String, String> {
    if value.contains(['\r', '\n']) {
        return Err("CURL_TRANSPORT: request values cannot contain line breaks".to_string());
    }
    Ok(format!(
        "\"{}\"",
        value.replace('\\', "\\\\").replace('"', "\\\"")
    ))
}

pub(crate) fn validate_request(request: &CurlProviderRequest) -> Result<(), String> {
    validate_request_id(&request.request_id)?;
    if request.body.len() > MAX_REQUEST_BODY_BYTES {
        return Err("CURL_TRANSPORT: request body exceeded the safety limit".to_string());
    }
    if request.method.is_empty()
        || request.method.len() > 12
        || !request.method.bytes().all(|byte| byte.is_ascii_uppercase())
    {
        return Err("CURL_TRANSPORT: invalid request method".to_string());
    }
    let url = url::Url::parse(&request.url)
        .map_err(|_| "CURL_TRANSPORT: invalid provider URL".to_string())?;
    let allowed_http = url.scheme() == "http"
        && request.insecure_http_origin.as_deref() == Some(url.origin().ascii_serialization().as_str());
    if (url.scheme() != "https" && !allowed_http) || !url.username().is_empty() || url.password().is_some() {
        return Err("CURL_TRANSPORT: provider URL requires HTTPS or explicitly approved HTTP without embedded credentials".to_string());
    }
    if request.headers.len() > 64 {
        return Err("CURL_TRANSPORT: too many request headers".to_string());
    }
    for (name, value) in &request.headers {
        if name.is_empty()
            || name.len() > 256
            || value.len() > 16 * 1024
            || name.contains(['\r', '\n', ':'])
            || value.contains(['\r', '\n'])
        {
            return Err("CURL_TRANSPORT: invalid request header".to_string());
        }
    }
    Ok(())
}

pub(crate) fn validate_request_id(value: &str) -> Result<(), String> {
    if value.is_empty()
        || value.len() > 128
        || !value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
    {
        return Err("CURL_TRANSPORT: invalid request identifier".to_string());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{curl_config_value, validate_request, CurlProviderRequest};

    fn request() -> CurlProviderRequest {
        CurlProviderRequest {
            insecure_http_origin: None,
            body_base64: None,
            timeout_ms: None,
            connect_timeout_ms: None,
            request_id: "curl_test_1".to_string(),
            url: "https://example.com/v1/chat/completions".to_string(),
            method: "POST".to_string(),
            headers: vec![("Authorization".to_string(), "Bearer secret".to_string())],
            body: "{\"stream\":true}".to_string(),
        }
    }

    #[test]
    fn curl_config_escapes_without_injecting_new_lines() {
        assert_eq!(curl_config_value("a\\\"b").unwrap(), "\"a\\\\\\\"b\"");
        assert!(curl_config_value("a\nb").is_err());
    }

    #[test]
    fn at_prefixed_body_is_literal_and_never_a_local_file_reference() {
        let mut value = request(); value.body = "@C:\\private\\credential.txt".into();
        let config = super::curl_config(&value, "status").unwrap();
        assert!(config.contains("data-raw ="));
        assert!(!config.contains("data-binary ="));
        assert!(!config.contains("data ="));
    }

    #[test]
    fn curl_fallback_requires_safe_provider_requests() {
        assert!(validate_request(&request()).is_ok());
        let mut unsafe_request = request();
        unsafe_request.url = "http://example.com".to_string();
        assert!(validate_request(&unsafe_request).is_err());
        unsafe_request = request();
        unsafe_request.headers[0].1 = "value\r\nextra: injected".to_string();
        assert!(validate_request(&unsafe_request).is_err());
    }
}
