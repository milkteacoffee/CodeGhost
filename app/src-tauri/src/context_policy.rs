//! 项目级检索偏好只作用于本地自动索引和代码检索，不授予文件或终端权限。
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{io::{Read, Write}, path::{Path, PathBuf}};

const MAX_POLICY_BYTES: u64 = 32 * 1024;
pub const DEFAULT_IGNORES: &str = "node_modules/\n.env\n.env.*\n*.env\ndist/\n*.lock";

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields, rename_all = "camelCase")]
pub struct ContextPolicy {
    pub algorithm: String,
    pub deduplicate: bool,
    pub threshold: f32,
    pub ignore_rules: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_encoding: Option<String>,
}

impl Default for ContextPolicy {
    fn default() -> Self {
        Self { algorithm: "keyword".into(), deduplicate: true, threshold: 0.0, ignore_rules: DEFAULT_IGNORES.into(), source_encoding: None }
    }
}

fn policy_path(root: &Path, create: bool) -> Result<PathBuf, String> {
    let folder = root.join(".codeghost");
    if create && !folder.exists() { std::fs::create_dir(&folder).map_err(|_| "无法创建项目设置目录")?; }
    for path in [&folder, &folder.join("context.json")] {
        match std::fs::symlink_metadata(path) {
            Ok(info) if super::is_link(&info) => return Err("项目检索设置不允许符号链接或重解析点".into()),
            Ok(_) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => return Err("无法读取项目检索设置".into()),
        }
    }
    Ok(folder.join("context.json"))
}

fn raw_policy(root: &Path) -> Result<Option<Vec<u8>>, String> {
    let path = policy_path(root, false)?;
    let file = match std::fs::File::open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err("无法读取项目检索设置".into()),
    };
    let mut bytes = Vec::new();
    file.take(MAX_POLICY_BYTES + 1).read_to_end(&mut bytes).map_err(|_| "无法读取项目检索设置")?;
    if bytes.len() as u64 > MAX_POLICY_BYTES { return Err("项目检索设置超过32KiB".into()); }
    Ok(Some(bytes))
}

/// 损坏设置显式失败，不能退回默认后泄露已排除的源码。
pub fn load(root: &Path) -> Result<ContextPolicy, String> {
    let policy = match raw_policy(root)? {
        Some(bytes) => serde_json::from_slice(&bytes).map_err(|_| "项目检索设置损坏，原文件已保留")?,
        None => ContextPolicy::default(),
    };
    validate(&policy)?;
    Ok(policy)
}

pub fn revision(root: &Path) -> Result<String, String> {
    Ok(format!("{:x}", Sha256::digest(raw_policy(root)?.unwrap_or_default())))
}

pub fn validate(policy: &ContextPolicy) -> Result<(), String> {
    if let Some(label) = &policy.source_encoding { crate::encoded_text::charset(label)?; }
    if !matches!(policy.algorithm.as_str(), "keyword" | "syntax") {
        return Err("当前仅支持全文关键词或语法符号检索；尚未配置向量引擎".into());
    }
    if !policy.threshold.is_finite() || !(0.0..=1.0).contains(&policy.threshold) { return Err("相关度阈值必须在0到1之间".into()); }
    if policy.ignore_rules.len() > 16 * 1024 || policy.ignore_rules.lines().count() > 128 {
        return Err("忽略规则最多128行、16KiB".into());
    }
    for line in policy.ignore_rules.lines().map(str::trim) {
        if line.len() > 512 || line.starts_with('!') || line.chars().any(|c| c.is_control()) {
            return Err("忽略规则只支持排除模式，每行最多512字符".into());
        }
    }
    matcher(root_placeholder(), policy)?;
    Ok(())
}

fn root_placeholder() -> &'static Path { Path::new(".") }

pub fn matcher(root: &Path, policy: &ContextPolicy) -> Result<ignore::gitignore::Gitignore, String> {
    let mut builder = ignore::gitignore::GitignoreBuilder::new(root);
    for line in DEFAULT_IGNORES.lines().chain(policy.ignore_rules.lines()) {
        builder.add_line(None, line).map_err(|_| "忽略规则格式无效")?;
    }
    builder.build().map_err(|_| "忽略规则格式无效".into())
}

/// 按完整前像修订保存；调用方持有项目写租约，避免双端覆盖。
pub fn save(root: &Path, policy: ContextPolicy, expected: &str) -> Result<(), String> {
    validate(&policy)?;
    if revision(root)? != expected { return Err("检索设置已被另一端修改，请刷新后重试".into()); }
    let target = policy_path(root, true)?;
    let mut temporary = tempfile::NamedTempFile::new_in(target.parent().ok_or("设置目录无效")?)
        .map_err(|_| "无法写入项目检索设置")?;
    temporary.write_all(&serde_json::to_vec_pretty(&policy).map_err(|_| "设置编码失败")?).map_err(|_| "无法保存检索设置")?;
    temporary.as_file().sync_all().map_err(|_| "无法保存检索设置")?;
    temporary.persist(target).map_err(|_| "无法更新检索设置")?;
    Ok(())
}
