use crate::{code_index_benchmark::source, indexer::IndexState};
use std::{fs, path::Path, time::Instant};

fn disk_bytes(root: &Path) -> u64 {
    fs::read_dir(root).unwrap().map(|entry| {
        let entry = entry.unwrap();
        if entry.file_type().unwrap().is_dir() { disk_bytes(&entry.path()) } else { entry.metadata().unwrap().len() }
    }).sum()
}

#[test]
#[ignore = "任务O万文件本机诊断，必须显式设置全新证据目录；debug结果不冒充release基线"]
fn benchmark_current_ten_thousand_sources_diagnostic() {
    let evidence = std::env::var("CODEGHOST_O_BENCHMARK").expect("需要独立证据目录");
    let evidence = Path::new(&evidence);
    let output = evidence.join("index-performance-current.json");
    assert!(!output.exists(), "不得覆盖既有性能证据");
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
    fs::write(root.join("feature42/login4200.ts"), format!("{}\nexport function renewedSession() {{ return true; }}", source(4200))).unwrap();
    let start = Instant::now();
    let incremental = index.refresh(root).unwrap();
    let incremental_ms = start.elapsed().as_secs_f64() * 1000.0;
    let indexed_bytes = disk_bytes(&root.join(".codeghost/index"));
    let ratio = indexed_bytes as f64 / source_bytes as f64;
    let record = serde_json::json!({"files":cold.files,"sourceBytes":source_bytes,"indexBytes":indexed_bytes,
        "indexRatio":ratio,"coldMs":cold_ms,"incrementalMs":incremental_ms,"queryMs":query_ms,
        "changedFiles":incremental.changed_files,"queryTotal":search.total,"synthetic":true,
        "debugAssertions":cfg!(debug_assertions),"releaseBaselineEquivalent":!cfg!(debug_assertions),
        "sourceTemplateBytes":source(4200).len(),"historicalColdMs":[2600,5320],
        "languages":cold.languages,"boundary":"同任务E一万文件模板；当前构建模式如实记录，不把debug与release比较宣称无退化"});
    fs::write(output, serde_json::to_vec_pretty(&record).unwrap()).unwrap();
    println!("{record}");
    assert_eq!(cold.files, 10_000);
    assert_eq!(incremental.changed_files, 1);
    assert_eq!(search.total, 100);
    assert!(cold_ms < 30_000.0 && incremental_ms < 2000.0 && query_ms < 100.0 && ratio <= 0.5,
        "HARD_GATE_EXCEEDED_STOP: {record}");
}
