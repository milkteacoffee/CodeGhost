use rquickjs::{function::Async, AsyncContext, AsyncRuntime, Ctx, Function, Promise};
use std::sync::Arc;
#[path = "../../../app/src-tauri/src/js_runtime/crypto.rs"]
mod host_crypto;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    sync::Notify,
};

async fn invoke<'js>(ctx: Ctx<'js>, name: String) -> rquickjs::Result<String> {
    if name != "get_cwd" {
        return Err(rquickjs::Exception::throw_type(&ctx, "未知原生命令"));
    }
    tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    std::env::current_dir()
        .map(|p| p.to_string_lossy().into_owned())
        .map_err(|_| rquickjs::Exception::throw_message(&ctx, "工作目录不可用"))
}

async fn stream<'js>(
    ctx: Ctx<'js>,
    address: String,
    callback: Function<'js>,
) -> rquickjs::Result<()> {
    // 仅用于此回环夹具；正式 fetch 继续使用统一 HTTP 传输层。
    let address: std::net::SocketAddr = address
        .parse()
        .map_err(|_| rquickjs::Exception::throw_type(&ctx, "地址非法"))?;
    if !address.ip().is_loopback() {
        return Err(rquickjs::Exception::throw_type(&ctx, "原型只允许回环地址"));
    }
    let result: Result<(), String> = async {
        let mut socket = TcpStream::connect(address)
            .await
            .map_err(|e| e.to_string())?;
        socket
            .write_all(b"GET /events HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n")
            .await
            .map_err(|e| e.to_string())?;
        let mut headers = Vec::new();
        loop {
            let byte = socket.read_u8().await.map_err(|e| e.to_string())?;
            headers.push(byte);
            if headers.ends_with(b"\r\n\r\n") {
                break;
            }
            if headers.len() > 4096 {
                return Err("响应头过长".into());
            }
        }
        let mut buffer = [0u8; 1024];
        loop {
            let n = socket.read(&mut buffer).await.map_err(|e| e.to_string())?;
            if n == 0 {
                break;
            }
            let bytes: Vec<u8> = buffer[..n].to_vec();
            callback
                .call::<_, ()>((bytes,))
                .map_err(|e| e.to_string())?;
        }
        Ok(())
    }
    .await;
    result.map_err(|e| rquickjs::Exception::throw_message(&ctx, &e))
}

