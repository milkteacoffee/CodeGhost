use keyring::Entry;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_http::reqwest::{header::CONTENT_TYPE, Client};
use url::Url;

const LOGIN_URL: &str = "https://modelghost.cn/login.html?desktop=codeghost";
const HOME_URL: &str = "https://modelghost.cn/index.html";
const API_ORIGIN: &str = "https://modelghost.cn/api";
const TOKEN_SERVICE: &str = crate::app_identity::ACCOUNT_SERVICE;
const TOKEN_ACCOUNT: &str = "modelghost-access-token";
const CALLBACK_EVENT: &str = "account://callback";

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountProfile {
    pub logged_in: bool,
    pub email: Option<String>,
    pub name: Option<String>,
    pub avatar_url: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct CallbackResult {
    ok: bool,
    message: String,
    profile: Option<AccountProfile>,
}

fn token_entry() -> Result<Entry, String> {
    Entry::new(TOKEN_SERVICE, TOKEN_ACCOUNT).map_err(|error| format!("系统凭据存储不可用：{error}"))
}

pub(crate) fn read_token() -> Result<Option<String>, String> {
    match token_entry()?.get_password() {
        Ok(token) => Ok(Some(token)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(error) => Err(format!("读取账户令牌失败：{error}")),
    }
}

fn write_token(token: &str) -> Result<(), String> {
    token_entry()?
        .set_password(token)
        .map_err(|error| format!("保存账户令牌失败：{error}"))
}

fn clear_token() -> Result<(), String> {
    match token_entry()?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(error) => Err(format!("清除账户令牌失败：{error}")),
    }
}

fn parse_callback(raw: &str) -> Result<String, String> {
    if raw.len() > 8192 {
        return Err("登录回调过长，已拒绝处理".into());
    }
    let url = Url::parse(raw).map_err(|_| "登录回调地址无效".to_string())?;
    if url.scheme() != "codeghost"
        || url.host_str() != Some("auth")
        || !matches!(url.path(), "" | "/")
    {
        return Err("登录回调目标不属于 CodeGhost".into());
    }
    let mut ticket = None;
    let mut product = None;
    for (key, value) in url.query_pairs() {
        match key.as_ref() {
            "ticket" => ticket = Some(value.into_owned()),
            "product" => product = Some(value.into_owned()),
            _ => {}
        }
    }
    if let Some(product) = product {
        if product != "codeghost" {
            return Err("登录回调产品标识不匹配".into());
        }
    }
    let ticket = ticket.ok_or_else(|| "登录回调缺少一次性票据".to_string())?;
    if ticket.is_empty()
        || ticket.len() > 2048
        || !ticket.chars().all(|character| {
            character.is_ascii_alphanumeric() || matches!(character, '-' | '_' | '.')
        })
    {
        return Err("登录回调票据格式无效".into());
    }
    Ok(ticket)
}

fn string_at(value: &Value, paths: &[&str]) -> Option<String> {
    paths.iter().find_map(|path| {
        path.split('.')
            .try_fold(value, |current, key| current.get(key))
            .and_then(Value::as_str)
            .filter(|text| !text.trim().is_empty())
            .map(ToString::to_string)
    })
}

fn response_error(value: &Value) -> Option<String> {
    let code = value.get("code");
    let failed = match code {
        Some(Value::Number(number)) => number.as_i64() != Some(0),
        Some(Value::Bool(ok)) => !ok,
        Some(Value::String(text)) => text != "0" && text != "success",
        _ => false,
    };
    failed.then(|| {
        string_at(value, &["message", "msg", "error"])
            .unwrap_or_else(|| "主站拒绝了登录票据".to_string())
    })
}

fn profile_from(value: &Value) -> AccountProfile {
    AccountProfile {
        logged_in: true,
        email: string_at(
            value,
            &["data.user.email", "data.email", "user.email", "email"],
        ),
        name: string_at(
            value,
            &[
                "data.user.name",
                "data.user.nickname",
                "data.user.display_name",
                "data.user.displayName",
                "data.name",
                "data.nickname",
                "data.profile.name",
                "data.profile.nickname",
                "user.name",
                "user.nickname",
                "name",
            ],
        ),
        avatar_url: normalize_avatar_url(string_at(
            value,
            &[
                "data.user.avatar_url",
                "data.user.avatarUrl",
                "data.user.avatar",
                "data.avatar_url",
                "data.avatarUrl",
                "data.avatar",
                "data.profile.avatar_url",
                "data.profile.avatarUrl",
                "data.profile.avatar",
                "user.avatar_url",
                "user.avatarUrl",
                "user.avatar",
                "avatar_url",
                "avatarUrl",
                "avatar",
            ],
        )),
    }
}

fn normalize_avatar_url(value: Option<String>) -> Option<String> {
    let value = value?.trim().to_string();
    if value.starts_with("https://") {
        return Some(value);
    }
    if value.starts_with('/') {
        return Some(format!("https://modelghost.cn{value}"));
    }
    None
}

async fn exchange_ticket(ticket: String) -> Result<AccountProfile, String> {
    let response = Client::new()
        .post(format!("{API_ORIGIN}/sso/exchange"))
        .header(CONTENT_TYPE, "application/json")
        .body(json!({ "ticket": ticket, "product": "codeghost" }).to_string())
        .send()
        .await
        .map_err(|error| format!("连接 ModelGhost 主站失败：{error}"))?;
    let status = response.status();
    let raw = response
        .text()
        .await
        .map_err(|error| format!("读取主站登录响应失败：{error}"))?;
    let value: Value =
        serde_json::from_str(&raw).map_err(|_| "主站返回了无法识别的登录响应".to_string())?;
    if !status.is_success() {
        return Err(string_at(&value, &["message", "msg", "error"])
            .unwrap_or_else(|| "主站登录请求失败".to_string()));
    }
    if let Some(error) = response_error(&value) {
        return Err(error);
    }
    let token = string_at(
        &value,
        &[
            "data.access_token",
            "data.accessToken",
            "access_token",
            "accessToken",
        ],
    )
    .ok_or_else(|| "主站已接受票据，但未返回 access_token".to_string())?;
    if token.len() < 16 || token.len() > 8192 {
        return Err("主站返回的 access_token 格式无效".into());
    }
    write_token(&token)?;
    Ok(profile_from(&value))
}

async fn fetch_profile(token: &str) -> Result<AccountProfile, String> {
    let response = Client::new()
        .get(format!("{API_ORIGIN}/auth/me"))
        .bearer_auth(token)
        .send()
        .await
        .map_err(|error| format!("检查登录状态失败：{error}"))?;
    let status = response.status();
    let raw = response
        .text()
        .await
        .map_err(|error| format!("读取账户状态失败：{error}"))?;
    let value: Value =
        serde_json::from_str(&raw).map_err(|_| "主站返回了无法识别的账户状态".to_string())?;
    if !status.is_success() || response_error(&value).is_some() {
        return Err("登录已失效".into());
    }
    Ok(profile_from(&value))
}

async fn handle_callback(app: AppHandle, raw: String) {
    let result = match parse_callback(&raw).and_then(|ticket| { crate::login_state::consume(&raw)?; Ok(ticket) }) {
        Ok(ticket) => exchange_ticket(ticket).await,
        Err(error) => Err(error),
    };
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
    let payload = match result {
        Ok(profile) => CallbackResult {
            ok: true,
            message: "ModelGhost 登录成功".into(),
            profile: Some(profile),
        },
        Err(message) => CallbackResult {
            ok: false,
            message,
            profile: None,
        },
    };
    let _ = app.emit(CALLBACK_EVENT, payload);
}

pub fn handle_callback_urls<I>(app: &AppHandle, urls: I)
where
    I: IntoIterator<Item = String>,
{
    if let Some(raw) = urls
        .into_iter()
        .find(|candidate| candidate.starts_with("codeghost://"))
    {
        let app = app.clone();
        tauri::async_runtime::spawn(handle_callback(app, raw));
    }
}

#[cfg(target_os = "windows")]
pub(crate) fn open_windows_browser(browser: &str, url: &str) -> Result<(), String> {
    crate::browsers::open(browser, url, None, &[])
}

#[tauri::command]
pub fn open_external_https_url(browser: String, url: String) -> Result<(), String> {
    if !matches!(browser.as_str(), "default" | "edge" | "chrome") { return Err("不支持的浏览器选项".into()); }
    let parsed = Url::parse(&url).map_err(|_| "外部链接无效".to_string())?;
    if parsed.scheme() != "https" || parsed.host_str().is_none() || url.len() > 8192 { return Err("只允许打开 HTTPS 外部链接".into()); }
    #[cfg(target_os = "windows")]
    return open_windows_browser(&browser, &url);
    #[cfg(not(target_os = "windows"))]
    { let _ = (browser, url); Err("当前免安装版本仅支持 Windows 外部浏览器".into()) }
}

/// 本机预览地址的协议白名单。
///
/// 与 `open_external_https_url` 的唯一差别是额外放行 **回环地址上的 http**：
/// 开发服务器默认就是 `http://localhost:5173` 这类地址，只允许 https 等于打不开预览。
/// 放宽范围严格限定在回环主机名，局域网 IP、`0.0.0.0`、公网域名一律拒绝——
/// 不能因为一个预览按钮就把用户的开发服务器地址交给外部浏览器去访问。
pub fn validate_local_preview_url(url: &str) -> Result<(), String> {
    if url.len() > 8192 { return Err("预览地址过长".into()); }
    let parsed = Url::parse(url).map_err(|_| "预览地址无效".to_string())?;
    let host = parsed.host_str().ok_or_else(|| "预览地址缺少主机名".to_string())?;
    // `url` crate 对 IPv6 会保留方括号（`host_str()` 返回 `[::1]`），
    // 去掉括号再比较，避免前端归一出来的 `http://[::1]:4321/` 在这里被误拒。
    let host = host.trim_start_matches('[').trim_end_matches(']');
    match parsed.scheme() {
        "https" => Ok(()),
        "http" => {
            let loopback = matches!(host, "localhost" | "127.0.0.1" | "::1");
            if loopback { Ok(()) } else { Err(format!("只允许打开本机回环地址的预览，收到 {host}")) }
        }
        other => Err(format!("不支持的预览协议：{other}")),
    }
}

#[tauri::command]
pub fn open_local_preview_url(workspace: tauri::State<'_, crate::workspace::WorkspaceState>, browser: String, url: String, browser_path: Option<String>, workspace_path: Option<String>) -> Result<(), String> {
    if !matches!(browser.as_str(), "default" | "edge" | "chrome") { return Err("不支持的浏览器选项".into()); }
    validate_local_preview_url(&url)?;
    let root = workspace.root_for(workspace_path.as_deref())?;
    #[cfg(target_os = "windows")]
    return crate::browsers::open(&browser, &url, browser_path.as_deref(), &[root]);
    #[cfg(not(target_os = "windows"))]
    { let _ = (browser, url, browser_path, root); Err("当前免安装版本仅支持 Windows 外部浏览器".into()) }
}

#[tauri::command]
pub fn open_account_login(browser: String) -> Result<(), String> {
    if !matches!(browser.as_str(), "default" | "edge" | "chrome") {
        return Err("不支持的浏览器选项".into());
    }
    #[cfg(target_os = "windows")]
    {
        let state = crate::login_state::begin()?;
        return open_windows_browser(&browser, &format!("{LOGIN_URL}&state={state}"));
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = browser;
        Err("当前免安装版本仅支持 Windows 外部浏览器登录".into())
    }
}

#[tauri::command]
pub fn open_account_home(browser: String) -> Result<(), String> {
    if !matches!(browser.as_str(), "default" | "edge" | "chrome") {
        return Err("不支持的浏览器选项".into());
    }
    #[cfg(target_os = "windows")]
    return open_windows_browser(&browser, HOME_URL);
    #[cfg(not(target_os = "windows"))]
    {
        let _ = browser;
        Err("当前免安装版本仅支持 Windows 外部浏览器".into())
    }
}

#[tauri::command]
pub async fn get_account_status() -> Result<AccountProfile, String> {
    let Some(token) = read_token()? else {
        return Ok(AccountProfile::default());
    };
    match fetch_profile(&token).await {
        Ok(profile) => Ok(profile),
        Err(error) if error == "登录已失效" => {
            clear_token()?;
            Ok(AccountProfile::default())
        }
        Err(error) => Err(error),
    }
}

#[tauri::command]
pub fn logout_account() -> Result<(), String> {
    clear_token()
}

#[cfg(test)]
mod tests {
    use super::{parse_callback, validate_local_preview_url};

    #[test]
    fn login_uses_official_desktop_handoff() {
        assert_eq!(
            super::LOGIN_URL,
            "https://modelghost.cn/login.html?desktop=codeghost"
        );
    }

    #[test]
    fn account_home_is_pinned_to_the_official_site() {
        assert_eq!(super::HOME_URL, "https://modelghost.cn/index.html");
    }

    #[test]
    fn relative_avatar_is_resolved_and_unsafe_avatar_is_rejected() {
        assert_eq!(
            super::normalize_avatar_url(Some("/uploads/avatar.png".into())).as_deref(),
            Some("https://modelghost.cn/uploads/avatar.png")
        );
        assert!(super::normalize_avatar_url(Some("javascript:alert(1)".into())).is_none());
    }

    #[test]
    fn accepts_expected_callback() {
        assert_eq!(
            parse_callback("codeghost://auth?ticket=abc_DEF-123.xyz&product=codeghost").unwrap(),
            "abc_DEF-123.xyz"
        );
        assert_eq!(
            parse_callback("codeghost://auth?ticket=abc_DEF-123.xyz").unwrap(),
            "abc_DEF-123.xyz"
        );
    }

    #[test]
    fn rejects_callbacks_outside_the_contract() {
        for raw in [
            "https://auth?ticket=abc&product=codeghost",
            "codeghost://evil?ticket=abc&product=codeghost",
            "codeghost://auth?ticket=abc&product=other",
            "codeghost://auth?product=codeghost",
            "codeghost://auth?ticket=a%2Fb&product=codeghost",
        ] {
            assert!(parse_callback(raw).is_err(), "unexpectedly accepted {raw}");
        }
    }

    #[test]
    fn preview_url_only_allows_loopback_http_and_any_https() {
        for allowed in [
            "http://localhost:5173/",
            "http://localhost:3000",
            "http://127.0.0.1:8000/app",
            "http://[::1]:4321/",
            "https://example.com/docs",
        ] {
            assert!(validate_local_preview_url(allowed).is_ok(), "unexpectedly rejected {allowed}");
        }
    }

    #[test]
    fn preview_url_rejects_lan_and_public_http() {
        // 开发服务器常会同时打印局域网地址；预览按钮绝不能把用户引到那里去。
        for rejected in [
            "http://192.168.1.5:5173/",
            "http://10.0.0.7:3000/",
            "http://172.16.3.9:8080/",
            "http://0.0.0.0:5173/",
            "http://example.com/",
            "http://localhost.evil.com/",
            "file:///C:/index.html",
            "javascript:alert(1)",
            "not a url",
        ] {
            assert!(validate_local_preview_url(rejected).is_err(), "unexpectedly accepted {rejected}");
        }
    }

    #[test]
    fn preview_url_rejects_oversized_input() {
        let long = format!("http://localhost:5173/{}", "a".repeat(9000));
        assert!(validate_local_preview_url(&long).is_err());
    }
}
