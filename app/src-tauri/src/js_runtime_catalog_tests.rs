use super::*;
use std::io::{Read, Write};
use std::net::TcpListener;
use std::thread::{self, JoinHandle};

const DUMMY_KEY: &str = "independent-catalog-fixture";

fn catalog_service(status: u16, attempts: usize) -> (String, JoinHandle<Vec<String>>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let base_url = format!("http://{}/v1", listener.local_addr().unwrap());
    let worker = thread::spawn(move || {
        let deadline = Instant::now() + Duration::from_secs(6);
        let mut requests = Vec::new();
        while requests.len() < attempts && Instant::now() < deadline {
            let mut stream = match listener.accept() {
                Ok((stream, _)) => stream,
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                    thread::sleep(Duration::from_millis(2));
                    continue;
                }
                Err(error) => panic!("独立目录服务无法接收请求：{error}"),
            };
            stream.set_nonblocking(false).unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(1)))
                .unwrap();
            let mut bytes = Vec::new();
            let mut buffer = [0; 1024];
            while !bytes.windows(4).any(|part| part == b"\r\n\r\n") && bytes.len() < 32768 {
                let count = stream.read(&mut buffer).unwrap();
                assert_ne!(count, 0);
                bytes.extend_from_slice(&buffer[..count]);
            }
            requests.push(String::from_utf8(bytes).unwrap());
            let body = if status == 200 {
                r#"{"data":[{"id":"catalog-new","context_length":128000}]}"#
            } else {
                "private upstream body"
            };
            write!(stream, "HTTP/1.1 {status} Fixture\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).unwrap();
        }
        requests
    });
    (base_url, worker)
}

fn seed_catalog_config(root: &Path, base_url: &str) -> PersistentKvStore {
    let store = PersistentKvStore::from_app_data(root).unwrap();
    store
        .set(
            "codeghost.provider-config.v1",
            &json!({"providers":{"oneapi":{
                "enabled":true,"baseUrl":base_url,"protocol":"openai","models":["existing"],
                "modelCapabilities":{"existing":{"contextTokens":64000}}
            }}})
            .to_string(),
        )
        .unwrap();
    store
        .set(
            "codeghost.prefs.v1",
            r#"{"providerId":"oneapi","model":"existing","modelSelectionExplicit":true}"#,
        )
        .unwrap();
    store
}

fn refresh_source() -> String {
    // 仅凭据读取使用独立占位值；配置、QuickJS桥接、HTTP和原子存储均走真实实现。
    format!(
        r#"(async()=>{{
        const original=globalThis.invoke;
        globalThis.invoke=(command,args)=>command==='get_api_key'?Promise.resolve({key})
          :command==='list_configured_providers'?Promise.resolve(args.providerIds.map(id=>({{id,has_key:id==='oneapi'}})))
          :original(command,args);
        const request={{operation:'configuration',workspace:'fixture'}};
        const before=await CodeGhostCore.nativeIdeInspect(request);
        try{{
          const after=await CodeGhostCore.nativeIdeInspect({{...request,payload:{{action:'refreshModels',providerId:'oneapi',revision:before.revision}}}});
          return JSON.stringify({{before,after}});
        }}catch(error){{return JSON.stringify({{before,error:String(error)}});}}
    }})()"#,
        key = json!(DUMMY_KEY)
    )
}

#[test]
fn native_catalog_refresh_reaches_relay_http_and_preserves_model_selection() {
    let fixture = tempfile::tempdir().unwrap();
    let (base_url, worker) = catalog_service(200, 1);
    seed_catalog_config(fixture.path(), &base_url);
    let report =
        tauri::async_runtime::block_on(evaluate(&refresh_source(), fixture.path())).unwrap();
    let requests = worker.join().unwrap();
    assert!(report.get("error").is_none(), "{report}");
    assert_eq!(requests.len(), 1);
    assert!(requests[0].starts_with("GET /v1/models HTTP/1.1\r\n"));
    assert!(requests[0]
        .to_lowercase()
        .contains(&format!("authorization: bearer {DUMMY_KEY}\r\n")));
    assert_eq!(report["after"]["current"]["model"], "existing");
    let provider = report["after"]["providers"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["id"] == "oneapi")
        .unwrap();
    assert!(provider["models"]
        .as_array()
        .unwrap()
        .iter()
        .any(|m| m["id"] == "catalog-new"));
    assert_eq!(provider["models"][0]["contextTokens"], 64000);
    assert!(!report.to_string().contains(DUMMY_KEY));
}

#[test]
fn native_catalog_failure_keeps_configuration_and_bounds_transport_retries() {
    for (status, attempts) in [(401, 1), (503, 3)] {
        let fixture = tempfile::tempdir().unwrap();
        let (base_url, worker) = catalog_service(status, attempts);
        let store = seed_catalog_config(fixture.path(), &base_url);
        let before = store.get("codeghost.provider-config.v1").unwrap();
        let report =
            tauri::async_runtime::block_on(evaluate(&refresh_source(), fixture.path())).unwrap();
        assert_eq!(worker.join().unwrap().len(), attempts, "{report}");
        assert!(report["error"]
            .as_str()
            .unwrap()
            .contains(&format!("CATALOG_HTTP_{status}")));
        assert!(!report["error"].as_str().unwrap().contains("private"));
        assert_eq!(store.get("codeghost.provider-config.v1").unwrap(), before);
    }
}

#[test]
fn native_catalog_bridge_rejects_unsafe_addresses_authentication_and_headers() {
    let fixture = tempfile::tempdir().unwrap();
    let source = r#"(async()=>{
        const failures=[];
        for(const args of [
          {providerId:'oneapi',apiKey:'',baseUrl:'https://example.invalid/v1',headers:[]},
          {providerId:'oneapi',apiKey:'dummy',baseUrl:'http://example.invalid/v1',headers:[]},
          {providerId:'local-openai',apiKey:'dummy',baseUrl:'https://example.invalid/v1',headers:[]},
          {providerId:'oneapi',apiKey:'dummy',baseUrl:'http://127.0.0.1:1/v1',headers:['Host: example.invalid']},
          {providerId:'oneapi',apiKey:'dummy',baseUrl:'file:///models',headers:[]}
        ]){
          try{await invoke('discover_model_catalog',args);failures.push('unexpected-success');}
          catch(error){failures.push(String(error));}
        }
        return JSON.stringify(failures);
    })()"#;
    let report = tauri::async_runtime::block_on(evaluate(source, fixture.path())).unwrap();
    let errors = report.as_array().unwrap();
    assert_eq!(errors.len(), 5);
    assert!(errors[0].as_str().unwrap().contains("API Key"), "{report}");
    assert!(errors[2].as_str().unwrap().contains("回环"), "{report}");
    assert!(
        errors[3].as_str().unwrap().contains("CATALOG_INVALID"),
        "{report}"
    );
    assert!(errors
        .iter()
        .all(|e| !e.as_str().unwrap().contains("unexpected-success")));
}
