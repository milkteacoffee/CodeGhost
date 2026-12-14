use serde::Serialize;
use std::net::{IpAddr, ToSocketAddrs};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri_plugin_http::reqwest::{self, dns::{Addrs, Name, Resolve, Resolving}, redirect::Policy, Url};

const MAX_BYTES: usize = 2 * 1024 * 1024;
const TIMEOUT: Duration = Duration::from_secs(15);

pub fn public_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => {
            let [a, b, c, _] = ip.octets();
            !(ip.is_private() || ip.is_loopback() || ip.is_link_local() || ip.is_unspecified()
                || ip.is_multicast() || ip.is_broadcast() || ip.is_documentation()
                || a == 0 || a >= 240 || (a == 100 && (64..=127).contains(&b))
                || (a == 192 && b == 0 && c == 0) || (a == 198 && (b == 18 || b == 19)))
        }
        IpAddr::V6(ip) => {
            let s = ip.segments();
            // Only native global unicast; exclude mapped, transition and special-use networks.
            s[0] & 0xe000 == 0x2000 && s[0] != 0x2002
                && !(s[0] == 0x2001 && (s[1] < 0x0200 || s[1] == 0x0db8))
        }
    }
}

fn validate_url(raw: &str) -> Result<Url, String> {
    let url = Url::parse(raw).map_err(|_| "网页地址无效")?;
    if url.scheme() != "https" || !url.username().is_empty() || url.password().is_some() {
        return Err("网页只允许不含账号密码的 HTTPS 地址".into());
    }
    let host = url.host_str().ok_or("网页地址缺少主机名")?.trim_matches(['[', ']']).trim_end_matches('.').to_lowercase();
    if host == "localhost" || host.ends_with(".localhost") || host.ends_with(".local")
        || host.parse::<IpAddr>().is_ok_and(|ip| !public_ip(ip)) {
        return Err("网页不能访问本机、私有或特殊用途网络地址".into());
    }
    Ok(url)
}

pub(crate) struct PublicDns;

struct WebPolicy(Vec<String>);
impl WebPolicy {
    fn parse(raw: &str) -> Result<Self, String> {
        let mut origins = Vec::new();
        if raw.len() > 8192 { return Err("网页白名单过长".into()); }
        if raw.trim().is_empty() { return Ok(Self(origins)); }
        for entry in raw.split(',').map(str::trim) {
            let url = validate_url(entry)?;
            let origin = url.origin().ascii_serialization();
            if entry != origin || entry.contains('*') || entry.ends_with('.') || origins.len() >= 64 {
                return Err("网页白名单只允许精确 HTTPS 来源，不能含通配符、路径或查询参数".into());
            }
            origins.push(origin);
        }
        Ok(Self(origins))
    }

    fn check(&self, target: &Url) -> Result<(), String> {
        let origin = target.origin().ascii_serialization();
        if !self.0.contains(&origin) {
            return Err("网页来源未获授权，请检查宿主 CODEGHOST_WEB_ORIGINS 白名单".into());
        }
        Ok(())
    }
}
impl Resolve for PublicDns {
    fn resolve(&self, name: Name) -> Resolving {
        let host = name.as_str().to_string();
        Box::pin(async move {
            let addresses = tauri::async_runtime::spawn_blocking(move || (host.as_str(), 0).to_socket_addrs().map(|a| a.collect::<Vec<_>>())).await??;
            if addresses.is_empty() || addresses.iter().any(|a| !public_ip(a.ip())) {
                return Err("DNS 指向非公开网络地址".into());
            }
            Ok(Box::new(addresses.into_iter()) as Addrs)
        })
    }
}

#[derive(Serialize)]
pub struct WebResponse { url: String, content_type: String, bytes: Vec<u8> }

fn request_error(error: reqwest::Error) -> String {
    // reqwest errors may include the complete URL and query credentials.
    if error.is_timeout() { "网页请求超时".into() } else { "网页连接或读取失败，请检查地址、DNS 与网络".into() }
}

pub(crate) async fn fetch(raw: &str) -> Result<WebResponse, String> {
    fetch_with_timeout(raw, TIMEOUT).await
}

