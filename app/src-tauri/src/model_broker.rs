use crate::persistent_kv::PersistentKvStore;
use std::{
    collections::HashMap,
    sync::{LazyLock, Mutex},
    time::{Duration, Instant},
};
use tauri::Manager;

pub(crate) fn reference(id: &str, key: Option<String>) -> Option<String> {
    key.filter(|k| !k.trim().is_empty()).map(|key| {
        let kind = if id == "qwen" && key.to_lowercase().starts_with("sk-sp-") {
            "sk-sp-"
        } else if id == "qwen" && key.to_lowercase().starts_with("sk-ws-") {
            "sk-ws-"
        } else {
            ""
        };
        format!("{kind}cg-model-ref:{id}")
    })
}

#[tauri::command]
pub fn get_api_key(
    provider_id: String,
    model_only: Option<bool>,
) -> Result<Option<String>, String> {
    let key = crate::secrets::get_api_key(provider_id.clone())?;
    Ok(if model_only == Some(true) {
        reference(&provider_id, key)
    } else {
        key
    })
}

fn official(id: &str) -> Option<(&'static str, &'static str)> {
    Some(match id {
        "anthropic" => (
            "https://api.anthropic.com/v1",
            "https://api.anthropic.com/v1/messages",
        ),
        "openai" => (
            "https://api.openai.com/v1",
            "https://api.openai.com/v1/chat/completions",
        ),
        "gemini" => (
            "https://generativelanguage.googleapis.com/v1beta/openai",
            "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
        ),
        "deepseek" => (
            "https://api.deepseek.com",
            "https://api.deepseek.com/chat/completions",
        ),
        "kimi" => (
            "https://api.moonshot.cn/v1",
            "https://api.moonshot.cn/v1/chat/completions",
        ),
        "qwen" => (
            "https://dashscope.aliyuncs.com/compatible-mode/v1",
            "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions",
        ),
        "zhipu" => (
            "https://open.bigmodel.cn/api/paas/v4",
            "https://open.bigmodel.cn/api/paas/v4/chat/completions",
        ),
        "doubao" => (
            "https://ark.cn-beijing.volces.com/api/v3",
            "https://ark.cn-beijing.volces.com/api/v3/chat/completions",
        ),
        "minimax" => (
            "https://api.minimax.chat/v1",
            "https://api.minimax.chat/v1/text/chatcompletion_v2",
        ),
        "baidu" => (
            "https://qianfan.baidubce.com/v2",
            "https://qianfan.baidubce.com/v2/chat/completions",
        ),
        "hunyuan" => (
            "https://api.hunyuan.cloud.tencent.com/v1",
            "https://api.hunyuan.cloud.tencent.com/v1/chat/completions",
        ),
        "spark" => (
            "https://spark-api-open.xf-yun.com/v1",
            "https://spark-api-open.xf-yun.com/v1/chat/completions",
        ),
        "yi" => (
            "https://api.lingyiwanwu.com/v1",
            "https://api.lingyiwanwu.com/v1/chat/completions",
        ),
        "baichuan" => (
            "https://api.baichuan-ai.com/v1",
            "https://api.baichuan-ai.com/v1/chat/completions",
        ),
        "stepfun" => (
            "https://api.stepfun.com/v1",
            "https://api.stepfun.com/v1/chat/completions",
        ),
        "openrouter" => (
            "https://openrouter.ai/api/v1",
            "https://openrouter.ai/api/v1/chat/completions",
        ),
        "siliconflow" => (
            "https://api.siliconflow.cn/v1",
            "https://api.siliconflow.cn/v1/chat/completions",
        ),
        "modelscope" => (
            "https://api-inference.modelscope.cn/v1",
            "https://api-inference.modelscope.cn/v1/chat/completions",
        ),
        "huggingface" => (
            "https://router.huggingface.co/v1",
            "https://router.huggingface.co/v1/chat/completions",
        ),
        _ => return None,
    })
}

