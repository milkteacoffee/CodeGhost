//! 原生 fetch 的流式底层。逐块等待 JS 消费，不把 SSE 缓冲成完整响应。
#[cfg(test)]
#[path = "http_error_tests.rs"]
mod error_tests;
use base64::Engine;
use rquickjs::{function::Async, Ctx, Function, Promise};
use serde::Deserialize;
use serde_json::json;
use std::time::Duration;
use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, Mutex,
    },
};

#[derive(Default)]
pub(super) struct Lifetime {
    stopped: AtomicBool,
    active: std::sync::atomic::AtomicUsize,
    changed: tokio::sync::Notify,
}
impl Lifetime {
    pub fn stop(&self) { self.stopped.store(true, Ordering::Release); self.changed.notify_waiters(); }
    pub fn active(&self) -> bool { self.active.load(Ordering::Acquire) != 0 }
}
struct ActiveFetch(Arc<Lifetime>);
impl Drop for ActiveFetch {
    fn drop(&mut self) { self.0.active.fetch_sub(1, Ordering::AcqRel); }
}
async fn scoped_fetch<'js>(lifetime: Arc<Lifetime>, ctx: Ctx<'js>, raw: String, callback: Function<'js>) -> rquickjs::Result<()> {
    lifetime.active.fetch_add(1, Ordering::AcqRel);
    let _guard = ActiveFetch(lifetime.clone());
    tokio::select! {
        biased;
        _ = async {
            loop {
                let notified = lifetime.changed.notified();
                if lifetime.stopped.load(Ordering::Acquire) { break; }
                notified.await;
            }
        } => Err(rquickjs::Exception::throw_message(&ctx, "HTTP 宿主已停止")),
        result = fetch(ctx.clone(), raw, callback) => result,
    }
}

#[derive(Default)]
struct Requests {
    next: AtomicU64,
    active: Mutex<HashMap<String, Arc<RequestState>>>,
}

#[derive(Default)]
struct RequestState {
    cancelled: AtomicBool,
    started: AtomicBool,
}

struct RequestGuard(Arc<Requests>, String);
impl Drop for RequestGuard {
    fn drop(&mut self) {
        if let Ok(mut active) = self.0.active.lock() {
            active.remove(&self.1);
        }
    }
}

#[derive(Deserialize)]
struct Request {
    url: String,
    method: String,
    #[serde(default)]
    headers: Vec<(String, String)>,
    #[serde(default)]
    body: Option<String>,
    #[serde(default, rename = "bodyBase64")]
    body_base64: Option<String>,
    #[serde(default, rename = "insecureHttpOrigin")]
    insecure_http_origin: Option<String>,
}

