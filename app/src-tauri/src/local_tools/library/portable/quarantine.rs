use super::types::MAX_PACKAGE;
use crate::local_tools::{contract::Source, files};
use std::path::Path;

pub struct Quarantine { pub source: Source, _root: files::OutputRoot, _base: files::Pinned, _directory: tempfile::TempDir }
impl Quarantine {
    pub fn create(app_data: &Path, bytes: &[u8]) -> Result<Self, String> {
        if bytes.len() > MAX_PACKAGE { return Err("隔离文件超过 32 MiB".into()); }
        let _parent = files::pin(app_data, true)?;
        let base = app_data.join("tool-quarantine");
        if !base.exists() { std::fs::create_dir(&base).map_err(|error| format!("建立隔离目录失败：{error}"))?; }
        let pinned = files::pin(&base, true)?;
        if std::fs::read_dir(&base).map_err(|_| "隔离目录不可读")?.count() >= 8 {
            return Err(format!("隔离目录达到 8 项；关闭应用后审阅清理旧 cg-open-* 残留再重试：{}", base.display()));
        }
        let directory = tempfile::Builder::new().prefix("cg-open-").tempdir_in(&base).map_err(|_| "创建独立隔离目录失败")?;
        let root = files::output_root(&files::select_output(directory.path())?)?;
        let mut writer = files::Writer::new(&root); writer.write("package.json", bytes)?; writer.verify()?;
        let source = writer.sources()?.remove(0); writer.commit();
        Ok(Self { source, _root: root, _base: pinned, _directory: directory })
    }
    pub fn check(&self) -> Result<(), String> {
        let loaded = files::load(Path::new(&self.source.path), MAX_PACKAGE)?;
        if loaded.source != self.source { return Err("隔离包发生变化；请丢弃并重新选择".into()); }
        Ok(())
    }
}