fn destination(
    store: &PersistentKvStore,
    id: &str,
    raw: &str,
    key: &str,
) -> Result<&'static str, String> {
    let denied = "模型凭据与已配置的 HTTPS 目标或协议不匹配";
    let url = url::Url::parse(raw).map_err(|_| denied)?;
    if !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
        || url.as_str() != raw
    {
        return Err(denied.into());
    }
    let saved = store
        .get("codeghost.provider-config.v1")?
        .unwrap_or_else(|| "{}".into());
    let root: serde_json::Value = serde_json::from_str(&saved).map_err(|_| denied)?;
    let config = &root["providers"][id];
    if config["enabled"] == false {
        return Err(denied.into());
    }
    // Key groups use their parent's live address and protocol, even after a gateway moves.
    let config = if let Some(parent_id) = config["parentProviderId"].as_str() {
        let parent = &root["providers"][parent_id];
        if !id.starts_with("oneapi-")
            || !parent.is_object()
            || parent_id == id
            || parent["parentProviderId"].is_string()
            || !(matches!(parent_id, "oneapi" | "openrouter" | "siliconflow" | "modelscope" | "huggingface")
                || parent_id.starts_with("oneapi-"))
        {
            return Err(denied.into());
        }
        parent
    } else {
        config
    };
    let base = config["baseUrl"]
        .as_str()
        .map(|s| s.trim().trim_end_matches('/'))
        .filter(|s| !s.is_empty());
    let builtin = official(id);
    let mut base = base.or_else(|| builtin.map(|v| v.0)).ok_or(denied)?;
    if id == "qwen" && Some(base) == builtin.map(|v| v.0) {
        if key.to_lowercase().starts_with("sk-sp-") {
            base = "https://coding.dashscope.aliyuncs.com/v1";
        }
        if key.to_lowercase().starts_with("sk-ws-") {
            return Err(denied.into());
        }
    }
    let local = url.host_str().is_some_and(|h| {
        h.trim_matches(['[', ']'])
            .parse::<std::net::IpAddr>()
            .is_ok_and(|v| v.is_loopback())
    });
    if url.scheme() != "https" && !(url.scheme() == "http" && local && config["localAuth"] == true)
    {
        return Err(denied.into());
    }
    if base.contains(['?', '#', '\\']) {
        return Err(denied.into());
    }
    let protocol = config["protocol"].as_str().unwrap_or(if id == "anthropic" {
        "anthropic"
    } else {
        "openai"
    });
    let (suffix, header) = match protocol {
        "openai" => ("/chat/completions", "authorization"),
        "responses" => ("/responses", "authorization"),
        "anthropic" if !base.ends_with("/v1") => ("/v1/messages", "x-api-key"),
        "anthropic" => ("/messages", "x-api-key"),
        "gemini" => {
            let path = raw
                .strip_prefix(base)
                .and_then(|s| s.strip_prefix("/models/"))
                .and_then(|s| s.strip_suffix(":streamGenerateContent?alt=sse"))
                .ok_or(denied)?;
            if path.is_empty()
                || !path
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
            {
                return Err(denied.into());
            }
            return Ok("x-goog-api-key");
        }
        _ => return Err(denied.into()),
    };
    if raw != format!("{base}{suffix}")
        && !(protocol == "openai" && builtin == Some((base, raw)) && id != "anthropic")
    {
        return Err(denied.into());
    }
    Ok(header)
}