fn checked(
    request: &Request,
) -> Result<(reqwest::Url, reqwest::Method, reqwest::header::HeaderMap), String> {
    let url = reqwest::Url::parse(&request.url).map_err(|_| "请求 URL 无效")?;
    let loopback = url
        .host_str()
        .and_then(|host| {
            host.trim_matches(['[', ']'])
                .parse::<std::net::IpAddr>()
                .ok()
        })
        .is_some_and(|ip| ip.is_loopback());
    // Gemini SSE需要固定alt=sse。仅放行准确POST格式参数，不允许认证或任意查询字段。
    let model_stream_format = request.method == "POST" && url.query() == Some("alt=sse")
        && url.path().rsplit_once("/models/").and_then(|(_, tail)| tail.strip_suffix(":streamGenerateContent"))
            .is_some_and(|model| !model.is_empty() && model.len() <= 160 && model.as_bytes()[0].is_ascii_alphanumeric()
                && model.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"._-".contains(&byte)));
    let approved_http = url.scheme() == "http"
        && (url.query().is_none() || model_stream_format) && url.fragment().is_none()
        && (loopback || request.insecure_http_origin.as_deref() == Some(url.origin().ascii_serialization().as_str()));
    if url.host_str().is_none() || (url.scheme() != "https" && !approved_http)
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err("请求必须使用无内嵌凭据的 HTTPS，或已确认来源的 HTTP".into());
    }
    let method =
        reqwest::Method::from_bytes(request.method.as_bytes()).map_err(|_| "HTTP 方法无效")?;
    if method == reqwest::Method::CONNECT || method == reqwest::Method::TRACE {
        return Err("不允许该 HTTP 方法".into());
    }
    if request
        .body
        .as_ref()
        .is_some_and(|body| body.len() > 24 * 1024 * 1024)
    {
        return Err("请求体超过 24 MiB 上限".into());
    }
    if request.body.is_some() && request.body_base64.is_some() {
        return Err("请求体不能同时包含文本和二进制".into());
    }
    if request
        .body_base64
        .as_ref()
        .is_some_and(|body| body.len() > 32 * 1024 * 1024)
    {
        return Err("二进制请求体超过上限".into());
    }
    if request.headers.len() > 64 {
        return Err("请求头超过 64 项上限".into());
    }
    let mut headers = reqwest::header::HeaderMap::new();
    for (name, value) in &request.headers {
        if name.len() > 256 || value.len() > 16 * 1024 {
            return Err("请求头过长".into());
        }
        let name = reqwest::header::HeaderName::from_bytes(name.as_bytes())
            .map_err(|_| "请求头名称无效")?;
        if [
            "host",
            "content-length",
            "transfer-encoding",
            "connection",
            "proxy-authorization",
        ]
        .contains(&name.as_str())
        {
            return Err("不允许覆盖传输控制请求头".into());
        }
        let value = reqwest::header::HeaderValue::from_str(value).map_err(|_| "请求头值无效")?;
        headers.append(name, value);
    }
    Ok((url, method, headers))
}

async fn event(callback: &Function<'_>, value: serde_json::Value) -> rquickjs::Result<()> {
    let promise: Promise = callback.call((value.to_string(),))?;
    promise.into_future::<()>().await
}

async fn fetch<'js>(ctx: Ctx<'js>, raw: String, callback: Function<'js>) -> rquickjs::Result<()> {
    if raw.len() > 34 * 1024 * 1024 {
        return Err(rquickjs::Exception::throw_range(&ctx, "请求参数过长"));
    }
    let mut request: Request = serde_json::from_str(&raw)
        .map_err(|_| rquickjs::Exception::throw_type(&ctx, "请求参数无效"))?;
    let mut shield=crate::model_broker::inject(&request.method,&request.url,request.body.as_deref().unwrap_or(""),&mut request.headers)
        .map_err(|e|rquickjs::Exception::throw_type(&ctx,&e))?;
    if shield.active() && request.body_base64.is_some(){return Err(rquickjs::Exception::throw_type(&ctx,"模型凭据仅允许文本请求"));}
    let (url, method, headers) =
        checked(&request).map_err(|error| rquickjs::Exception::throw_type(&ctx, &error))?;
    // 回环服务必须直连：系统代理可能在客户端取消后继续持有到本地服务的连接。
    // 公网 HTTPS 仍沿用系统代理；仅对已解析的回环 IP 禁用代理，不信任域名字符串。
    let loopback = url.host_str().and_then(|host| host.trim_matches(['[', ']']).parse::<std::net::IpAddr>().ok())
        .is_some_and(|ip| ip.is_loopback());
    let builder = reqwest::Client::builder();
    let builder = if loopback { builder.no_proxy() }
        else if shield.active(){builder.no_proxy().dns_resolver(Arc::new(crate::web_fetch::PublicDns))} else { builder };
    let client = builder
        // 每次 fetch 独立持有客户端，不复用连接；取消后不能把连接留给后台空闲池。
        .pool_max_idle_per_host(0)
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(12))
        .timeout(Duration::from_secs(900))
        .build()
        .map_err(|_| rquickjs::Exception::throw_message(&ctx, "无法初始化 HTTP 客户端"))?;
    let mut request_builder = client.request(method, url).headers(headers)
        .header(reqwest::header::CONNECTION, "close");
    if let Some(body) = request.body {
        request_builder = request_builder.body(body);
    } else if let Some(encoded) = request.body_base64 {
        let body = base64::engine::general_purpose::STANDARD
            .decode(encoded)
            .map_err(|_| rquickjs::Exception::throw_type(&ctx, "二进制请求编码无效"))?;
        if body.len() > 24 * 1024 * 1024 {
            return Err(rquickjs::Exception::throw_range(
                &ctx,
                "请求体超过 24 MiB 上限",
            ));
        }
        request_builder = request_builder.body(body);
    }
    let mut response = request_builder
        .send()
        .await
        .map_err(|error| rquickjs::Exception::throw_message(
            &ctx, &crate::http_provider_transport::transport_failure(error),
        ))?;
    let headers: Vec<_> = response
        .headers()
        .iter()
        .filter(|(_,v)| shield.safe(v.as_bytes()))
        .map(|(name, value)| {
            (
                name.as_str(),
                String::from_utf8_lossy(value.as_bytes()).into_owned(),
            )
        })
        .collect();
    event(
        &callback,
        json!({"kind":"headers", "status":response.status().as_u16(), "headers":headers}),
    )
    .await?;
    let mut total = 0usize;
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| rquickjs::Exception::throw_message(&ctx, "HTTP 响应流中断"))?
    {
        total = total.saturating_add(chunk.len());
        if total > 32 * 1024 * 1024 {
            return Err(rquickjs::Exception::throw_range(
                &ctx,
                "响应体超过 32 MiB 上限",
            ));
        }
        let filtered=shield.push(&chunk).map_err(|e|rquickjs::Exception::throw_message(&ctx,&e))?;
        for bytes in filtered.chunks(16 * 1024) {
            event(&callback, json!({"kind":"data", "bytes":bytes})).await?;
        }
    }
    let tail=shield.finish();
    if !tail.is_empty(){event(&callback,json!({"kind":"data","bytes":tail})).await?;}
    event(&callback, json!({"kind":"done"})).await
}

