//! Shared observation stamps include dependency edits even when content scans omit them.
#[cfg(not(windows))]
use notify::{RecommendedWatcher,RecursiveMode,Watcher};
use std::{collections::BTreeMap,path::{Component,Path,PathBuf},sync::{Arc,Mutex,OnceLock,atomic::{AtomicBool,AtomicU64,Ordering}}};
use sha2::{Digest,Sha256};
#[cfg(windows)]
#[path = "verification_watch_windows.rs"]
mod windows;
#[cfg(windows)]
type VerificationWatcher = windows::ContentWatcher;
#[cfg(not(windows))]
type VerificationWatcher = RecommendedWatcher;
struct Observation { _watcher:VerificationWatcher, identity:[u8;32], revision:Arc<AtomicU64>, failed:Arc<AtomicBool> }
static WATCHES:OnceLock<Mutex<BTreeMap<PathBuf,Observation>>>=OnceLock::new();
fn relevant(root:&Path,path:&Path)->bool{
    let Ok(relative)=path.strip_prefix(root) else{return true};
    let mut parts = relative.components().peekable();
    while let Some(part) = parts.next() {
        let Component::Normal(name) = part else { continue };
        if matches!(name.to_str(), Some(".git"|"target"|"dist"|"build"|"coverage"|".cache"|".next"|"__pycache__")) {
            return false;
        }
        // 仅排除证据目录；同名普通文件、删除后类型未知的路径继续保守失效。
        if name == ".dgb-local" && (parts.peek().is_some() || path.is_dir()) { return false; }
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_test_evidence_does_not_invalidate_source_but_dependencies_do() {
        let root = Path::new("workspace");
        assert!(!relevant(root, &root.join(".dgb-local/check/report.json")));
        assert!(!relevant(root, &root.join("app/.dgb-local/check/report.json")));
        assert!(relevant(root, &root.join("src/main.ts")));
        assert!(relevant(root, &root.join("node_modules/dependency/index.js")));
        assert!(relevant(root, &root.join("package-lock.json")));
        assert!(relevant(root, &root.join(".codeghost/rules.md")));
        assert!(relevant(root, &root.join(".dgb-local.ts")));
        assert!(relevant(root, &root.join(".dgb-local")));
    }
}
pub fn stamp(root:&Path)->Result<String,String>{
    let mut watches=WATCHES.get_or_init(||Mutex::new(BTreeMap::new())).lock().map_err(|_|"验证监听不可用")?;
    if watches.get(root).is_some_and(|v|v.failed.load(Ordering::SeqCst)){watches.remove(root);return Err("验证监听失效，不能沿用证据".into());}
    if !watches.contains_key(root){
        if watches.len()>=32{if let Some(key)=watches.keys().next().cloned(){watches.remove(&key);}}
        let revision=Arc::new(AtomicU64::new(1));let changed=revision.clone();
        let failed=Arc::new(AtomicBool::new(false));let errors=failed.clone();let path=root.to_owned();
        #[cfg(windows)]
        let watcher = windows::ContentWatcher::new(&path, changed, errors)?;
        #[cfg(not(windows))]
        let watcher = {
        let mut watcher=notify::recommended_watcher(move|event:notify::Result<notify::Event>|{
            match event{Ok(e)=>{if !e.kind.is_access()&&e.paths.iter().any(|p|relevant(&path,p)){changed.fetch_add(1,Ordering::SeqCst);}},Err(_)=>{errors.store(true,Ordering::SeqCst);}}
        }).map_err(|_|"无法监听验证文件活动")?;
        watcher.watch(root,RecursiveMode::Recursive).map_err(|_|"无法建立验证监听")?;
        watcher
        };
        let mut identity=[0;32];getrandom::fill(&mut identity).map_err(|_|"无法生成验证监听身份")?;
        watches.insert(root.to_owned(),Observation{_watcher:watcher,identity,revision,failed});
    }
    let current=watches.get(root).ok_or("验证监听不可用")?;
    let mut hash=Sha256::new();hash.update(current.identity);hash.update(current.revision.load(Ordering::SeqCst).to_le_bytes());
    Ok(format!("{:x}",hash.finalize()))
}