const GOOGLE: &str = "https://generativelanguage.googleapis.com/v1beta";
fn cache_route(raw: &str, method: &str) -> bool {
    let Some(path) = raw.strip_prefix(GOOGLE) else {
        return false;
    };
    let label = |s: &str| {
        !s.is_empty()
            && s.len() <= 160
            && s.bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b))
    };
    if method == "POST" {
        return path == "/cachedContents"
            || path
                .strip_prefix("/models/gemini-")
                .and_then(|s| s.strip_suffix(":countTokens"))
                .is_some_and(|s| {
                    !s.is_empty()
                        && s.len() <= 140
                        && s.bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
                });
    }
    if method == "GET"
        && (path == "/cachedContents?pageSize=100"
            || path == "/cachedContents"
            || path
                .strip_prefix("/cachedContents?pageSize=100&pageToken=")
                .is_some_and(|s| {
                    !s.is_empty()
                        && s.len() <= 4096
                        && s.bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b"%_.~-".contains(&b))
                }))
    {
        return true;
    }
    let Some(object) = path.strip_prefix("/cachedContents/") else {
        return false;
    };
    match method {
        "GET" | "DELETE" => label(object),
        "PATCH" => object.strip_suffix("?updateMask=ttl").is_some_and(label),
        _ => false,
    }
}

fn google_configured(store: &PersistentKvStore, id: &str) -> Result<bool, String> {
    let read = |name: &str| -> Result<serde_json::Value, String> {
        serde_json::from_str(&store.get(name)?.unwrap_or_else(|| "null".into()))
            .map_err(|_| "模型配置无效".into())
    };
    let providers = read("codeghost.provider-config.v1")?;
    let p = &providers["providers"][id];
    if p["enabled"] == false {
        return Ok(false);
    }
    if p["protocol"] == "gemini"
        && p["baseUrl"]
            .as_str()
            .is_some_and(|v| v.trim_end_matches('/') == GOOGLE)
    {
        return Ok(true);
    }
    let endpoints = read("codeghost.generation-endpoints.v1")?;
    Ok(endpoints
        .as_array()
        .or_else(|| endpoints["endpoints"].as_array())
        .is_some_and(|items| {
            items.iter().any(|v| {
                v["enabled"] == true
                    && v["shape"] == "gemini-content-image"
                    && v["baseUrl"] == GOOGLE
                    && v["providerId"].as_str().map_or_else(
                        || {
                            v["id"]
                                .as_str()
                                .is_some_and(|name| id == format!("gen::{name}"))
                        },
                        |saved| saved == id,
                    )
            })
        }))
}

const PREFIX: &str = "cg-ticket-";
struct Grant {
    expires: Instant,
    url: String,
    header: &'static str,
    method: String,
    key: String,
    digest: String,
}
static GRANTS: LazyLock<Mutex<HashMap<String, Grant>>> = LazyLock::new(Default::default);

pub(crate) fn issue(
    store: &PersistentKvStore,
    id: &str,
    url: &str,
    method: &str,
    body: &str,
    key: Option<String>,
) -> Result<String, String> {
    let key = key
        .filter(|v| !v.is_empty() && v.len() <= 8192 && v.bytes().all(|b| b.is_ascii_graphic()))
        .ok_or("模型凭据不可用")?;
    let header = if cache_route(url, method) {
        if !google_configured(store, id)?
            || (matches!(method, "GET" | "DELETE") && !body.is_empty())
        {
            return Err("Google 缓存用途未授权".into());
        }
        "x-goog-api-key"
    } else {
        if method != "POST" {
            return Err("模型请求方法未授权".into());
        }
        destination(store, id, url, &key)?
    };
    let now = Instant::now();
    let mut grants = GRANTS.lock().map_err(|_| "凭据代理不可用")?;
    grants.retain(|_, g| g.expires > now);
    if grants.len() >= 64 {
        return Err("模型发送队列已满".into());
    }
    let mut bytes = [0; 32];
    getrandom::fill(&mut bytes).map_err(|_| "无法生成模型凭据")?;
    let ticket = format!("{PREFIX}{}", crate::container_journal::digest(&bytes));
    grants.insert(
        ticket.clone(),
        Grant {
            expires: now + Duration::from_secs(30),
            url: url.to_owned(),
            method: method.to_owned(),
            header,
            key,
            digest: crate::container_journal::digest(body.as_bytes()),
        },
    );
    Ok(ticket)
}

