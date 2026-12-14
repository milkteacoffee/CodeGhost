use super::{format, types::*, verify};
use super::super::types::{now, Registration};
use crate::local_tools::{contract::{hash, json_bytes, Contract}, files};
use std::collections::{BTreeMap, HashSet};
use std::path::Path;

pub struct Validated { pub manifest: Manifest, _assets: Vec<files::Loaded>, _root: files::OutputRoot }
pub fn local_contract(package: &Package, tool_id: &str, name: &str) -> Result<Contract, String> {
    let mut contract = package.contract.clone(); contract.tool_id = tool_id.into(); contract.name = name.into(); contract.validate()?; Ok(contract)
}
pub fn candidate_id(manifest: &Manifest) -> Result<String, String> {
    Ok(hash(&json_bytes(&(&manifest.package_sha256, &manifest.package, &manifest.local_contract, &manifest.sources, &manifest.destination))?))
}
pub fn proof_id(candidate_id: &str, proofs: &[Proof]) -> Result<String, String> { Ok(hash(&json_bytes(&(candidate_id, proofs))?)) }
impl Validated {
    pub fn cases(&self) -> Result<Vec<super::super::maintenance::types::Case>, String> { verify::cases(&self.manifest.package, &self.manifest.sources) }
}
pub fn registration(manifest: &Manifest, source: crate::local_tools::contract::Source) -> Registration {
    Registration { id: source.sha256.clone(), manifest: source, root: manifest.destination.clone(), tool_id: manifest.local_contract.tool_id.clone(),
        version: manifest.package.version, candidate_id: manifest.candidate_id.clone(), verification_id: manifest.verification_id.clone(),
        contract: manifest.local_contract.clone(), registered_at: now() }
}
pub fn registered(entry: &Registration, check: &dyn Fn() -> Result<(), String>) -> Result<Validated, String> {
    check()?; let manifest_file = files::load(Path::new(&entry.manifest.path), MAX_MANIFEST)?;
    if manifest_file.source != entry.manifest { return Err("本机迁移清单身份改变".into()); }
    let manifest: Manifest = serde_json::from_slice(&manifest_file.bytes).map_err(|_| "本机迁移清单结构无效")?;
    format::validate(&manifest.package)?;
    if manifest.schema_version != 1 || manifest.kind != "imported-csv-v1" || !format::digest(&manifest.package_sha256)
        || manifest.package.blobs.iter().any(|blob| blob.content.is_some()) || manifest.manifest_path != entry.manifest.path
        || manifest.local_contract != local_contract(&manifest.package, &entry.tool_id, &entry.contract.name)?
        || manifest.candidate_id != candidate_id(&manifest)? || manifest.verification_id != proof_id(&manifest.candidate_id, &manifest.proofs)? {
        return Err("本机迁移合同、授权或验证身份损坏".into());
    }
    let current = registration(&manifest, manifest_file.source.clone());
    if current.id != entry.id || current.root != entry.root || current.contract != entry.contract || current.version != entry.version
        || current.candidate_id != entry.candidate_id || current.verification_id != entry.verification_id { return Err("迁移登记身份不符".into()); }
    let root = files::output_root(&manifest.destination)?;
    let parent = Path::new(&root.destination.path);
    if !Path::new(&entry.manifest.path).parent().is_some_and(|path| super::super::assets::same_path(path, parent))
        || manifest.artifacts.len() != verify::source_keys(&manifest.package).len() || manifest.sources.len() != verify::source_keys(&manifest.package).len() {
        return Err("迁移资产目录或数量不符".into());
    }
    let mut assets = Vec::new(); let mut bytes = BTreeMap::new(); let mut names = HashSet::new();
    for (key, blob) in verify::source_keys(&manifest.package) {
        check()?; let source = manifest.sources.get(&key).ok_or("缺少本机样本")?;
        let path = Path::new(&source.path);
        if !path.parent().is_some_and(|path| super::super::assets::same_path(path, parent))
            || path.file_name().and_then(|name| name.to_str()) != Some(format!("{key}.csv").as_str()) || !names.insert(key) { return Err("迁移样本路径越界或重复".into()); }
        let loaded = files::reload(source)?;
        if source.sha256 != blob.sha256 || source.bytes != blob.bytes || !manifest.artifacts.iter().any(|artifact|
            artifact.path == source.path && artifact.sha256 == source.sha256 && artifact.bytes == source.bytes) { return Err("迁移样本清单/散列不符".into()); }
        bytes.insert(blob.sha256.clone(), loaded.bytes.clone()); assets.push(loaded);
    }
    let proofs = verify::run(&manifest.package, &manifest.local_contract, &bytes, check)?;
    if proofs != manifest.proofs || proofs.iter().any(|proof| !proof.passed) { return Err("本机迁移样本重新校验失败".into()); }
    assets.push(manifest_file); check()?; Ok(Validated { manifest, _assets: assets, _root: root })
}
