use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

pub const PREFIX: &str = ".codeghost/knowledge/";
pub const MAX_BYTES: usize = 128 * 1024;
pub const MAX_DOCUMENTS: usize = 512;
pub const MAX_TOTAL_BYTES: usize = 8 * 1024 * 1024;

pub fn hash(bytes: &[u8]) -> String { format!("{:x}", Sha256::digest(bytes)) }

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Category { Decision, Pitfall, Concept, Convention }

impl Category {
    pub fn name(self) -> &'static str {
        match self { Self::Decision => "decision", Self::Pitfall => "pitfall", Self::Concept => "concept", Self::Convention => "convention" }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Revision {
    pub workspace_identity: String,
    pub directory_identity: String,
    pub file_identity: String,
    pub modified_ns: String,
    pub sha256: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Draft { pub title: String, pub category: Category, pub content: String }

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Document {
    pub path: String,
    #[serde(flatten)]
    pub draft: Draft,
    pub revision: Revision,
    pub metadata_inferred: bool,
}

pub fn filename(title: &str) -> Result<String, String> {
    validate_title(title)?;
    let slug: String = title.chars().filter(|letter| letter.is_alphanumeric() || *letter == '-').take(32).collect();
    let slug = if slug.is_empty() { "note" } else { &slug };
    Ok(format!("{PREFIX}{slug}-{}.md", &hash(title.to_lowercase().as_bytes())[..16]))
}

fn validate_title(title: &str) -> Result<(), String> {
    if title != title.trim() || title.is_empty() || title.chars().count() > 100 || title.chars().any(char::is_control) {
        return Err("知识标题需为1–100个字符，不能有首尾空白或控制字符".into());
    }
    Ok(())
}

pub fn encode(draft: &Draft) -> Result<String, String> {
    validate_title(&draft.title)?;
    if draft.content.trim().is_empty() || draft.content.contains('\0') { return Err("知识正文不能为空或包含NUL".into()); }
    let text = format!("<!-- codeghost-knowledge:{} -->\n# {}\n\n{}", draft.category.name(), draft.title, draft.content);
    if text.len() > MAX_BYTES { return Err("单份知识不能超过128KiB".into()); }
    Ok(text)
}

pub fn decode(path: String, raw: &str, revision: Revision) -> Document {
    let mut lines = raw.splitn(3, '\n');
    let marker = lines.next().unwrap_or("").trim_end_matches('\r');
    let title = lines.next().unwrap_or("").trim_end_matches('\r').strip_prefix("# ");
    let category = [Category::Decision, Category::Pitfall, Category::Concept, Category::Convention].into_iter()
        .find(|category| marker == format!("<!-- codeghost-knowledge:{} -->", category.name()));
    if let (Some(category), Some(title), Some(body)) = (category, title, lines.next()) {
        if validate_title(title).is_ok() {
            return Document { path, draft: Draft { title: title.into(), category, content: body.strip_prefix("\r\n").or_else(|| body.strip_prefix('\n')).unwrap_or(body).into() }, revision, metadata_inferred: false };
        }
    }
    let title = raw.lines().find_map(|line| line.strip_prefix("# ")).filter(|title| validate_title(title).is_ok())
        .unwrap_or_else(|| path.strip_prefix(PREFIX).unwrap_or(&path).strip_suffix(".md").unwrap_or("未命名知识")).to_string();
    Document { path, draft: Draft { title, category: Category::Concept, content: raw.into() }, revision, metadata_inferred: true }
}

pub fn validate_path(path: &str) -> Result<&str, String> {
    let name = path.strip_prefix(PREFIX).ok_or("只能访问.codeghost/knowledge内的Markdown")?;
    let stem = name.strip_suffix(".md").ok_or("知识文件必须使用.md扩展名")?;
    let reserved = stem.split('.').next().unwrap_or("").to_ascii_lowercase();
    if stem.is_empty() || name.chars().count() > 180 || name.starts_with('.') || stem.ends_with(['.', ' '])
        || name.chars().any(|letter| letter.is_control() || "\\/:*?\"<>|".contains(letter))
        || matches!(reserved.as_str(), "con" | "prn" | "aux" | "nul")
        || (reserved.len() == 4 && (reserved.starts_with("com") || reserved.starts_with("lpt")) && reserved.as_bytes()[3].is_ascii_digit()) {
        return Err("知识路径必须是单层规范Markdown文件名，拒绝别名和路径穿越".into());
    }
    Ok(name)
}

pub fn reject_generic_write(root: &std::path::Path, target: &std::path::Path) -> Result<(), String> {
    let parts: Vec<_> = target.strip_prefix(root).unwrap_or(target).components().take(2)
        .map(|part| part.as_os_str().to_string_lossy().to_ascii_lowercase()).collect();
    if parts == [".codeghost", "knowledge"] {
        return Err("项目知识不能用普通文件工具写入、替换或删除；请在知识库逐次确认并检查冲突".into());
    }
    Ok(())
}