#[tauri::command]
pub async fn prepare_model_credential(
    app: tauri::AppHandle,
    provider_id: String,
    url: String,
    method: String,
    body: String,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let store = PersistentKvStore::from_app_data(
            &app.path()
                .app_local_data_dir()
                .map_err(|_| "无法读取模型目标")?,
        )?;
        issue(
            &store,
            &provider_id,
            &url,
            &method,
            &body,
            crate::secrets::get_api_key(provider_id.clone())?,
        )
    })
    .await
    .map_err(|_| "凭据代理不可用")?
}

#[tauri::command]
pub fn discard_model_credential(ticket: String) {
    if let Ok(mut grants) = GRANTS.lock() {
        grants.remove(&ticket);
    }
}

// Keep only an unfinished prefix between frames. A reflected credential must never
// reach the SSE parser, including when the peer splits it across HTTP chunks.
#[derive(Default)]
pub(crate) struct Shield {
    secret: Vec<u8>,
    pending: Vec<u8>,
}
impl Shield {
    pub fn active(&self) -> bool {
        !self.secret.is_empty()
    }
    pub fn safe(&self, bytes: &[u8]) -> bool {
        !self.active() || !bytes.windows(self.secret.len()).any(|v| v == self.secret)
    }
    pub fn push(&mut self, bytes: &[u8]) -> Result<Vec<u8>, String> {
        if !self.active() {
            return Ok(bytes.to_vec());
        }
        self.pending.extend_from_slice(bytes);
        if !self.safe(&self.pending) {
            return Err("供应商响应包含凭据，传输已中止".into());
        }
        let keep = (1..=self.pending.len().min(self.secret.len() - 1))
            .rev()
            .find(|&n| self.pending.ends_with(&self.secret[..n]))
            .unwrap_or(0);
        Ok(self.pending.drain(..self.pending.len() - keep).collect())
    }
    pub fn finish(self) -> Vec<u8> {
        self.pending
    }
}

