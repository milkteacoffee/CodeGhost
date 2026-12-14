use std::{fs, path::Path, time::Instant};
use crate::indexer::IndexState;

pub(crate) fn source(module: usize) -> String {
    format!(r#"export interface Request{module} {{ userId: string; token: string; active: boolean; attempts: number; }}
export interface Response{module} {{ accepted: boolean; reason: string; timestamp: number; }}
const maximumAttempts = 5;
const minimumTokenLength = 12;
// 用户登录校验：检查访问令牌、账号状态与重试次数，不记录用户凭据。
export function validateUserLogin{module}(request: Request{module}): Response{module} {{
  if (!request.active) {{
    return {{ accepted: false, reason: 'inactive account', timestamp: Date.now() }};
  }}
  if (request.attempts > maximumAttempts) {{
    return {{ accepted: false, reason: 'retry budget exceeded', timestamp: Date.now() }};
  }}
  const accepted = request.token.length >= minimumTokenLength && request.userId.trim().length > 0;
  return {{ accepted, reason: accepted ? 'validated' : 'invalid request', timestamp: Date.now() }};
}}
export async function prepareSession{module}(request: Request{module}) {{
  const response = validateUserLogin{module}(request);
  if (!response.accepted) {{ throw new Error(response.reason); }}
  const session = {{ userId: request.userId, createdAt: response.timestamp, permissions: ['read'] }};
  return session;
}}
export function collectMetrics{module}(requests: Request{module}[]) {{
  const accepted = requests.filter(request => validateUserLogin{module}(request).accepted);
  const rejected = requests.length - accepted.length;
  return {{ accepted: accepted.length, rejected, total: requests.length }};
}}
export function normalizeRequest{module}(userId: string, token: string): Request{module} {{
  return {{ userId: userId.trim(), token, active: true, attempts: 0 }};
}}
"#)
}

fn disk_bytes(root: &Path) -> u64 {
    fs::read_dir(root).unwrap().map(|entry| {
        let entry = entry.unwrap();
        if entry.file_type().unwrap().is_dir() { disk_bytes(&entry.path()) } else { entry.metadata().unwrap().len() }
    }).sum()
}

#[test]
#[ignore = "真实一万文件release性能验收，需显式配置证据目录"]
fn benchmark_ten_thousand_sources() {
    assert!(!cfg!(debug_assertions), "必须使用release测量性能");
    let evidence = std::env::var("CODEGHOST_E_BENCHMARK").expect("需要证据目录");
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path();
    let mut source_bytes = 0u64;
    for module in 0..10_000 {
        let directory = root.join(format!("feature{}", module / 100));
        fs::create_dir_all(&directory).unwrap();
        let content = source(module);
        source_bytes += content.len() as u64;
        fs::write(directory.join(format!("login{module}.ts")), content).unwrap();
    }
    let index = IndexState::default();
    let start = Instant::now();
    let cold = index.refresh(root).unwrap();
    let cold_ms = start.elapsed().as_secs_f64() * 1000.0;
    let start = Instant::now();
    let search = index.search_code(root, "用户登录校验在哪", "feature42", 5).unwrap();
    let query_ms = start.elapsed().as_secs_f64() * 1000.0;
    let start = Instant::now();
    let rescanned = index.search_code_with_refresh(root, "用户登录校验在哪", "feature42", 5, true).unwrap();
    let content_refresh_ms = start.elapsed().as_secs_f64() * 1000.0;
    assert_eq!(rescanned.total, search.total);
    assert_eq!(serde_json::to_value(&rescanned.items).unwrap(), serde_json::to_value(&search.items).unwrap());
    fs::write(root.join("feature42/login4200.ts"), format!("{}\nexport function renewedSession() {{ return true; }}", source(4200))).unwrap();
    let start = Instant::now();
    let incremental = index.refresh(root).unwrap();
    let incremental_ms = start.elapsed().as_secs_f64() * 1000.0;
    let indexed_bytes = disk_bytes(&root.join(".codeghost/index"));
    let ratio = indexed_bytes as f64 / source_bytes as f64;
    let record = serde_json::json!({"files":cold.files,"sourceBytes":source_bytes,"indexBytes":indexed_bytes,
        "indexRatio":ratio,"coldMs":cold_ms,"incrementalMs":incremental_ms,"queryMs":query_ms,"contentRefreshMs":content_refresh_ms,
        "changedFiles":incremental.changed_files,"queryTotal":search.total,"synthetic":true,"sourceTemplateBytes":source(4200).len()});
    fs::write(Path::new(&evidence).join("index-performance.json"), serde_json::to_vec_pretty(&record).unwrap()).unwrap();
    println!("{record}");
    assert_eq!(cold.files, 10_000);
    assert_eq!(incremental.changed_files, 1);
    assert_eq!(search.total, 100);
    assert!(cold_ms < 30_000.0 && incremental_ms < 2000.0 && query_ms < 100.0 && ratio <= 0.5,
        "HARD_GATE_EXCEEDED_STOP: {record}");
}
