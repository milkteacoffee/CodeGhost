use serde::Serialize;
use std::io::{Read, Write};
use std::net::TcpListener;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};
use url::Url;

const CALLBACK_EVENT: &str = "mcp-oauth://callback";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OAuthCallbackListener { session_id: String, redirect_uri: String }

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct OAuthCallbackPayload { session_id: String, code: Option<String>, state: Option<String>, error: Option<String> }

fn valid_session_id(value: &str) -> bool {
    (16..=128).contains(&value.len()) && value.chars().all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_'))
}

fn parse_callback_target(target: &str, expected_path: &str) -> Result<OAuthCallbackPayload, String> {
    if target.len() > 8192 { return Err("OAuth 回调地址过长".into()); }
    let url = Url::parse(&format!("http://127.0.0.1{target}")).map_err(|_| "OAuth 回调地址无效".to_string())?;
    if url.path() != expected_path { return Err("OAuth 回调路径不匹配".into()); }
    let mut code = None; let mut state = None; let mut error = None;
    for (key, value) in url.query_pairs() {
        match key.as_ref() {
            "code" if value.len() <= 8192 => code = Some(value.into_owned()),
            "state" if value.len() <= 512 => state = Some(value.into_owned()),
            "error" if value.len() <= 512 => error = Some(value.into_owned()),
            _ => {}
        }
    }
    if code.is_none() && error.is_none() { return Err("OAuth 回调缺少授权码".into()); }
    Ok(OAuthCallbackPayload { session_id: String::new(), code, state, error })
}

fn callback_page(ok: bool) -> &'static str {
    if ok {
        "<!doctype html><meta charset=utf-8><title>CodeGhost 授权完成</title><style>body{font:16px system-ui;background:#0b101b;color:#e8edf7;display:grid;place-items:center;height:100vh;margin:0}main{max-width:520px;padding:32px;border:1px solid #29354a;border-radius:16px;background:#121927}</style><main><h1>授权已返回 CodeGhost</h1><p>可以关闭此页面并返回应用。</p></main>"
    } else {
        "<!doctype html><meta charset=utf-8><title>CodeGhost 授权失败</title><style>body{font:16px system-ui;background:#0b101b;color:#e8edf7;display:grid;place-items:center;height:100vh;margin:0}main{max-width:520px;padding:32px;border:1px solid #6b3030;border-radius:16px;background:#121927}</style><main><h1>未能完成授权</h1><p>请返回 CodeGhost 查看原因后重试。</p></main>"
    }
}

#[tauri::command]
pub fn start_mcp_oauth_callback(app: AppHandle, session_id: String) -> Result<OAuthCallbackListener, String> {
    if !valid_session_id(&session_id) { return Err("OAuth 会话标识无效".into()); }
    let listener = TcpListener::bind("127.0.0.1:0").map_err(|error| format!("无法启动本机 OAuth 回调：{error}"))?;
    listener.set_nonblocking(true).map_err(|error| format!("无法配置 OAuth 回调：{error}"))?;
    let port = listener.local_addr().map_err(|error| format!("无法读取 OAuth 回调端口：{error}"))?.port();
    let expected_path = format!("/mcp/oauth/callback/{session_id}");
    let redirect_uri = format!("http://127.0.0.1:{port}{expected_path}");
    let returned_session = session_id.clone();
    std::thread::spawn(move || {
        let started = Instant::now();
        while started.elapsed() < Duration::from_secs(300) {
            match listener.accept() {
                Ok((mut stream, _)) => {
                    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
                    let mut buffer = [0_u8; 16_384];
                    let length = stream.read(&mut buffer).unwrap_or(0);
                    let request = String::from_utf8_lossy(&buffer[..length]);
                    let target = request.lines().next().and_then(|line| { let mut parts = line.split_whitespace(); (parts.next() == Some("GET")).then(|| parts.next()).flatten() });
                    let parsed = target.ok_or_else(|| "OAuth 回调请求无效".to_string()).and_then(|value| parse_callback_target(value, &expected_path));
                    let ok = parsed.is_ok();
                    let body = callback_page(ok);
                    let response = format!("HTTP/1.1 {}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n{}", if ok { "200 OK" } else { "400 Bad Request" }, body.len(), body);
                    let _ = stream.write_all(response.as_bytes());
                    let payload = match parsed {
                        Ok(mut value) => { value.session_id = returned_session.clone(); value }
                        Err(error) => OAuthCallbackPayload { session_id: returned_session.clone(), code: None, state: None, error: Some(error) },
                    };
                    let _ = app.emit(CALLBACK_EVENT, payload); return;
                }
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => std::thread::sleep(Duration::from_millis(50)),
                Err(error) => { let _ = app.emit(CALLBACK_EVENT, OAuthCallbackPayload { session_id: returned_session.clone(), code: None, state: None, error: Some(format!("OAuth 回调监听失败：{error}")) }); return; }
            }
        }
        let _ = app.emit(CALLBACK_EVENT, OAuthCallbackPayload { session_id: returned_session, code: None, state: None, error: Some("OAuth 授权等待超时".into()) });
    });
    Ok(OAuthCallbackListener { session_id, redirect_uri })
}

#[cfg(test)]
mod tests {
    use super::{parse_callback_target, valid_session_id};
    #[test]
    fn callback_is_scoped_and_bounded() {
        assert!(valid_session_id("session_123456789")); assert!(!valid_session_id("../bad"));
        let value = parse_callback_target("/mcp/oauth/callback/session_123456789?code=abc&state=xyz", "/mcp/oauth/callback/session_123456789").unwrap();
        assert_eq!(value.code.as_deref(), Some("abc")); assert_eq!(value.state.as_deref(), Some("xyz"));
        assert!(parse_callback_target("/wrong?code=abc", "/mcp/oauth/callback/session_123456789").is_err());
    }
}