pub fn install<'js>(ctx: &Ctx<'js>, lifetime: Arc<Lifetime>) -> rquickjs::Result<()> {
    ctx.globals().set(
        "__codeghostBodyBase64",
        Function::new(
            ctx.clone(),
            |ctx: Ctx<'js>, bytes: rquickjs::TypedArray<'js, u8>| {
                let bytes = bytes
                    .as_bytes()
                    .ok_or_else(|| rquickjs::Exception::throw_type(&ctx, "请求体缓冲区已分离"))?;
                if bytes.len() > 24 * 1024 * 1024 {
                    return Err(rquickjs::Exception::throw_range(
                        &ctx,
                        "请求体超过 24 MiB 上限",
                    ));
                }
                Ok(base64::engine::general_purpose::STANDARD.encode(bytes))
            },
        )?,
    )?;
    // 同步预留 ID，让“调用后立即 abort”也不会丢失；取消只影响本次请求。
    let requests = Arc::new(Requests::default());
    let reserve = requests.clone();
    ctx.globals().set(
        "__codeghostNewFetch",
        Function::new(ctx.clone(), move |ctx: Ctx<'_>| {
            let mut active = reserve
                .active
                .lock()
                .map_err(|_| rquickjs::Exception::throw_message(&ctx, "HTTP 请求状态不可用"))?;
            if active.len() >= 64 {
                return Err(rquickjs::Exception::throw_range(
                    &ctx,
                    "并发 HTTP 请求超过 64 项",
                ));
            }
            let id = reserve.next.fetch_add(1, Ordering::Relaxed).to_string();
            active.insert(id.clone(), Arc::new(RequestState::default()));
            Ok(id)
        })?,
    )?;
    let abort = requests.clone();
    ctx.globals().set(
        "__codeghostAbortFetch",
        Function::new(ctx.clone(), move |id: String| {
            if let Ok(mut active) = abort.active.lock() {
                if let Some(signal) = active.remove(&id) {
                    signal.cancelled.store(true, Ordering::Release);
                }
            }
        })?,
    )?;
    let controlled_lifetime = lifetime.clone();
    ctx.globals().set(
        "__codeghostFetchControlled",
        Function::new(
            ctx.clone(),
            Async(
                move |ctx: Ctx<'js>, id: String, raw: String, callback: Function<'js>| {
                    let requests = requests.clone();
                    let lifetime = controlled_lifetime.clone();
                    async move {
                        let signal = requests
                            .active
                            .lock()
                            .ok()
                            .and_then(|active| active.get(&id).cloned());
                        let Some(signal) = signal else {
                            return Err(rquickjs::Exception::throw_message(
                                &ctx,
                                "HTTP 请求已取消或无效",
                            ));
                        };
                        if signal.started.swap(true, Ordering::AcqRel) {
                            return Err(rquickjs::Exception::throw_message(
                                &ctx,
                                "HTTP 请求 ID 不可重复执行",
                            ));
                        }
                        let _guard = RequestGuard(requests, id);
                        tokio::select! {
                            biased;
                            _ = async {
                                while !signal.cancelled.load(Ordering::Acquire) {
                                    tokio::time::sleep(Duration::from_millis(5)).await;
                                }
                            } => Err(rquickjs::Exception::throw_message(&ctx, "HTTP 请求已取消")),
                            result = scoped_fetch(lifetime, ctx.clone(), raw, callback) => result,
                        }
                    }
                },
            ),
        )?,
    )?;
    ctx.globals().set(
        "__codeghostFetch",
        Function::new(ctx.clone(), Async(move |ctx: Ctx<'js>, raw: String, callback: Function<'js>| {
            scoped_fetch(lifetime.clone(), ctx, raw, callback)
        }))?,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::{Read, Write},
        net::TcpListener,
        time::Instant,
    };

    #[test]
    fn fetch_preserves_error_status_json_and_post_body() {
        post_fixture(None);
    }

    #[test]
    fn fetch_sends_exact_binary_buffer_and_subview_bytes() {
        for body in [
            "new Uint8Array([0,255,128,1]).buffer",
            "new Uint8Array([9,0,255,128,1,9]).subarray(1,5)",
            "new DataView(new Uint8Array([9,0,255,128,1,9]).buffer,1,4)",
        ] {
            post_fixture(Some(body));
        }
    }

    fn post_fixture(binary_expression: Option<&str>) {
        let binary = binary_expression.is_some();
        let directory = tempfile::tempdir().unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let url =
            serde_json::to_string(&format!("http://{}/", listener.local_addr().unwrap())).unwrap();
        let server = std::thread::spawn(move || {
            let deadline = Instant::now() + Duration::from_secs(4);
            let mut socket = loop {
                match listener.accept() {
                    Ok((socket, _)) => break socket,
                    Err(error)
                        if error.kind() == std::io::ErrorKind::WouldBlock
                            && Instant::now() < deadline =>
                    {
                        std::thread::sleep(Duration::from_millis(5))
                    }
                    Err(error) => panic!("未收到 POST 请求：{error}"),
                }
            };
            socket.set_nonblocking(false).unwrap();
            socket
                .set_read_timeout(Some(Duration::from_secs(2)))
                .unwrap();
            socket
                .set_write_timeout(Some(Duration::from_secs(2)))
                .unwrap();
            let mut header = Vec::new();
            while !header.ends_with(b"\r\n\r\n") {
                let mut byte = [0];
                socket.read_exact(&mut byte).unwrap();
                header.push(byte[0]);
                assert!(header.len() < 8192);
            }
            let header = String::from_utf8(header).unwrap();
            assert!(header.starts_with("POST / HTTP/1.1"));
            if binary {
                assert!(
                    !header.to_lowercase().contains("content-type:"),
                    "二进制不能误标为文本"
                );
            } else {
                assert!(header
                    .to_lowercase()
                    .contains("content-type: application/json"));
            }
            let length: usize = header
                .lines()
                .find_map(|line| {
                    line.to_lowercase()
                        .strip_prefix("content-length:")
                        .map(|v| v.trim().parse().unwrap())
                })
                .unwrap();
            assert!(length < 1024);
            let mut body = vec![0; length];
            socket.read_exact(&mut body).unwrap();
            if binary {
                assert_eq!(body, vec![0, 255, 128, 1]);
            } else {
                assert_eq!(String::from_utf8(body).unwrap(), "{\"prompt\":\"鹈鹕🚲\"}");
            }
            let response = "{\"error\":\"请求过多\"}";
            write!(socket,"HTTP/1.1 429 Too Many Requests\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",response.len(),response).unwrap();
        });
        let body_expression = binary_expression.unwrap_or("JSON.stringify({prompt:'鹈鹕🚲'})");
        let headers_expression = if binary {
            "{}"
        } else {
            "{'Content-Type':'application/json'}"
        };
        let source = format!(
            r#"(async()=>{{
            const requestBody={body_expression};
            const pending=fetch({url},{{method:'POST',headers:{headers_expression},body:requestBody}});
            if(requestBody instanceof ArrayBuffer)new Uint8Array(requestBody).fill(7);
            else if(ArrayBuffer.isView(requestBody))new Uint8Array(requestBody.buffer).fill(7);
            const response=await pending;
            let immutable=false;try{{response.headers.set('x-test','changed');}}catch{{immutable=true;}}
            return JSON.stringify({{status:response.status,ok:response.ok,immutable,body:await response.json()}});
        }})()"#
        );
        let result =
            tauri::async_runtime::block_on(super::super::evaluate(&source, directory.path()));
        server.join().unwrap();
        assert_eq!(
            result.unwrap(),
            json!({"status":429,"ok":false,"immutable":true,"body":{"error":"请求过多"}})
        );
    }

    #[test]
    fn native_fetch_forwards_only_explicit_model_transport_consent() {
        let directory = tempfile::tempdir().unwrap();
        let source = r#"(async()=>{
            let captured;
            globalThis.__codeghostFetchControlled=async(id,raw,callback)=>{
                captured=JSON.parse(raw);
                await callback(JSON.stringify({kind:'headers',status:200,headers:[]}));
                await callback(JSON.stringify({kind:'done'}));
            };
            const response=await fetch('http://relay.example.test:8080/v1/chat/completions',{
                method:'POST',body:'{}',insecureHttpOrigin:'http://relay.example.test:8080'
            });
            await response.text();
            return JSON.stringify(captured);
        })()"#;
        let value = tauri::async_runtime::block_on(super::super::evaluate(source, directory.path())).unwrap();
        assert_eq!(value["insecureHttpOrigin"], "http://relay.example.test:8080");
        let request: Request = serde_json::from_value(value).unwrap();
        assert!(checked(&request).is_ok());
    }

    #[test]
    fn validates_transport_without_disclosing_or_sending_credentials() {
        let mut request = Request {
            url: "https://example.com/v1".into(),
            method: "POST".into(),
            headers: vec![],
            body: None,
            body_base64: None,
            insecure_http_origin: None,
        };
        assert!(checked(&request).is_ok());
        for url in [
            "http://example.com",
            "file:///tmp/test",
            "https://name:secret@example.com/",
        ] {
            request.url = url.into();
            assert!(checked(&request).is_err());
        }
        request.url = "http://relay.example.test:8080/v1/chat/completions".into();
        assert!(checked(&request).is_err());
        request.insecure_http_origin = Some("http://relay.example.test:8080".into());
        assert!(checked(&request).is_ok());
        for url in ["http://relay.example.test/v1", "http://other.example.test:8080/v1",
            "http://user:secret@relay.example.test:8080/v1", "http://relay.example.test:8080/v1?key=secret",
            "http://relay.example.test:8080/v1#fragment"] {
            request.url = url.into();
            assert!(checked(&request).is_err());
        }
        request.insecure_http_origin = None;
        request.url = "http://127.0.0.1:1234/".into();
        assert!(checked(&request).is_ok());
        request.headers = vec![("X-Test".into(), "test\r\nInjected: bad".into())];
        assert!(checked(&request).is_err());
        request.headers = vec![("Host".into(), "other.example".into())];
        assert!(checked(&request).is_err());
    }

    #[test]
    fn native_http_allows_only_exact_post_gemini_stream_format_query_for_approved_origin() {
        let mut request = Request {url:"http://relay.example.test:8080/v1beta/models/gemini-test:streamGenerateContent?alt=sse".into(),
            method:"POST".into(),headers:vec![],body:None,body_base64:None,insecure_http_origin:None};
        assert!(checked(&request).is_err(),"格式参数不授予HTTP来源权限");
        request.insecure_http_origin=Some("http://relay.example.test:8080".into());assert!(checked(&request).is_ok());
        let valid=request.url.clone();
        request.method="GET".into();assert!(checked(&request).is_err());request.method="POST".into();
        for invalid in ["?alt=sse&key=secret","?alt=sse&alt=sse","?alt=%73se","?alt=json","?token=secret","?alt=sse#fragment"] {
            request.url=valid.replace("?alt=sse",invalid);assert!(checked(&request).is_err(),"{invalid}");
        }
        request.url=valid.replace(":streamGenerateContent",":generateContent");assert!(checked(&request).is_err());
        request.url=valid.replace("gemini-test","gemini%2Fother");assert!(checked(&request).is_err());
        request.url=valid.replace("relay.example.test:8080","127.0.0.1:8080");request.insecure_http_origin=None;assert!(checked(&request).is_ok());
    }

    #[test]
    fn real_sse_waits_for_js_to_consume_first_chunk() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().to_owned();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let url = format!("http://{}/events", listener.local_addr().unwrap());
        let expected = "data: 鹈鹕🚲\n\ndata: [DONE]\n\n";
        let server = std::thread::spawn(move || {
            let deadline = Instant::now() + Duration::from_secs(4);
            let mut socket = loop {
                match listener.accept() {
                    Ok((socket, _)) => break socket,
                    Err(e)
                        if e.kind() == std::io::ErrorKind::WouldBlock
                            && Instant::now() < deadline =>
                    {
                        std::thread::sleep(Duration::from_millis(5))
                    }
                    Err(e) => panic!("未收到夹具请求：{e}"),
                }
            };
            socket.set_nonblocking(false).unwrap();
            socket
                .set_read_timeout(Some(Duration::from_secs(2)))
                .unwrap();
            socket
                .set_write_timeout(Some(Duration::from_secs(2)))
                .unwrap();
            let mut request = Vec::new();
            while !request.ends_with(b"\r\n\r\n") {
                let mut byte = [0];
                socket.read_exact(&mut byte).unwrap();
                request.push(byte[0]);
                assert!(request.len() < 8192);
            }
            write!(socket,"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", expected.len()).unwrap();
            socket.write_all(&expected.as_bytes()[..8]).unwrap();
            let store = crate::persistent_kv::PersistentKvStore::from_app_data(&root).unwrap();
            while store.get("codeghost.http-ack").unwrap().is_none() && Instant::now() < deadline {
                std::thread::sleep(Duration::from_millis(5));
            }
            assert!(
                store.get("codeghost.http-ack").unwrap().is_some(),
                "JS 未消费首块，疑似缓冲整个响应"
            );
            socket.write_all(&expected.as_bytes()[8..]).unwrap();
        });
        let source = format!(
            r#"(async()=>{{
            let chunks=0,body='',status=0,done=false; const decoder=new TextDecoder();
            const response=await fetch({url}); status=response.status;
            if(response.headers.get('content-type')!=='text/event-stream') throw Error('响应头丢失');
            const reader=response.body.getReader();
            for(;;){{const item=await reader.read(); if(item.done){{done=true;break;}}
                chunks++; body+=decoder.decode(item.value,{{stream:true}});
                await invoke('persistent_kv_set',{{key:'codeghost.http-ack',value:'seen'}});
            }}
            body+=decoder.decode(); reader.releaseLock();
            if(!response.bodyUsed) throw Error('流读取未标记 bodyUsed');
            return JSON.stringify({{chunks,body,status,done}});
        }})()"#,
            url = serde_json::to_string(&url).unwrap()
        );
        let result =
            tauri::async_runtime::block_on(super::super::evaluate(&source, directory.path()));
        server.join().unwrap();
        let result = result.unwrap();
        assert_eq!(result["body"], expected);
        assert_eq!(result["status"], 200);
        assert_eq!(result["done"], true);
        assert!(result["chunks"].as_u64().unwrap() >= 2);
    }

    #[test]
    fn cancellation_closes_live_http_stream() {
        cancellation_fixture(false, false);
    }

    #[test]
    fn request_cancellation_closes_socket_and_preserves_runtime() {
        cancellation_fixture(true, false);
    }

    #[test]
    fn fetch_abort_signal_closes_socket_and_rejects_body() {
        cancellation_fixture(true, true);
    }

    fn cancellation_fixture(per_request: bool, standard: bool) {
        use std::sync::{
            atomic::{AtomicBool, Ordering},
            Arc,
        };
        let directory = tempfile::tempdir().unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let url =
            serde_json::to_string(&format!("http://{}/", listener.local_addr().unwrap())).unwrap();
        let cancelled = Arc::new(AtomicBool::new(false));
        let signal = cancelled.clone();
        let server = std::thread::spawn(move || {
            let deadline = Instant::now() + Duration::from_secs(4);
            let mut socket = loop {
                match listener.accept() {
                    Ok((socket, _)) => break socket,
                    Err(e)
                        if e.kind() == std::io::ErrorKind::WouldBlock
                            && Instant::now() < deadline =>
                    {
                        std::thread::sleep(Duration::from_millis(5))
                    }
                    Err(e) => panic!("未收到取消夹具请求：{e}"),
                }
            };
            socket.set_nonblocking(false).unwrap();
            socket
                .set_read_timeout(Some(Duration::from_secs(2)))
                .unwrap();
            socket
                .set_write_timeout(Some(Duration::from_secs(2)))
                .unwrap();
            let mut request = Vec::new();
            while !request.ends_with(b"\r\n\r\n") {
                let mut byte = [0];
                socket.read_exact(&mut byte).unwrap();
                request.push(byte[0]);
                assert!(request.len() < 8192);
            }
            socket.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: 100000\r\n\r\ndata: first\n\n").unwrap();
            std::thread::sleep(Duration::from_millis(30));
            if !per_request {
                signal.store(true, Ordering::Release);
            }
            let mut byte = [0];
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
                result => panic!("取消后连接仍未关闭：{result:?}"),
            }
        });
        let source = if standard {
            format!(
                r#"(async()=>{{
                const controller=new AbortController(); const reason=new Error('用户停止流');
                const response=await fetch({url},{{signal:controller.signal}}); const reader=response.body.getReader();
                const first=await reader.read(); controller.abort(reason);
                let rejected=false;try{{await reader.read();}}catch(error){{rejected=error===reason;}}
                reader.releaseLock(); await invoke('persistent_kv_set',{{key:'codeghost.after-abort',value:'alive'}});
                return JSON.stringify({{received:!first.done,rejected,alive:await invoke('persistent_kv_get',{{key:'codeghost.after-abort'}})}});
            }})()"#
            )
        } else if per_request {
            format!(
                r#"(async()=>{{
                const id=__codeghostNewFetch(); let received=false, rejected=false, duplicateRejected=false;
                const controller=new AbortController();
                controller.signal.addEventListener('abort',()=>__codeghostAbortFetch(id),{{once:true}});
                try {{ await __codeghostFetchControlled(id,JSON.stringify({{url:{url},method:'GET'}}),async raw=>{{
                    if(JSON.parse(raw).kind==='headers') {{
                        try {{ await __codeghostFetchControlled(id,'{{}}',async()=>{{}}); }}
                        catch(error) {{ duplicateRejected=error.message.includes('重复'); }}
                    }}
                    if(JSON.parse(raw).kind==='data') {{ received=true; controller.abort(); }}
                }}); }} catch(error) {{ rejected=error.message.includes('取消'); }}
                await invoke('persistent_kv_set',{{key:'codeghost.after-abort',value:'alive'}});
                return JSON.stringify({{received,rejected,duplicateRejected,alive:await invoke('persistent_kv_get',{{key:'codeghost.after-abort'}})}});
            }})()"#
            )
        } else {
            format!("(async()=>{{await __codeghostFetch(JSON.stringify({{url:{url},method:'GET'}}),async()=>{{}});return 'null';}})()")
        };
        let result = tauri::async_runtime::block_on(super::super::evaluate_controlled(
            &source,
            directory.path(),
            cancelled,
            Duration::from_secs(5),
        ));
        eprintln!("HTTP cancellation fixture result: {result:?}");
        server.join().unwrap();
        if per_request {
            let result = result.unwrap();
            assert_eq!(result["received"], true);
            assert_eq!(result["rejected"], true);
            if !standard {
                assert_eq!(result["duplicateRejected"], true);
            }
            assert_eq!(result["alive"], "alive");
        } else {
            assert!(result.unwrap_err().contains("用户中断"));
        }
    }

    #[test]
    fn response_drop_closes_idle_peer_without_js() {
        // 独立于 QuickJS 检查底层传输：服务端不再发送数据，丢弃响应也必须关闭连接。
        for _ in 0..12 {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let url = format!("http://{}/", listener.local_addr().unwrap());
            let server = std::thread::spawn(move || {
                let (mut socket, _) = listener.accept().unwrap();
                socket.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
                let mut request = Vec::new();
                while !request.ends_with(b"\r\n\r\n") {
                    let mut byte = [0];
                    socket.read_exact(&mut byte).unwrap();
                    request.push(byte[0]);
                }
                socket.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 100000\r\n\r\nfirst").unwrap();
                let mut byte = [0];
                match socket.read(&mut byte) {
                    Ok(0) => (),
                    Err(error) if matches!(error.kind(), std::io::ErrorKind::ConnectionReset | std::io::ErrorKind::ConnectionAborted) => (),
                    other => panic!("传输层丢弃响应后仍未关闭：{other:?}"),
                }
            });
            tauri::async_runtime::block_on(async {
                let client = reqwest::Client::builder().no_proxy().pool_max_idle_per_host(0).build().unwrap();
                let mut response = client.get(url).header("Connection", "close").send().await.unwrap();
                assert!(response.chunk().await.unwrap().is_some());
                tokio::time::sleep(Duration::from_millis(20)).await;
                drop(response);
                drop(client);
            });
            server.join().unwrap();
        }
    }

    #[test]
    fn immediate_cancel_and_failed_requests_release_slots() {
        let directory = tempfile::tempdir().unwrap();
        let source = r#"(async()=>{
            for(let i=0;i<100;i++) {
                const id=__codeghostNewFetch(); __codeghostAbortFetch(id);
                try { await __codeghostFetchControlled(id,'{}',async()=>{}); throw new Error('未拒绝'); }
                catch(error) { if(!error.message.includes('取消')) throw error; }
                const failed=__codeghostNewFetch();
                try { await __codeghostFetchControlled(failed,'{}',async()=>{}); throw new Error('未拒绝'); }
                catch(error) { if(!error.message.includes('参数无效')) throw error; }
            }
            const ids=Array.from({length:64},()=>__codeghostNewFetch());
            let limited=false; try { __codeghostNewFetch(); } catch(error) { limited=error instanceof RangeError; }
            ids.forEach(__codeghostAbortFetch);
            const id=__codeghostNewFetch(); __codeghostAbortFetch(id);
            return JSON.stringify({limited});
        })()"#;
        let result =
            tauri::async_runtime::block_on(super::super::evaluate(source, directory.path()))
                .unwrap();
        assert_eq!(result["limited"], true);
    }
}
