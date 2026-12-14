use super::{valid_hash, valid_version, Release, UpdateResult, DOWNLOAD_URL};
use ring::signature::{UnparsedPublicKey, ED25519};
use serde::{Deserialize, Serialize};
use std::time::{SystemTime, UNIX_EPOCH};

pub const TARGET: &str = "windows-x86_64";
const INVALID: &str = "发布清单签名无效，已停止更新";

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct ManifestSignature {
    pub key_id: String,
    pub source_commit: String,
    pub target: String,
    pub issued_at: u64,
    pub expires_at: u64,
    pub signature: String,
}

struct PinnedKey {
    id: &'static str,
    public_key: [u8; 32],
    valid_from: u64,
    valid_until: u64,
}

// 两个二进制编译同一张表。仅未启用独立验签的预览构建使用 None。
// 启用后设为 Some(&[...])，先随旧钥发布新钥，撤销全部时用 Some(&[])。
const TRUST: Option<&[PinnedKey]> = None;

impl ManifestSignature {
    // 独立签发程序与客户端共用唯一编码。所有可变字段均限制为无分隔符的 ASCII。
    pub fn message(&self, version: &str, sha256: &str) -> UpdateResult<Vec<u8>> {
        if !valid_version(version)
            || !valid_hash(sha256)
            || self.target != TARGET
            || self.source_commit.len() != 40
            || !lower_hex(&self.source_commit)
            || self.key_id.is_empty()
            || self.key_id.len() > 64
            || !self
                .key_id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
            || self.issued_at >= self.expires_at
        {
            return Err(INVALID.into());
        }
        Ok(format!(
            "codeghost-update-ed25519-v1\ncodeghost\npreview\nportable-exe\npublished\nunsigned-pe\n{TARGET}\n{DOWNLOAD_URL}\n{version}\n{sha256}\n{}\n{}\n{}\n{}\n",
            self.source_commit, self.key_id, self.issued_at, self.expires_at
        ).into_bytes())
    }
}

fn lower_hex(value: &str) -> bool {
    value
        .bytes()
        .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}

pub(super) fn verify(release: &Release) -> UpdateResult<()> {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| "本机时间无效")?
        .as_secs();
    verify_at(release, TRUST, now)
}

fn verify_at(release: &Release, keys: Option<&[PinnedKey]>, now: u64) -> UpdateResult<()> {
    let Some(keys) = keys else {
        return if release.manifest_signature.is_none() {
            Ok(())
        } else {
            Err("当前版本没有可核对该签名的内置公钥，请核实发布渠道".into())
        };
    };
    let proof = release
        .manifest_signature
        .as_ref()
        .ok_or("当前版本要求独立发布签名，官网清单缺少签名")?;
    let mut matches = keys.iter().filter(|key| key.id == proof.key_id);
    let key = matches.next().ok_or("发布公钥不在当前版本的信任列表中")?;
    if matches.next().is_some()
        || proof.issued_at < key.valid_from
        || proof.issued_at > now
        || now >= proof.expires_at
        || proof.expires_at > key.valid_until
        || proof.signature.len() != 128
        || !lower_hex(&proof.signature)
    {
        return Err(INVALID.into());
    }
    let mut signature = [0u8; 64];
    for (index, byte) in signature.iter_mut().enumerate() {
        let offset = index * 2;
        *byte =
            u8::from_str_radix(&proof.signature[offset..offset + 2], 16).map_err(|_| INVALID)?;
    }
    UnparsedPublicKey::new(&ED25519, key.public_key)
        .verify(
            &proof.message(&release.version, &release.sha256)?,
            &signature,
        )
        .map_err(|_| INVALID.into())
}

#[cfg(test)]
#[path = "update_signature_tests.rs"]
mod tests;
