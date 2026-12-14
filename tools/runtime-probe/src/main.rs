//! 任务 L 的独立可行性原型；不替换正式编排器、不访问外部供应商。
#[cfg(feature = "quickjs")]
mod probe;

#[tokio::main(flavor = "current_thread")]
async fn main() {
    #[cfg(feature = "quickjs")]
    match tokio::time::timeout(std::time::Duration::from_secs(10), probe::run()).await {
        Ok(Ok(report)) => println!("{report}"),
        result => {
            eprintln!("原型验收失败：{result:?}");
            std::process::exit(1);
        }
    }
    #[cfg(not(feature = "quickjs"))]
    println!("{}", serde_json::json!({"baseline": true}));
}
#[cfg(test)]
#[path = "../../../app/src-tauri/src/persistent_kv_process_lock.rs"]
mod persistent_kv_process_lock;