pub async fn run() -> Result<serde_json::Value, String> {
    let first_seen = Arc::new(Notify::new());
    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| e.to_string())?;
    let address = listener.local_addr().unwrap().to_string();
    let notify = first_seen.clone();
    let server = tokio::spawn(async move {
        let (mut socket, _) = listener.accept().await.unwrap();
        let mut request = [0u8; 1024];
        socket.read(&mut request).await.unwrap();
        socket.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\ndata: first\n\n").await.unwrap();
        // 第二块必须等 JS 消费第一块；一次性缓冲整个响应必然超时。
        notify.notified().await;
        socket
            .write_all(b"data: second\n\ndata: [DONE]\n\n")
            .await
            .unwrap();
    });
    let rt = AsyncRuntime::new().map_err(|e| e.to_string())?;
    rt.set_memory_limit(32 * 1024 * 1024).await;
    let context = AsyncContext::full(&rt).await.map_err(|e| e.to_string())?;
    let expected = std::env::current_dir()
        .unwrap()
        .to_string_lossy()
        .into_owned();
    let result = rquickjs::async_with!(context => |ctx| {
        host_crypto::install(&ctx)?;
        ctx.globals().set("invoke", Function::new(ctx.clone(), Async(invoke))?)?;
        ctx.globals().set("stream", Function::new(ctx.clone(), Async(stream))?)?;
        ctx.globals().set("ackFirst", Function::new(ctx.clone(), move || first_seen.notify_one())?)?;
        ctx.globals().set("address", address)?;
        ctx.globals().set("expected", expected)?;
        let promise: Promise = ctx.eval(r#"
            (async () => {
                const ids = new Set(Array.from({length: 512}, () => crypto.randomUUID()));
                if (ids.size !== 512 || [...ids].some(id => !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id))) throw Error('UUID 校验失败');
                const guard = new Uint8Array(40).fill(173), view = guard.subarray(4, 36);
                if (crypto.getRandomValues(view) !== view || guard.slice(0,4).some(b => b !== 173) || guard.slice(36).some(b => b !== 173) || view.every(b => b === 173)) throw Error('随机字节范围校验失败');
                crypto.getRandomValues(new Uint8Array(0));
                crypto.getRandomValues(new Uint8Array(65536));
                for (const [bad, name] of [[new Uint8Array(65537), 'QuotaExceededError'], [new Float32Array(1), 'TypeMismatchError'], [new DataView(new ArrayBuffer(8)), 'TypeMismatchError'], [[], 'TypeMismatchError']]) {
                    let rejected = false;
                    try { crypto.getRandomValues(bad); } catch(e) { rejected = e.name === name; }
                    if (!rejected) throw Error('随机数无效输入未拒绝');
                }
                const digest = await crypto.subtle.digest({name: 'SHA-256'}, new Uint8Array([0,97,98,99,0]).subarray(1,4));
                if ([...new Uint8Array(digest)].map(b => b.toString(16).padStart(2,'0')).join('') !== 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad') throw Error('SHA-256 校验失败');
                const spoof = new Float32Array(1);
                Object.defineProperty(spoof, Symbol.toStringTag, {value: 'Uint8Array'});
                let spoofRejected = false;
                try { crypto.getRandomValues(spoof); } catch(e) { spoofRejected = e.name === 'TypeMismatchError'; }
                if (!spoofRejected) throw Error('浮点类型伪装未拒绝');
                let unsupported = false;
                try { await crypto.subtle.digest('SHA-1', new Uint8Array()); } catch(e) { unsupported = e.name === 'NotSupportedError'; }
                if (!unsupported) throw Error('未支持的摘要算法未拒绝');
                const pending = invoke('get_cwd');
                if (!(pending instanceof Promise)) throw Error('未返回 Promise');
                if (await pending !== expected) throw Error('工作目录不一致');
                let rejected = false;
                try { await invoke('unknown'); } catch(e) { rejected = /未知原生命令/.test(e.message); }
                if (!rejected) throw Error('异步错误未透传');
                let body = '', chunks = 0;
                await stream(address, bytes => {
                    body += String.fromCharCode(...bytes); chunks++;
                    if (body.includes('data: first\n\n')) ackFirst();
                });
                if (chunks < 2 || body !== 'data: first\n\ndata: second\n\ndata: [DONE]\n\n') throw Error('SSE 分块透传失败');
                return JSON.stringify({invoke: true, promise: true, rejectedPromise: true, sseChunks: chunks, secureCrypto: true});
            })()
        "#)?;
        let report = promise.into_future::<String>().await?;
        let error = ctx.eval::<(), _>("function broken() {\n throw new Error('line-probe');\n}\nbroken();");
        if error.is_ok() { return Err(rquickjs::Exception::throw_message(&ctx, "未触发异常")); }
        let exception = ctx.catch();
        let object = exception.as_object().ok_or(rquickjs::Error::Unknown)?;
        let stack: String = object.get("stack")?;
        Ok::<_, rquickjs::Error>((report, stack))
    }).await.map_err(|e| e.to_string())?;
    server.await.map_err(|e| e.to_string())?;
    if !result.1.contains(":2") {
        return Err(format!("JS 堆栈缺少第 2 行：{}", result.1));
    }
    let mut report: serde_json::Value =
        serde_json::from_str(&result.0).map_err(|e| e.to_string())?;
    report["stack"] = result.1.into();
    report["externalRequests"] = 0.into();
    if let Some(path) = std::env::args().nth(1) {
        let source = std::fs::read_to_string(path).map_err(|e| e.to_string())?;
        let load = context
            .with(|ctx| match ctx.eval::<(), _>(source) {
                Ok(()) => ctx
                    .eval::<String, _>("typeof CodeGhostCore.executeHeadless")
                    .map_err(|e| e.to_string()),
                Err(_) => {
                    let error = ctx.catch();
                    let details = error.as_object().map(|o| {
                        let message = o.get::<_, String>("message").unwrap_or_default();
                        let stack = o.get::<_, String>("stack").unwrap_or_default();
                        format!("{message}\n{stack}")
                    });
                    Err(details.unwrap_or_else(|| format!("{error:?}")))
                }
            })
            .await;
        report["sharedCoreLoad"] = match load {
            Ok(value) => {
                let contract = context.with(|ctx| ctx.eval::<bool, _>(r#"
                    (() => {
                        const request = CodeGhostCore.parseHeadlessRequest(JSON.stringify({prompt:'读取项目',workspace:'fixture'}));
                        const readonly = CodeGhostCore.toolsForHeadless(request);
                        const writable = CodeGhostCore.toolsForHeadless({...request,allowWrite:true});
                        if (request.allowWrite !== false || request.outputFormat !== 'text' || !readonly.includes('read_file') || readonly.includes('exec_command') || readonly.includes('write_file') || !writable.includes('write_file')) throw Error('共享核心默认只读策略不一致');
                        let rejected = false;
                        try { CodeGhostCore.parseHeadlessRequest('{}'); } catch { rejected = true; }
                        if (!rejected) throw Error('共享核心请求校验失效');
                        return true;
                    })()
                "#)).await.map_err(|e| e.to_string())?;
                serde_json::json!({"executeHeadless": value, "requestAndReadOnlyContract": contract})
            }
            Err(error) => serde_json::json!({"requiresHostApi": error}),
        };
    }
    Ok(report)
}