async fn fetch_with_timeout(raw: &str, budget: Duration) -> Result<WebResponse, String> {
    let raw_policy = std::env::var("CODEGHOST_WEB_ORIGINS").unwrap_or_default();
    let policy = WebPolicy::parse(&raw_policy)?;
    let mut url = validate_url(raw)?;
    let client = reqwest::Client::builder().no_proxy().cookie_store(false).redirect(Policy::none())
        .dns_resolver(Arc::new(PublicDns)).build().map_err(request_error)?;
    let started = Instant::now();
    for hop in 0..=5 {
        policy.check(&url)?;
        let timeout = budget.checked_sub(started.elapsed()).filter(|v| !v.is_zero()).ok_or("网页请求超时")?;
        let mut response = client.get(url.clone()).timeout(timeout)
            .header("Accept", "text/html, text/plain, application/json;q=0.9").send().await.map_err(request_error)?;
        if response.status().is_redirection() {
            if hop == 5 { return Err("网页重定向超过 5 跳".into()); }
            let location = response.headers().get("location").and_then(|v| v.to_str().ok()).ok_or("网页重定向缺少有效地址")?;
            let next = url.join(location).map_err(|_| "网页重定向地址无效")?;
            url = validate_url(next.as_str())?;
            continue;
        }
        if !response.status().is_success() {
            let retry = response.headers().get("retry-after").and_then(|value| value.to_str().ok())
                .filter(|value| value.len() <= 64 && value.bytes().all(|byte| byte.is_ascii_alphanumeric() || b" ,:-".contains(&byte)))
                .map(|value| format!("; RETRY_AFTER_VALUE={value}")).unwrap_or_default();
            return Err(format!("网页返回 HTTP {}{retry}", response.status().as_u16()));
        }
        let content_type = response.headers().get("content-type").and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
        let media = content_type.split(';').next().unwrap_or("").trim().to_lowercase();
        if !(media.starts_with("text/") || media == "application/json" || media.ends_with("+json") || media == "application/xml" || media.ends_with("+xml")) {
            return Err("该链接不是可读取的文本网页".into());
        }
        if response.content_length().is_some_and(|n| n > MAX_BYTES as u64) { return Err("网页内容超过 2 MiB 限制".into()); }
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(request_error)? {
            if bytes.len() + chunk.len() > MAX_BYTES { return Err("网页内容超过 2 MiB 限制".into()); }
            bytes.extend_from_slice(&chunk);
        }
        return Ok(WebResponse { url: url.to_string(), content_type, bytes });
    }
    unreachable!()
}

#[tauri::command]
pub async fn web_fetch(state: tauri::State<'_, crate::command_cancellation::CommandState>, url: String, request_id: String) -> Result<WebResponse, String> {
    let ticket = state.register(Some(request_id))?;
    ticket.run(fetch(&url)).await?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    #[ignore = "requires public HTTPS and CODEGHOST_WEB_ORIGINS=https://example.com,https://httpbin.org,https://codeghost-does-not-exist.invalid"]
    fn public_https_and_redirect_limits() {
        tauri::async_runtime::block_on(async {
            let page = fetch("https://example.com").await.unwrap();
            assert!(page.content_type.contains("text/html"));
            assert!(String::from_utf8_lossy(&page.bytes).contains("Example Domain"));
            let redirected = fetch("https://httpbin.org/relative-redirect/6").await.err().unwrap();
            assert!(redirected.contains("5 跳"), "{redirected}");
            let private_redirect = fetch("https://httpbin.org/redirect-to?url=https://127.0.0.1").await.err().unwrap();
            assert!(private_redirect.contains("私有"), "{private_redirect}");
            let dns = fetch("https://codeghost-does-not-exist.invalid/?token=secret").await.err().unwrap();
            assert!(!dns.contains("token") && !dns.contains("secret"));
            let timeout = fetch_with_timeout("https://httpbin.org/delay/5", Duration::from_millis(10)).await.err().unwrap();
            assert!(timeout.contains("超时"), "{timeout}");
        });
    }
    #[test]
    fn web_origins_are_closed_and_rechecked_on_each_redirect() {
        let origin = validate_url("https://docs.example.org/one").unwrap();
        assert!(WebPolicy::parse("").unwrap().check(&origin).is_err());
        let policy = WebPolicy::parse("https://docs.example.org,https://other.example.org:8443").unwrap();
        policy.check(&origin.join("/two").unwrap()).unwrap();
        policy.check(&origin.join("//other.example.org:8443/docs").unwrap()).unwrap();
        for target in ["//docs.example.org.invalid", "//other.example.org", "//docs.example.org:8443"] {
            assert!(policy.check(&origin.join(target).unwrap()).is_err());
        }
        for rule in ["https://*.example.org","https://127.0.0.1","http://docs.example.org","https://docs.example.org/x"] {
            assert!(WebPolicy::parse(rule).is_err());
        }
    }
    #[test]
    fn reject_local_special_and_obfuscated_addresses() {
        for raw in ["http://example.com", "file:///secret", "https://localhost./", "https://127.1", "https://2130706433", "https://0x7f000001",
            "https://[::ffff:127.0.0.1]", "https://[fe90::1]", "https://[::]", "https://[2002:7f00:1::]", "https://100.64.1.2", "https://198.19.1.2",
            "https://10.0.0.1", "https://172.31.1.1", "https://192.168.1.1", "https://169.254.1.1", "https://u:p@example.com"] {
            assert!(validate_url(raw).is_err(), "{raw}");
        }
        assert!(validate_url("https://example.com/docs?token=value").is_ok());
        assert!(public_ip("1.1.1.1".parse().unwrap()));
        assert!(public_ip("2606:4700:4700::1111".parse().unwrap()));
    }
    #[test]
    fn dns_rejects_loopback_resolution_before_connecting() {
        let result = tauri::async_runtime::block_on(PublicDns.resolve("localhost".parse().unwrap()));
        assert!(result.is_err());
    }
}
