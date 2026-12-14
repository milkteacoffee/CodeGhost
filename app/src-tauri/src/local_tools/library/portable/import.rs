use super::{native, quarantine::Quarantine, types::*, verify};
use super::super::{catalog::Catalog, types::Registration};
use crate::local_tools::{contract::{hash, json_bytes, Contract, Destination, Source}, files, session::Operation};
use std::collections::BTreeMap;

pub struct Import {
    pub package: Package, pub package_sha256: String, pub quarantine: Quarantine,
    pub bindings: BTreeMap<String, Source>, pub contract: Contract, pub catalog_revision: String,
    pub proofs: Vec<Proof>, pub verification_id: Option<String>,
}
impl Import {
    pub fn resolve(&self, check: &dyn Fn() -> Result<(), String>) -> Result<BTreeMap<String, Vec<u8>>, String> {
        self.quarantine.check()?; let mut result = BTreeMap::new();
        for blob in &self.package.blobs {
            check()?;
            let bytes = if let Some(content) = &blob.content { content.as_bytes().to_vec() }
                else { files::reload(self.bindings.get(&blob.sha256).ok_or("还有未本机重绑的样本/历史预期")?)?.bytes.clone() };
            if bytes.len() != blob.bytes || hash(&bytes) != blob.sha256 { return Err("本机重绑内容与公开独立预期不符".into()); }
            result.insert(blob.sha256.clone(), bytes);
        }
        check()?; Ok(result)
    }
    pub fn invalidate(&mut self) { self.proofs.clear(); self.verification_id = None; }
    pub fn binding_id(&self, destination: &Destination) -> Result<String, String> {
        Ok(hash(&json_bytes(&(&self.package_sha256, &self.contract, &self.bindings, destination, &self.catalog_revision))?))
    }
    pub fn verify(&mut self, destination: &Destination, operation: &mut Operation) -> Result<(), String> {
        self.invalidate();
        let bytes = self.resolve(&|| operation.check())?;
        let proofs = verify::run(&self.package, &self.contract, &bytes, &|| operation.check())?;
        let id = native::proof_id(&self.binding_id(destination)?, &proofs)?;
        operation.finish()?; self.proofs = proofs;
        if self.proofs.iter().all(|proof| proof.passed) { self.verification_id = Some(id); }
        Ok(())
    }
}
pub struct Commit<'a> { pub import: &'a Import, pub destination: &'a Destination, pub verification_id: &'a str, pub confirmed: bool }
pub fn commit(catalog: &Catalog<'_>, request: Commit<'_>, operation: &mut Operation) -> Result<(Registration, Vec<files::Artifact>), String> {
    let imported = request.import;
    if !request.confirmed || imported.verification_id.as_deref() != Some(request.verification_id) || imported.proofs.is_empty()
        || imported.proofs.iter().any(|proof| !proof.passed) || native::proof_id(&imported.binding_id(request.destination)?, &imported.proofs)? != request.verification_id {
        return Err("本机回归/独立激活确认不存在或已过期".into());
    }
    if catalog.current_revision()? != imported.catalog_revision { return Err("工具库已变化，请丢弃旧审阅并重新导入".into()); }
    let root = files::output_root(request.destination)?;
    files::select_output(std::path::Path::new(&request.destination.path))?;
    let bytes = imported.resolve(&|| operation.check())?;
    let proofs = verify::run(&imported.package, &imported.contract, &bytes, &|| operation.check())?;
    if proofs != imported.proofs { return Err("提交前本机回归结果变化".into()); }
    let mut writer = files::Writer::new(&root);
    for (key, blob) in verify::source_keys(&imported.package) { operation.check()?; writer.write(&format!("{key}.csv"), bytes.get(&blob.sha256).ok_or("缺少迁移内容")?)?; }
    let sources = writer.sources()?.into_iter().map(|source| (source.name.trim_end_matches(".csv").to_string(), source)).collect();
    let mut package = imported.package.clone(); for blob in &mut package.blobs { blob.content = None; }
    let mut manifest = Manifest { schema_version: 1, kind: "imported-csv-v1".into(), package_sha256: imported.package_sha256.clone(), package,
        local_contract: imported.contract.clone(), sources, proofs, candidate_id: String::new(), verification_id: String::new(), destination: request.destination.clone(),
        manifest_path: String::new(), artifacts: writer.artifacts.clone() };
    manifest.candidate_id = native::candidate_id(&manifest)?;
    manifest.verification_id = native::proof_id(&manifest.candidate_id, &manifest.proofs)?;
    let name = format!("tool-{}-v{}-{}.imported.json", manifest.local_contract.tool_id, manifest.package.version, &manifest.candidate_id[..16]);
    manifest.manifest_path = std::path::Path::new(&request.destination.path).join(&name).to_string_lossy().into();
    let encoded = json_bytes(&manifest)?; if encoded.len() > MAX_MANIFEST { return Err("本机迁移清单超过 1 MiB".into()); }
    writer.write(&name, &encoded)?; writer.verify()?;
    let source = writer.sources()?.into_iter().find(|source| source.name == name).ok_or("缺少新清单身份")?;
    let entry = native::registration(&manifest, source);
    operation.commit(|| { catalog.import_copy(&entry, &imported.catalog_revision, imported.package.high_watermark)?; Ok((entry, writer.commit())) })
}
