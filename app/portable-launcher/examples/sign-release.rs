//! 在离线签发环境通过标准输入接收 Ed25519 PKCS#8 DER，仅向标准输出写入公开清单字段。
use codeghost_portable::update::{
    hash_file,
    signature::{ManifestSignature, TARGET},
    DOWNLOAD_URL,
};
use ring::signature::Ed25519KeyPair;
use std::{
    io::Read,
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};

fn main() -> Result<(), String> {
    let args: Vec<_> = std::env::args().skip(1).collect();
    let [exe, version, commit, key_id, expiry] = args.as_slice() else {
        return Err("用法：sign-release <EXE绝对路径> <版本> <完整源码提交> <公钥编号> <过期时间戳秒>，私钥从标准输入读取".into());
    };
    let sha256 = hash_file(Path::new(exe))?;
    let issued_at = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| "本机时间无效")?
        .as_secs();
    let mut proof = ManifestSignature {
        key_id: key_id.clone(),
        source_commit: commit.clone(),
        target: TARGET.into(),
        issued_at,
        expires_at: expiry.parse().map_err(|_| "过期时间无效")?,
        signature: String::new(),
    };
    let bytes = proof.message(version, &sha256)?;
    let mut input = Vec::new();
    std::io::stdin()
        .take(4097)
        .read_to_end(&mut input)
        .map_err(|_| "读取签发输入失败")?;
    // OpenSSL 和 Node 导出不附公钥的 PKCS#8 v1；ring 从种子推导公钥。
    // v2 附带的公钥仍须与推导值一致。
    let pair = Ed25519KeyPair::from_pkcs8_maybe_unchecked(&input);
    input.fill(0);
    let sig = pair.map_err(|_| "签发输入无效")?.sign(&bytes);
    proof.signature = sig
        .as_ref()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    println!(
        "{}",
        serde_json::json!({"published":true,"channel":"preview","version":version,
        "format":"portable-exe","signed":false,"download_url":DOWNLOAD_URL,"sha256":sha256,"manifest_signature":proof})
    );
    Ok(())
}
