use crate::Result;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashSet;

pub const MAX_ARCHIVE_BYTES: usize = 80_000_000;
pub const MAX_MANIFEST_BYTES: usize = 8_000_000;
pub const MAX_FILES: usize = 20_000;
pub const MAX_FILE_BYTES: u64 = 200_000_000;
pub const MAX_EXPANDED_BYTES: u64 = 600_000_000;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Asset {
    pub path: String,
    pub bytes: u64,
    pub sha256: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Source {
    pub commit: String,
    pub sha256: String,
    pub files: usize,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RuntimeIdentity {
    pub product_id: String,
    pub engine: String,
    pub version: String,
    pub protocol_version: u32,
    pub capabilities: Vec<String>,
    pub max_run_seconds: u64,
    pub network_requests: u32,
}

impl RuntimeIdentity {
    pub fn validate(&self) -> Result<()> {
        let version: Vec<_> = self.version.split('.').collect();
        if self.product_id != "cn.modelghost.codeghost"
            || self.engine != "CodeGhost"
            || self.protocol_version != 1
            || version.len() != 4
            || version.iter().any(|part| {
                part.is_empty() || part.len() > 10 || !part.bytes().all(|b| b.is_ascii_digit())
            })
            || self.network_requests != 0
            || !(1..=86400).contains(&self.max_run_seconds)
            || self.capabilities.len() > 64
            || self.capabilities.iter().any(|item| {
                item.is_empty()
                    || item.len() > 64
                    || !item.bytes().all(|b| b.is_ascii_lowercase() || b == b'-')
            })
            || ["inspect", "configuration", "history", "model-route"]
                .iter()
                .any(|required| !self.capabilities.iter().any(|item| item == required))
        {
            return Err("单文件CLI公开身份无效".into());
        }
        Ok(())
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Manifest {
    pub schema_version: u32,
    pub platform: String,
    pub profile: String,
    pub archive_sha256: String,
    pub archive_bytes: u64,
    pub inner_executable_sha256: String,
    pub inner_source: Source,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub runtime_info: Option<RuntimeIdentity>,
    pub release_accepted: bool,
    pub files: Vec<Asset>,
}

pub struct Payload<'archive> {
    pub archive: &'archive [u8],
    pub manifest: Manifest,
}

pub fn hash(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

pub fn valid_hash(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|character| character.is_ascii_hexdigit())
}

pub fn valid_path(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 240
        && value.split('/').all(|part| {
            let device = part.split('.').next().unwrap_or("").to_ascii_lowercase();
            let reserved = ["con", "prn", "aux", "nul"].contains(&device.as_str())
                || ["com", "lpt"].iter().any(|prefix| {
                    device.strip_prefix(prefix).is_some_and(|suffix| {
                        matches!(
                            suffix,
                            "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
                        )
                    })
                });
            !part.is_empty()
                && !reserved
                && part != "."
                && part != ".."
                && !part.ends_with(['.', ' '])
                && !part.chars().any(char::is_control)
                && !part
                    .bytes()
                    .any(|character| b"\\:*?\"<>|".contains(&character))
        })
}

impl Manifest {
    pub fn validate(&self) -> Result<()> {
        if let Some(identity) = &self.runtime_info {
            identity.validate()?;
        }
        if self.schema_version != 1
            || self.platform != "windows-x64"
            || self.profile != "windows-system"
            || self.release_accepted
            || !valid_hash(&self.archive_sha256)
            || self.archive_sha256 != self.archive_sha256.to_ascii_lowercase()
            || self.archive_bytes == 0
            || self.archive_bytes > MAX_ARCHIVE_BYTES as u64
            || !valid_hash(&self.inner_executable_sha256)
            || !valid_hash(&self.inner_source.sha256)
            || self.inner_source.commit.len() != 40
            || self.inner_source.files == 0
            || !self
                .inner_source
                .commit
                .bytes()
                .all(|character| character.is_ascii_hexdigit())
            || self.files.is_empty()
            || self.files.len() > MAX_FILES
        {
            return Err("单文件载荷的身份、平台或体积合同无效".into());
        }
        let mut names = HashSet::new();
        let mut total = 0u64;
        for asset in &self.files {
            if !valid_path(&asset.path)
                || !valid_hash(&asset.sha256)
                || asset.bytes > MAX_FILE_BYTES
                || !names.insert(asset.path.to_lowercase())
            {
                return Err("单文件载荷包含不安全路径、重复文件或无效散列".into());
            }
            total = total.checked_add(asset.bytes).ok_or("载荷大小溢出")?;
        }
        for asset in &self.files {
            let mut path = asset.path.as_str();
            while let Some((parent, _)) = path.rsplit_once('/') {
                if names.contains(&parent.to_lowercase()) {
                    return Err("载荷文件与目录冲突".into());
                }
                path = parent;
            }
        }
        let executable = self
            .files
            .iter()
            .find(|asset| asset.path == "CodeGhost.exe");
        if total > MAX_EXPANDED_BYTES
            || executable.map(|asset| asset.sha256.as_str())
                != Some(self.inner_executable_sha256.as_str())
            || !self
                .files
                .iter()
                .any(|asset| asset.path == "portable-runtime.json")
            || !self
                .files
                .iter()
                .any(|asset| asset.path == "runtimes/node/node.exe")
        {
            return Err("单文件载荷不完整或解压大小超限".into());
        }
        Ok(())
    }
}

impl<'archive> Payload<'archive> {
    pub fn parse(archive: &'archive [u8], manifest: &[u8]) -> Result<Self> {
        if archive.len() > MAX_ARCHIVE_BYTES || manifest.len() > MAX_MANIFEST_BYTES {
            return Err("内置载荷或清单超出安全限制".into());
        }
        let manifest: Manifest =
            serde_json::from_slice(manifest).map_err(|_| "内置载荷清单无法解析")?;
        manifest.validate()?;
        if archive.len() as u64 != manifest.archive_bytes
            || hash(archive) != manifest.archive_sha256
        {
            return Err("内置载荷完整性校验失败，请重新下载完整的单文件免安装版".into());
        }
        Ok(Self { archive, manifest })
    }
}

#[cfg(test)]
#[path = "model_tests.rs"]
mod tests;