pub(crate) fn inject(
    method: &str,
    url: &str,
    body: &str,
    headers: &mut [(String, String)],
) -> Result<Shield, String> {
    let mut shield = Shield::default();
    let mut auth_count = 0;
    let denied = "模型凭据失效或请求已变更";
    for (name, value) in headers.iter_mut() {
        let name = name.to_ascii_lowercase();
        if !matches!(
            name.as_str(),
            "authorization" | "x-api-key" | "x-goog-api-key"
        ) {
            continue;
        }
        auth_count += 1;
        let bearer = name == "authorization";
        let ticket = if bearer {
            value.strip_prefix("Bearer ").unwrap_or("")
        } else {
            value.as_str()
        };
        if !ticket.starts_with(PREFIX) {
            continue;
        }
        let grant = GRANTS
            .lock()
            .map_err(|_| denied)?
            .remove(ticket)
            .ok_or(denied)?;
        if grant.expires <= Instant::now()
            || method != grant.method
            || url != grant.url
            || name != grant.header
            || grant.digest != crate::container_journal::digest(body.as_bytes())
        {
            return Err(denied.into());
        }
        shield.secret = grant.key.as_bytes().to_vec();
        *value = if bearer {
            format!("Bearer {}", grant.key)
        } else {
            grant.key
        };
    }
    if shield.active()
        && (auth_count != 1
            || headers.iter().any(|(name, _)| {
                matches!(
                    name.to_ascii_lowercase().as_str(),
                    "host"
                        | "proxy-authorization"
                        | "connection"
                        | "transfer-encoding"
                        | "content-length"
                )
            }))
    {
        return Err(denied.into());
    }
    Ok(shield)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn gemini_cache_credentials_are_scoped_to_method_and_config() {
        let root = tempfile::tempdir().unwrap();
        let store = PersistentKvStore::from_app_data(root.path()).unwrap();
        let url = format!("{GOOGLE}/cachedContents/test");
        let mint = || issue(&store, "google", &url, "GET", "", Some("fixture".into()));
        assert!(mint().is_err());
        store
            .set(
                "codeghost.provider-config.v1",
                &serde_json::json!({"providers":{"google":{"protocol":"gemini","baseUrl":GOOGLE}}})
                    .to_string(),
            )
            .unwrap();
        let header = || [("x-goog-api-key".to_string(), mint().unwrap())];
        assert!(inject("DELETE", &url, "", &mut header()).is_err());
        assert!(inject("GET", &url, "", &mut header()).unwrap().active());
        assert!(!cache_route(&format!("{url}?updateMask=name"), "PATCH"));
        assert!(cache_route(&format!("{url}?updateMask=ttl"), "PATCH"));
        assert!(!cache_route(&format!("{url}/more"), "DELETE"));
    }

    #[test]
    fn subscription_gateway_binds_loopback_auth_and_group_to_current_endpoint() {
        let root = tempfile::tempdir().unwrap();
        let store = PersistentKvStore::from_app_data(root.path()).unwrap();
        let configure = |local: bool, port: u16| {
            store.set("codeghost.provider-config.v1", &serde_json::json!({"providers":{
                "oneapi-fixture":{"protocol":"responses","subscriptionGateway":"cockpit",
                    "baseUrl":format!("http://127.0.0.1:{port}/v1"),"localAuth":local},
                "oneapi-group":{"parentProviderId":"oneapi-fixture","baseUrl":"http://127.0.0.1:9010/v1",
                    "protocol":"responses","localAuth":true}
            }}).to_string()).unwrap();
        };
        let check = |id: &str, url: &str| destination(&store, id, url, "fixture");
        let url = "http://127.0.0.1:9010/v1/responses";
        configure(false, 9010);
        assert!(check("oneapi-fixture", url).is_err());
        assert!(check("oneapi-group", url).is_err());
        configure(true, 9010);
        assert_eq!(check("oneapi-fixture", url).unwrap(), "authorization");
        assert_eq!(check("oneapi-group", url).unwrap(), "authorization");
        assert!(check("oneapi-fixture", "http://127.0.0.1:9010/v1/chat/completions").is_err());
        assert!(check("oneapi-fixture", "http://127.0.0.1:9011/v1/responses").is_err());
        configure(true, 9011);
        assert!(check("oneapi-group", url).is_err());
        assert!(check("oneapi-group", "http://127.0.0.1:9011/v1/responses").is_ok());
    }

    #[test]
    fn broker_pins_origin_protocol_payload_and_one_use() {
        let root = tempfile::tempdir().unwrap();
        let store = PersistentKvStore::from_app_data(root.path()).unwrap();
        let url = "https://api.openai.com/v1/chat/completions";
        let prepare = |url| {
            issue(
                &store,
                "openai",
                url,
                "POST",
                "{}",
                Some("synthetic-secret".into()),
            )
        };
        assert!(prepare("https://api.openai.com:444/v1/chat/completions").is_err());
        assert!(prepare("https://api.openai.com/v1/messages").is_err());
        let send = |ticket: &str, url: &str, body: &str| {
            inject(
                "POST",
                url,
                body,
                &mut [("authorization".into(), format!("Bearer {ticket}"))],
            )
        };
        let t = prepare(url).unwrap();
        assert!(send(&t, url, "changed").is_err());
        assert!(send(&t, url, "{}").is_err());
        let t = prepare(url).unwrap();
        assert!(send(&t, "https://other.example/v1/chat/completions", "{}").is_err());
        let t = prepare(url).unwrap();
        let mut shield = send(&t, url, "{}").unwrap();
        assert!(send(&t, url, "{}").is_err());
        assert_eq!(shield.push(b"hello synthetic-").unwrap(), b"hello ");
        assert!(shield.push(b"secret").is_err());
        let t = prepare(url).unwrap();
        discard_model_credential(t.clone());
        assert!(send(&t, url, "{}").is_err());
        let t = prepare(url).unwrap();
        GRANTS.lock().unwrap().get_mut(&t).unwrap().expires = Instant::now();
        assert!(send(&t, url, "{}").is_err());
    }
}
