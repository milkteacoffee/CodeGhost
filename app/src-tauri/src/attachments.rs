use base64::{engine::general_purpose::STANDARD, Engine as _};
use regex::Regex;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, VecDeque},
    fs,
    io::{Read, Write},
    panic::AssertUnwindSafe,
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock},
};
use zip::ZipArchive;

const MAX_TEXT_BYTES: u64 = 2 * 1024 * 1024;
const MAX_IMAGE_BYTES: u64 = 10 * 1024 * 1024;
const MAX_AUDIO_BYTES: u64 = 25 * 1024 * 1024;
const MAX_GENERATED_VIDEO_PREVIEW_BYTES: u64 = 16 * 1024 * 1024;
const MAX_REGISTERED_VIDEO_ARTIFACTS: usize = 128;
const MAX_GENERATED_VIDEO_WRITE_BYTES: usize = 32 * 1024 * 1024;
const MAX_GENERATED_VIDEO_BASE64_BYTES: usize = MAX_GENERATED_VIDEO_WRITE_BYTES.div_ceil(3) * 4;
#[derive(Clone, Debug, PartialEq, Eq)]
struct GeneratedVideoIdentity {
    size: u64,
    mime: String,
    sha256: String,
}
static GENERATED_VIDEO_ARTIFACTS: OnceLock<
    Mutex<(HashMap<PathBuf, GeneratedVideoIdentity>, VecDeque<PathBuf>)>,
> = OnceLock::new();
const MAX_DOCUMENT_BYTES: u64 = 10 * 1024 * 1024;
const MAX_DOCUMENT_XML_BYTES: u64 = 8 * 1024 * 1024;
const MAX_EXTRACTED_TEXT_BYTES: usize = 2 * 1024 * 1024;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentData {
    name: String,
    path: String,
    kind: &'static str,
    mime: String,
    size: u64,
    content: String,
}

fn attachment_type(path: &Path) -> Option<(&'static str, &'static str, u64, &'static str)> {
    let extension = path.extension()?.to_string_lossy().to_ascii_lowercase();
    let image = match extension.as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        _ => None,
    };
    if let Some(mime) = image {
        return Some(("image", mime, MAX_IMAGE_BYTES, "image"));
    }
    let audio = match extension.as_str() {
        "mp3" => Some("audio/mpeg"),
        "wav" => Some("audio/wav"),
        "m4a" => Some("audio/mp4"),
        "ogg" => Some("audio/ogg"),
        _ => None,
    };
    if let Some(mime) = audio {
        return Some(("audio", mime, MAX_AUDIO_BYTES, "audio"));
    }
    let text = crate::source_files::is_text_extension(&extension);
    if text {
        return Some(("text", "text/plain", MAX_TEXT_BYTES, "text"));
    }
    match extension.as_str() {
        "pdf" => Some(("text", "application/pdf", MAX_DOCUMENT_BYTES, "pdf")),
        "docx" => Some((
            "text",
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            MAX_DOCUMENT_BYTES,
            "docx",
        )),
        "xlsx" => Some((
            "text",
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            MAX_DOCUMENT_BYTES,
            "xlsx",
        )),
        "pptx" => Some((
            "text",
            "application/vnd.openxmlformats-officedocument.presentationml.presentation",
            MAX_DOCUMENT_BYTES,
            "pptx",
        )),
        _ => None,
    }
}

fn limit_extracted_text(text: String, empty_error: &str) -> Result<String, String> {
    let text = text.replace('\0', "");
    if text.trim().is_empty() {
        return Err(empty_error.to_string());
    }
    if text.len() <= MAX_EXTRACTED_TEXT_BYTES {
        return Ok(text);
    }
    let mut end = MAX_EXTRACTED_TEXT_BYTES;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    Ok(format!(
        "{}\n\n[文档内容已按 2 MB 安全上限截断]",
        &text[..end]
    ))
}

fn decode_xml_text(value: &str) -> String {
    static NUMERIC_ENTITY: OnceLock<Regex> = OnceLock::new();
    let numeric = NUMERIC_ENTITY.get_or_init(|| {
        Regex::new(r"&#(x[0-9A-Fa-f]+|[0-9]+);").expect("valid numeric entity regex")
    });
    let decoded = numeric.replace_all(value, |captures: &regex::Captures<'_>| {
        let raw = &captures[1];
        let parsed = if let Some(hex) = raw.strip_prefix('x') {
            u32::from_str_radix(hex, 16)
        } else {
            raw.parse::<u32>()
        };
        parsed
            .ok()
            .and_then(char::from_u32)
            .map(|value| value.to_string())
            .unwrap_or_else(|| captures[0].to_string())
    });
    decoded
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&amp;", "&")
}

fn extract_docx_xml(xml: &str) -> String {
    static DOCX_TOKENS: OnceLock<Regex> = OnceLock::new();
    let tokens = DOCX_TOKENS.get_or_init(|| {
        Regex::new(r"(?s)<w:t(?:\s[^>]*)?>(.*?)</w:t>|<w:(?:tab|br)[^>]*/>|</w:p>")
            .expect("valid docx token regex")
    });
    let mut output = String::new();
    for captures in tokens.captures_iter(xml) {
        if let Some(text) = captures.get(1) {
            output.push_str(&decode_xml_text(text.as_str()));
        } else if captures
            .get(0)
            .is_some_and(|value| value.as_str().starts_with("</w:p"))
        {
            output.push('\n');
        } else {
            output.push(' ');
        }
    }
    output
}

fn is_readable_docx_part(name: &str) -> bool {
    name == "word/document.xml"
        || ((name.starts_with("word/header") || name.starts_with("word/footer"))
            && name.ends_with(".xml"))
        || matches!(
            name,
            "word/footnotes.xml" | "word/endnotes.xml" | "word/comments.xml"
        )
}

fn extract_docx_text(path: &Path) -> Result<String, String> {
    let file = fs::File::open(path).map_err(|error| format!("无法打开 DOCX：{error}"))?;
    let mut archive = ZipArchive::new(file).map_err(|_| "DOCX 文件结构无效或已损坏".to_string())?;
    if archive.len() > 4_096 {
        return Err("DOCX 内部文件数量超过 4096 个安全限制".to_string());
    }
    let mut parts = (0..archive.len())
        .filter_map(|index| {
            archive
                .by_index(index)
                .ok()
                .map(|entry| entry.name().to_string())
        })
        .filter(|name| is_readable_docx_part(name))
        .collect::<Vec<_>>();
    if parts.len() > 64 {
        return Err("DOCX 可读取内容区数量超过 64 个安全限制".to_string());
    }
    parts.sort_by_key(|name| if name == "word/document.xml" { 0 } else { 1 });
    if !parts.iter().any(|name| name == "word/document.xml") {
        return Err("DOCX 缺少正文内容，文件可能已损坏".to_string());
    }
    let mut output = String::new();
    let mut total_xml_bytes = 0u64;
    for name in parts {
        let mut entry = archive
            .by_name(&name)
            .map_err(|_| "无法读取 DOCX 文档内容".to_string())?;
        if entry.size() > MAX_DOCUMENT_XML_BYTES.saturating_sub(total_xml_bytes) {
            return Err("DOCX 解压后的内容合计超过 8 MB 安全限制".to_string());
        }
        let mut bytes = Vec::new();
        let remaining = MAX_DOCUMENT_XML_BYTES.saturating_sub(total_xml_bytes);
        entry
            .by_ref()
            .take(remaining + 1)
            .read_to_end(&mut bytes)
            .map_err(|error| format!("无法解压 DOCX 内容：{error}"))?;
        if bytes.len() as u64 > remaining {
            return Err("DOCX 解压后的内容合计超过 8 MB 安全限制".to_string());
        }
        total_xml_bytes += bytes.len() as u64;
        let xml =
            String::from_utf8(bytes).map_err(|_| "DOCX 内部 XML 不是有效 UTF-8".to_string())?;
        if !output.is_empty() {
            output.push_str("\n\n");
        }
        output.push_str(&extract_docx_xml(&xml));
    }
    limit_extracted_text(output, "DOCX 未提取到可用文本")
}

fn read_office_xml_part(
    archive: &mut ZipArchive<fs::File>,
    name: &str,
    total_xml_bytes: &mut u64,
    format: &str,
) -> Result<String, String> {
    let mut entry = archive
        .by_name(name)
        .map_err(|_| format!("无法读取 {format} 文档内容"))?;
    let remaining = MAX_DOCUMENT_XML_BYTES.saturating_sub(*total_xml_bytes);
    if entry.size() > remaining {
        return Err(format!("{format} 解压后的内容合计超过 8 MB 安全限制"));
    }
    let mut bytes = Vec::new();
    entry
        .by_ref()
        .take(remaining + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| format!("无法解压 {format} 内容：{error}"))?;
    if bytes.len() as u64 > remaining {
        return Err(format!("{format} 解压后的内容合计超过 8 MB 安全限制"));
    }
    *total_xml_bytes += bytes.len() as u64;
    String::from_utf8(bytes).map_err(|_| format!("{format} 内部 XML 不是有效 UTF-8"))
}

fn office_part_number(name: &str) -> u32 {
    let filename = name.rsplit_once('/').map(|(_, value)| value).unwrap_or(name);
    let digits = filename
        .trim_end_matches(".xml")
        .chars()
        .rev()
        .take_while(char::is_ascii_digit)
        .collect::<String>()
        .chars()
        .rev()
        .collect::<String>();
    digits.parse().unwrap_or(u32::MAX)
}

fn xml_attributes(source: &str) -> HashMap<String, String> {
    static ATTRIBUTE: OnceLock<Regex> = OnceLock::new();
    ATTRIBUTE
        .get_or_init(|| {
            Regex::new(r#"([A-Za-z_][A-Za-z0-9_.:-]*)\s*=\s*("[^"]*"|'[^']*')"#)
                .expect("valid XML attribute regex")
        })
        .captures_iter(source)
        .filter_map(|capture| {
            let name = capture.get(1)?.as_str().to_string();
            let quoted = capture.get(2)?.as_str();
            Some((name, decode_xml_text(&quoted[1..quoted.len() - 1])))
        })
        .collect()
}

fn resolve_ooxml_target(owner_part: &str, target: &str) -> Option<String> {
    if target.is_empty() || target.contains('\\') || target.contains(':') || target.starts_with("//") {
        return None;
    }
    let mut parts = if target.starts_with('/') {
        Vec::new()
    } else {
        owner_part
            .rsplit_once('/')
            .map(|(parent, _)| parent.split('/').map(str::to_string).collect())
            .unwrap_or_default()
    };
    for part in target.trim_start_matches('/').split('/') {
        match part {
            "" | "." => {}
            ".." => { parts.pop()?; }
            value => parts.push(value.to_string()),
        }
    }
    (!parts.is_empty()).then(|| parts.join("/"))
}

fn relationship_targets(xml: &str, owner_part: &str) -> HashMap<String, String> {
    static RELATIONSHIP: OnceLock<Regex> = OnceLock::new();
    RELATIONSHIP
        .get_or_init(|| Regex::new(r#"<Relationship\b([^>]*)/?>"#).expect("valid relationship regex"))
        .captures_iter(xml)
        .filter_map(|capture| {
            let attributes = xml_attributes(capture.get(1)?.as_str());
            if attributes.get("TargetMode").is_some_and(|mode| mode == "External") {
                return None;
            }
            let id = attributes.get("Id")?;
            let target = resolve_ooxml_target(owner_part, attributes.get("Target")?)?;
            Some((id.clone(), target))
        })
        .collect()
}

fn read_ooxml_relationships(
    archive: &mut ZipArchive<fs::File>,
    rels_path: &str,
    owner_part: &str,
    total_xml_bytes: &mut u64,
    format: &str,
) -> Result<Option<HashMap<String, String>>, String> {
    if archive.by_name(rels_path).is_err() {
        return Ok(None);
    }
    let xml = read_office_xml_part(archive, rels_path, total_xml_bytes, format)?;
    Ok(Some(relationship_targets(&xml, owner_part)))
}

fn numbered_ooxml_parts(archive: &mut ZipArchive<fs::File>, prefix: &str) -> Vec<String> {
    let mut parts = (0..archive.len())
        .filter_map(|index| archive.by_index(index).ok().map(|entry| entry.name().to_string()))
        .filter(|name| {
            name.strip_prefix(prefix)
                .and_then(|suffix| suffix.strip_suffix(".xml"))
                .is_some_and(|number| !number.is_empty() && number.bytes().all(|byte| byte.is_ascii_digit()))
        })
        .collect::<Vec<_>>();
    parts.sort_by_key(|name| office_part_number(name));
    parts
}

fn extract_ooxml_runs(xml: &str) -> String {
    static TEXT_TOKENS: OnceLock<Regex> = OnceLock::new();
    let tokens = TEXT_TOKENS.get_or_init(|| {
        Regex::new(r"(?s)<(?:a:)?t(?:\s[^>]*)?>(.*?)</(?:a:)?t>|<a:br[^>]*/>|</a:p>")
            .expect("valid OOXML text regex")
    });
    let mut output = String::new();
    for captures in tokens.captures_iter(xml) {
        if let Some(text) = captures.get(1) {
            output.push_str(&decode_xml_text(text.as_str()));
        } else {
            output.push('\n');
        }
    }
    output
}

fn extract_xlsx_text(path: &Path) -> Result<String, String> {
    static SHEET_NAME: OnceLock<Regex> = OnceLock::new();
    static SHARED_ITEM: OnceLock<Regex> = OnceLock::new();
    static CELL: OnceLock<Regex> = OnceLock::new();
    static CELL_REF: OnceLock<Regex> = OnceLock::new();
    static CELL_TYPE: OnceLock<Regex> = OnceLock::new();
    static VALUE: OnceLock<Regex> = OnceLock::new();
    static FORMULA: OnceLock<Regex> = OnceLock::new();
    let file = fs::File::open(path).map_err(|error| format!("无法打开 XLSX：{error}"))?;
    let mut archive = ZipArchive::new(file).map_err(|_| "XLSX 文件结构无效或已损坏".to_string())?;
    if archive.len() > 4_096 {
        return Err("XLSX 内部文件数量超过 4096 个安全限制".to_string());
    }
    let worksheets = numbered_ooxml_parts(&mut archive, "xl/worksheets/sheet");
    if worksheets.is_empty() || worksheets.len() > 256 {
        return Err("XLSX 工作表缺失或超过 256 个安全限制".to_string());
    }
    let mut total_xml_bytes = 0u64;
    let workbook = if archive.by_name("xl/workbook.xml").is_ok() {
        Some(read_office_xml_part(
            &mut archive,
            "xl/workbook.xml",
            &mut total_xml_bytes,
            "XLSX",
        )?)
    } else {
        None
    };
    let sheet_descriptors = workbook.as_deref().map(|xml| {
        SHEET_NAME
            .get_or_init(|| Regex::new(r#"<sheet\b([^>]*)/?>"#).expect("valid sheet regex"))
            .captures_iter(xml)
            .filter_map(|capture| {
                let attributes = xml_attributes(capture.get(1)?.as_str());
                Some((
                    attributes.get("name").cloned().unwrap_or_default(),
                    attributes.get("r:id").cloned(),
                ))
            })
            .collect::<Vec<_>>()
    }).unwrap_or_default();
    let relationships = read_ooxml_relationships(
        &mut archive,
        "xl/_rels/workbook.xml.rels",
        "xl/workbook.xml",
        &mut total_xml_bytes,
        "XLSX",
    )?;
    let ordered_sheets = if sheet_descriptors.iter().any(|(_, id)| id.is_some()) {
        if sheet_descriptors.iter().any(|(_, id)| id.is_none()) {
            return Err("XLSX 工作表关系不完整".to_string());
        }
        let relationships = relationships.ok_or_else(|| "XLSX 缺少工作表关系".to_string())?;
        sheet_descriptors
            .iter()
            .map(|(title, id)| {
                let path = relationships
                    .get(id.as_deref().unwrap_or_default())
                    .ok_or_else(|| "XLSX 工作表关系无法解析".to_string())?;
                if !worksheets.iter().any(|part| part == path) {
                    return Err("XLSX 工作表关系指向不存在的内容".to_string());
                }
                Ok((title.clone(), path.clone()))
            })
            .collect::<Result<Vec<_>, String>>()?
    } else {
        let names = sheet_descriptors
            .iter()
            .map(|(name, _)| name.clone())
            .collect::<Vec<_>>();
        worksheets
            .iter()
            .enumerate()
            .map(|(index, path)| (names.get(index).cloned().unwrap_or_default(), path.clone()))
            .collect()
    };
    let shared_xml = if archive.by_name("xl/sharedStrings.xml").is_ok() {
        Some(read_office_xml_part(
            &mut archive,
            "xl/sharedStrings.xml",
            &mut total_xml_bytes,
            "XLSX",
        )?)
    } else {
        None
    };
    let shared = shared_xml
        .map(|xml| {
            SHARED_ITEM
                .get_or_init(|| {
                    Regex::new(r"(?s)<si(?:\s[^>]*)?>(.*?)</si>")
                        .expect("valid shared string regex")
                })
                .captures_iter(&xml)
                .map(|capture| {
                    extract_ooxml_runs(
                        capture
                            .get(1)
                            .map(|value| value.as_str())
                            .unwrap_or_default(),
                    )
                })
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    let cell =
        CELL.get_or_init(|| Regex::new(r"(?s)<c([^>]*)>(.*?)</c>").expect("valid cell regex"));
    let cell_ref =
        CELL_REF.get_or_init(|| Regex::new(r#"\br="([^"]+)""#).expect("valid cell ref regex"));
    let cell_type =
        CELL_TYPE.get_or_init(|| Regex::new(r#"\bt="([^"]+)""#).expect("valid cell type regex"));
    let value = VALUE
        .get_or_init(|| Regex::new(r"(?s)<v(?:\s[^>]*)?>(.*?)</v>").expect("valid value regex"));
    let formula = FORMULA
        .get_or_init(|| Regex::new(r"(?s)<f(?:\s[^>]*)?>(.*?)</f>").expect("valid formula regex"));
    let mut output = String::new();
    for (index, (title, name)) in ordered_sheets.iter().enumerate() {
        let xml = read_office_xml_part(&mut archive, name, &mut total_xml_bytes, "XLSX")?;
        let title = if title.is_empty() {
            format!("工作表 {}", index + 1)
        } else {
            title.clone()
        };
        output.push_str(&format!("## 工作表：{title}\n"));
        for capture in cell.captures_iter(&xml) {
            let attributes = capture
                .get(1)
                .map(|value| value.as_str())
                .unwrap_or_default();
            let body = capture
                .get(2)
                .map(|value| value.as_str())
                .unwrap_or_default();
            let reference = cell_ref
                .captures(attributes)
                .and_then(|item| item.get(1))
                .map(|item| item.as_str())
                .unwrap_or("?");
            let kind = cell_type
                .captures(attributes)
                .and_then(|item| item.get(1))
                .map(|item| item.as_str())
                .unwrap_or("");
            let raw = value
                .captures(body)
                .and_then(|item| item.get(1))
                .map(|item| decode_xml_text(item.as_str()))
                .unwrap_or_default();
            let mut rendered = if kind == "s" {
                raw.parse::<usize>()
                    .ok()
                    .and_then(|item| shared.get(item))
                    .cloned()
                    .unwrap_or(raw)
            } else if kind == "inlineStr" {
                extract_ooxml_runs(body)
            } else {
                raw
            };
            if let Some(expression) = formula.captures(body).and_then(|item| item.get(1)) {
                let expression = decode_xml_text(expression.as_str());
                rendered = if rendered.is_empty() {
                    format!("={expression}")
                } else {
                    format!("={expression} => {rendered}")
                };
            }
            if !rendered.trim().is_empty() {
                output.push_str(reference);
                output.push('\t');
                output.push_str(rendered.trim());
                output.push('\n');
            }
        }
        output.push('\n');
    }
    limit_extracted_text(output, "XLSX 未提取到可用单元格文本")
}

fn extract_pptx_text(path: &Path) -> Result<String, String> {
    let file = fs::File::open(path).map_err(|error| format!("无法打开 PPTX：{error}"))?;
    let mut archive = ZipArchive::new(file).map_err(|_| "PPTX 文件结构无效或已损坏".to_string())?;
    if archive.len() > 4_096 {
        return Err("PPTX 内部文件数量超过 4096 个安全限制".to_string());
    }
    let slides = numbered_ooxml_parts(&mut archive, "ppt/slides/slide");
    let mut total_xml_bytes = 0u64;
    let presentation = if archive.by_name("ppt/presentation.xml").is_ok() {
        Some(read_office_xml_part(
            &mut archive,
            "ppt/presentation.xml",
            &mut total_xml_bytes,
            "PPTX",
        )?)
    } else {
        None
    };
    let slide_ids = presentation.as_deref().map(|xml| {
        static SLIDE_ID: OnceLock<Regex> = OnceLock::new();
        SLIDE_ID
            .get_or_init(|| Regex::new(r#"<p:sldId\b([^>]*)/?>"#).expect("valid slide ID regex"))
            .captures_iter(xml)
            .filter_map(|capture| xml_attributes(capture.get(1)?.as_str()).get("r:id").cloned())
            .collect::<Vec<_>>()
    }).unwrap_or_default();
    let relationships = read_ooxml_relationships(
        &mut archive,
        "ppt/_rels/presentation.xml.rels",
        "ppt/presentation.xml",
        &mut total_xml_bytes,
        "PPTX",
    )?;
    let ordered_slides = if !slide_ids.is_empty() {
        let relationships = relationships.ok_or_else(|| "PPTX 缺少幻灯片关系".to_string())?;
        slide_ids
            .iter()
            .map(|id| {
                let path = relationships
                    .get(id)
                    .ok_or_else(|| "PPTX 幻灯片关系无法解析".to_string())?;
                if !slides.iter().any(|part| part == path) {
                    return Err("PPTX 幻灯片关系指向不存在的内容".to_string());
                }
                Ok(path.clone())
            })
            .collect::<Result<Vec<_>, String>>()?
    } else {
        slides.clone()
    };
    if ordered_slides.is_empty() || ordered_slides.len() > 512 {
        return Err("PPTX 幻灯片缺失或超过 512 页安全限制".to_string());
    }
    let mut output = String::new();
    for (index, name) in ordered_slides.iter().enumerate() {
        let xml = read_office_xml_part(&mut archive, name, &mut total_xml_bytes, "PPTX")?;
        let text = extract_ooxml_runs(&xml);
        if !text.trim().is_empty() {
            output.push_str(&format!("## 幻灯片 {}\n{}\n\n", index + 1, text.trim()));
        }
    }
    limit_extracted_text(output, "PPTX 未提取到可用文本")
}

fn extract_pdf_text(path: &Path) -> Result<String, String> {
    let extracted = std::panic::catch_unwind(AssertUnwindSafe(|| pdf_extract::extract_text(path)))
        .map_err(|_| "PDF 解析失败，文件可能已损坏或使用了不支持的编码".to_string())?
        .map_err(|error| format!("无法解析 PDF：{error}"))?;
    limit_extracted_text(
        extracted,
        "PDF 未提取到可用文本；扫描版 PDF 需要 OCR，当前尚未支持",
    )
}

#[tauri::command]
pub fn read_attachment<R: tauri::Runtime>(app: tauri::AppHandle<R>, path: String) -> Result<AttachmentData, String> {
    crate::attachment_consent::confirm(&app, &path)?;
    read_attachment_content(path)
}

pub(crate) fn read_attachment_content(path: String) -> Result<AttachmentData, String> {
    let canonical = fs::canonicalize(&path).map_err(|error| format!("无法读取附件：{error}"))?;
    let metadata =
        fs::metadata(&canonical).map_err(|error| format!("无法读取附件信息：{error}"))?;
    if !metadata.is_file() {
        return Err("附件必须是普通文件".to_string());
    }
    let (kind, mime, limit, format) = attachment_type(&canonical).ok_or_else(|| {
        "不支持该附件格式；当前支持图片、PDF、DOCX、XLSX、PPTX、文本、代码和常见配置文件"
            .to_string()
    })?;
    if metadata.len() > limit {
        return Err(format!(
            "附件过大：{} 最大 {} MB",
            if kind == "image" {
                "图片"
            } else if kind == "audio" {
                "音频"
            } else if format == "text" {
                "文本"
            } else {
                "文档"
            },
            limit / 1024 / 1024
        ));
    }
    let mut actual_size = metadata.len();
    let content = if format == "pdf" {
        extract_pdf_text(&canonical)?
    } else if format == "docx" {
        extract_docx_text(&canonical)?
    } else if format == "xlsx" {
        extract_xlsx_text(&canonical)?
    } else if format == "pptx" {
        extract_pptx_text(&canonical)?
    } else {
        let mut bytes = Vec::new();
        fs::File::open(&canonical)
            .map_err(|error| format!("无法读取附件：{error}"))?
            .take(limit + 1)
            .read_to_end(&mut bytes)
            .map_err(|error| format!("无法读取附件：{error}"))?;
        if bytes.len() as u64 > limit {
            return Err("读取期间附件增大，超过大小上限".into());
        }
        actual_size = bytes.len() as u64;
        if kind == "image" || kind == "audio" {
            STANDARD.encode(bytes)
        } else {
            String::from_utf8(bytes).map_err(|_| "文本附件必须使用 UTF-8 编码".to_string())?
        }
    };
    Ok(AttachmentData {
        name: canonical
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .to_string(),
        path: canonical.to_string_lossy().to_string(),
        kind,
        mime: mime.to_string(),
        size: actual_size,
        content,
    })
}

#[tauri::command]
pub fn read_workspace_attachment(
    workspace: tauri::State<'_, crate::workspace::WorkspaceState>,
    workspace_path: String,
    path: String,
) -> Result<AttachmentData, String> {
    let canonical = workspace.resolve_existing_for(Some(&workspace_path), &path)?;
    read_attachment_content(canonical.to_string_lossy().to_string())
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GeneratedVideoPreview {
    mime: String,
    size: u64,
    content: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GeneratedVideoWriteReport {
    path: String,
    mime: String,
    bytes: u64,
    sha256: String,
}

fn video_mime(path: &Path) -> Result<&'static str, String> {
    match path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase()
        .as_str()
    {
        "mp4" => Ok("video/mp4"),
        "webm" => Ok("video/webm"),
        _ => Err("生成视频只支持 MP4 和 WebM".to_string()),
    }
}

fn validate_video_bytes(path: &Path, bytes: &[u8], max_bytes: u64) -> Result<&'static str, String> {
    let mime = video_mime(path)?;
    if bytes.is_empty() || bytes.len() as u64 > max_bytes {
        return Err("生成视频为空或超过大小上限".to_string());
    }
    let valid_signature = match mime {
        "video/mp4" => bytes.len() >= 12 && &bytes[4..8] == b"ftyp",
        "video/webm" => bytes.starts_with(&[0x1a, 0x45, 0xdf, 0xa3]),
        _ => false,
    };
    if !valid_signature {
        return Err("生成视频签名与扩展名不匹配".to_string());
    }
    Ok(mime)
}

type GeneratedVideoRegistry = (HashMap<PathBuf, GeneratedVideoIdentity>, VecDeque<PathBuf>);

fn generated_video_registry() -> &'static Mutex<GeneratedVideoRegistry> {
    GENERATED_VIDEO_ARTIFACTS.get_or_init(|| Mutex::new((HashMap::new(), VecDeque::new())))
}

fn prune_missing_generated_videos_in(registry: &mut GeneratedVideoRegistry) {
    registry.0.retain(|path, _| path.exists());
    let registered = &registry.0;
    registry.1.retain(|path| registered.contains_key(path));
}

fn prune_missing_generated_videos() -> Result<(), String> {
    let mut registry = generated_video_registry()
        .lock()
        .map_err(|_| "生成视频登记表不可用".to_string())?;
    prune_missing_generated_videos_in(&mut registry);
    Ok(())
}

fn register_generated_video_in(
    registry: &mut GeneratedVideoRegistry,
    path: PathBuf,
    identity: GeneratedVideoIdentity,
) -> Result<(), String> {
    prune_missing_generated_videos_in(registry);
    if registry.0.contains_key(&path) {
        return Err("生成视频路径已登记，不允许覆盖".to_string());
    }
    while registry.0.len() >= MAX_REGISTERED_VIDEO_ARTIFACTS {
        if let Some(oldest) = registry.1.pop_front() {
            registry.0.remove(&oldest);
        } else {
            break;
        }
    }
    registry.1.push_back(path.clone());
    registry.0.insert(path, identity);
    Ok(())
}

fn register_generated_video(path: PathBuf, identity: GeneratedVideoIdentity) -> Result<(), String> {
    let mut registry = generated_video_registry()
        .lock()
        .map_err(|_| "生成视频登记表不可用".to_string())?;
    register_generated_video_in(&mut registry, path, identity)
}

fn registered_generated_video(path: &Path) -> Result<GeneratedVideoIdentity, String> {
    generated_video_registry()
        .lock()
        .map_err(|_| "生成视频登记表不可用".to_string())?
        .0
        .get(path)
        .cloned()
        .ok_or_else(|| "此文件没有由本机视频生成通道登记".to_string())
}

fn write_generated_video_file(
    workspace: &crate::workspace::WorkspaceState,
    workspace_path: Option<&str>,
    path: &str,
    content_base64: &str,
) -> Result<GeneratedVideoWriteReport, String> {
    if content_base64.len() > MAX_GENERATED_VIDEO_BASE64_BYTES {
        return Err("生成视频 base64 超过 32 MiB 写入上限".to_string());
    }
    let bytes = STANDARD
        .decode(content_base64)
        .map_err(|_| "生成视频内容不是有效的标准 base64".to_string())?;
    if STANDARD.encode(&bytes) != content_base64 {
        return Err("生成视频内容不是规范的标准 base64".to_string());
    }
    let mime = validate_video_bytes(
        Path::new(path),
        &bytes,
        MAX_GENERATED_VIDEO_WRITE_BYTES as u64,
    )?;
    prune_missing_generated_videos()?;
    let target = workspace.resolve_for_write_for(workspace_path, path)?;
    if target.exists() {
        return Err("生成目标已存在，不覆盖已有文件".to_string());
    }
    let parent = target
        .parent()
        .ok_or_else(|| "生成视频目标缺少父目录".to_string())?;
    fs::create_dir_all(parent).map_err(|error| format!("无法创建生成视频目录：{error}"))?;
    if workspace.resolve_for_write_for(workspace_path, path)? != target || target.exists() {
        return Err("生成视频目标在写入期间变化或已存在".to_string());
    }
    let mut temporary = tempfile::NamedTempFile::new_in(parent)
        .map_err(|error| format!("无法创建生成视频临时文件：{error}"))?;
    temporary
        .write_all(&bytes)
        .map_err(|error| format!("生成视频写入失败：{error}"))?;
    temporary
        .as_file()
        .sync_all()
        .map_err(|error| format!("生成视频落盘同步失败：{error}"))?;
    if workspace.resolve_for_write_for(workspace_path, path)? != target || target.exists() {
        return Err("生成视频提交前目标路径变化或已存在".to_string());
    }
    temporary
        .persist_noclobber(&target)
        .map_err(|error| format!("新增生成视频提交失败，不会覆盖已有文件：{error}"))?;
    let root = workspace.root_for(workspace_path)?;
    let canonical = target
        .canonicalize()
        .map_err(|error| format!("无法确认生成视频路径：{error}"))?;
    if !canonical.starts_with(&root) {
        return Err("生成视频不在授权工作区内".to_string());
    }
    if canonical != target || !canonical.starts_with(&root) {
        return Err("生成视频提交后路径发生变化".to_string());
    }
    let metadata =
        fs::metadata(&canonical).map_err(|error| format!("无法确认生成视频文件：{error}"))?;
    if !metadata.is_file() || metadata.len() != bytes.len() as u64 {
        return Err("落盘后的生成视频类型或字节数不符".to_string());
    }
    let mut persisted = Vec::with_capacity(bytes.len());
    fs::File::open(&canonical)
        .map_err(|error| format!("无法复核落盘后的生成视频：{error}"))?
        .take(MAX_GENERATED_VIDEO_WRITE_BYTES as u64 + 1)
        .read_to_end(&mut persisted)
        .map_err(|error| format!("无法复核落盘后的生成视频：{error}"))?;
    let final_metadata =
        fs::metadata(&canonical).map_err(|error| format!("无法复核生成视频文件：{error}"))?;
    let final_path = target
        .canonicalize()
        .map_err(|error| format!("生成视频写入后路径变化：{error}"))?;
    if final_path != canonical
        || !final_metadata.is_file()
        || final_metadata.len() != bytes.len() as u64
        || persisted != bytes
    {
        return Err("落盘后的生成视频内容或文件身份与写入数据不符".to_string());
    }
    validate_video_bytes(&canonical, &persisted, MAX_GENERATED_VIDEO_WRITE_BYTES as u64)?;
    let sha256 = Sha256::digest(&persisted)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect::<String>();
    register_generated_video(
        canonical.clone(),
        GeneratedVideoIdentity {
            size: bytes.len() as u64,
            mime: mime.to_string(),
            sha256: sha256.clone(),
        },
    )?;
    let relative = canonical
        .strip_prefix(root)
        .map_err(|_| "生成视频不属于授权工作区")?
        .to_string_lossy()
        .replace('\\', "/");
    Ok(GeneratedVideoWriteReport {
        path: relative,
        mime: mime.to_string(),
        bytes: bytes.len() as u64,
        sha256,
    })
}

#[tauri::command]
pub fn write_generated_video(
    workspace: tauri::State<'_, crate::workspace::WorkspaceState>,
    workspace_path: String,
    path: String,
    content_base64: String,
) -> Result<GeneratedVideoWriteReport, String> {
    write_generated_video_file(&workspace, Some(&workspace_path), &path, &content_base64)
}

fn read_generated_video_preview_file(
    workspace_root: &Path,
    path: &Path,
    expected_mime: &str,
    expected_size: u64,
    expected_sha256: &str,
) -> Result<GeneratedVideoPreview, String> {
    let canonical = path
        .canonicalize()
        .map_err(|error| format!("无法确认生成视频路径：{error}"))?;
    if path != canonical || !canonical.starts_with(workspace_root) {
        return Err("视频路径不是授权工作区内的普通规范路径".to_string());
    }
    let registered = registered_generated_video(&canonical)?;
    if expected_size == 0
        || expected_size > MAX_GENERATED_VIDEO_PREVIEW_BYTES
        || expected_sha256.len() != 64
        || !expected_sha256.bytes().all(|byte| byte.is_ascii_hexdigit())
        || expected_mime != registered.mime
        || expected_size != registered.size
        || !expected_sha256.eq_ignore_ascii_case(&registered.sha256)
    {
        return Err("视频预览元数据与本机生成登记不匹配或超过 16 MiB 上限".to_string());
    }
    let metadata =
        fs::metadata(&canonical).map_err(|error| format!("无法读取生成视频：{error}"))?;
    if !metadata.is_file() || metadata.len() != registered.size {
        return Err("生成视频文件类型或字节数与登记不符".to_string());
    }
    let mut bytes = Vec::with_capacity(registered.size as usize);
    fs::File::open(&canonical)
        .map_err(|error| format!("无法读取生成视频：{error}"))?
        .take(MAX_GENERATED_VIDEO_PREVIEW_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| format!("无法读取生成视频：{error}"))?;
    let final_metadata =
        fs::metadata(&canonical).map_err(|error| format!("无法复核生成视频：{error}"))?;
    let final_path = path
        .canonicalize()
        .map_err(|error| format!("读取期间生成视频路径变化：{error}"))?;
    if final_path != canonical
        || path != canonical
        || !final_metadata.is_file()
        || bytes.len() as u64 != registered.size
        || final_metadata.len() != registered.size
    {
        return Err("读取期间生成视频大小改变或超过 16 MiB 上限".to_string());
    }
    let actual_mime = validate_video_bytes(&canonical, &bytes, MAX_GENERATED_VIDEO_PREVIEW_BYTES)?;
    let actual_sha256 = Sha256::digest(&bytes)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect::<String>();
    if actual_mime != registered.mime || !actual_sha256.eq_ignore_ascii_case(&registered.sha256) {
        return Err("生成视频签名或 SHA-256 与本机登记不符".to_string());
    }
    Ok(GeneratedVideoPreview {
        mime: actual_mime.to_string(),
        size: bytes.len() as u64,
        content: STANDARD.encode(bytes),
    })
}

#[tauri::command]
pub fn read_generated_video_preview(
    workspace: tauri::State<'_, crate::workspace::WorkspaceState>,
    workspace_path: String,
    path: String,
    expected_mime: String,
    expected_size: u64,
    expected_sha256: String,
) -> Result<GeneratedVideoPreview, String> {
    let root = workspace.root_for(Some(&workspace_path))?;
    let canonical = workspace.resolve_existing_for(Some(&workspace_path), &path)?;
    read_generated_video_preview_file(
        &root,
        &canonical,
        &expected_mime,
        expected_size,
        &expected_sha256,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn binary_audio_attachment_reads_exact_bytes_and_enforces_limit() {
        let directory = tempfile::tempdir().unwrap();
        let bytes = b"ID3\0\xff\x80audio";
        for extension in ["mp3", "wav", "m4a", "ogg"] {
            let path = directory.path().join(format!("sample.{extension}"));
            fs::write(&path, bytes).unwrap();
            let attachment = read_attachment_content(path.to_string_lossy().to_string()).unwrap();
            assert_eq!(attachment.kind, "audio");
            assert_eq!(attachment.content, STANDARD.encode(bytes));
            assert_eq!(attachment.size, bytes.len() as u64);
            assert!(attachment.mime.starts_with("audio/"));
        }
        let path = directory.path().join("oversized.mp3");
        fs::File::create(&path)
            .unwrap()
            .set_len(MAX_AUDIO_BYTES + 1)
            .unwrap();
        assert!(read_attachment_content(path.to_string_lossy().to_string())
            .err()
            .unwrap()
            .contains("音频 最大 25 MB"));
        assert!(read_attachment_content(directory.path().to_string_lossy().to_string()).is_err());
        assert!(read_attachment_content(
            directory
                .path()
                .join("absent.mp3")
                .to_string_lossy()
                .to_string()
        )
        .is_err());
    }

    #[test]
    fn generated_video_preview_checks_native_registration_size_signature_and_digest() {
        use crate::workspace::WorkspaceState;
        let directory = tempfile::tempdir().unwrap();
        let workspace_root = directory.path().canonicalize().unwrap();
        let workspace = WorkspaceState::new(workspace_root.clone());
        let path = workspace_root.join("clip.mp4");
        let ordinary_path = workspace_root.join("ordinary.mp4");
        let bytes = b"\0\0\0\x10ftypisom\0\0\0\0";
        fs::write(&ordinary_path, bytes).unwrap();
        let hash = Sha256::digest(bytes)
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect::<String>();
        assert!(
            read_generated_video_preview_file(
                &workspace_root,
                &ordinary_path,
                "video/mp4",
                bytes.len() as u64,
                &hash
            )
            .is_err(),
            "ordinary workspace video must not be registered implicitly"
        );
        let report = write_generated_video_file(
            &workspace,
            Some(workspace_root.to_str().unwrap()),
            "clip.mp4",
            &STANDARD.encode(bytes),
        )
        .unwrap();
        assert_eq!(report.mime, "video/mp4");
        assert_eq!(report.bytes, bytes.len() as u64);
        assert_eq!(report.sha256, hash);
        let preview = read_generated_video_preview_file(
            &workspace_root,
            &path,
            "video/mp4",
            bytes.len() as u64,
            &hash,
        )
        .unwrap();
        assert_eq!(preview.mime, "video/mp4");
        assert_eq!(preview.size, bytes.len() as u64);
        assert_eq!(STANDARD.decode(preview.content).unwrap(), bytes);
        assert!(read_generated_video_preview_file(
            &workspace_root,
            &path,
            "video/webm",
            bytes.len() as u64,
            &hash
        )
        .is_err());
        assert!(read_generated_video_preview_file(
            &workspace_root,
            &path,
            "video/mp4",
            bytes.len() as u64 + 1,
            &hash
        )
        .is_err());
        assert!(read_generated_video_preview_file(
            &workspace_root,
            &path,
            "video/mp4",
            bytes.len() as u64,
            &"0".repeat(64)
        )
        .is_err());
        assert!(
            write_generated_video_file(
                &workspace,
                Some(workspace_root.to_str().unwrap()),
                "clip.mp4",
                &STANDARD.encode(bytes)
            )
            .is_err(),
            "generation writer must not overwrite an existing file"
        );

        let tampered = b"\0\0\0\x10ftypXXXX\0\0\0\0";
        fs::write(&path, tampered).unwrap();
        assert!(read_generated_video_preview_file(
            &workspace_root,
            &path,
            "video/mp4",
            bytes.len() as u64,
            &hash
        )
        .unwrap_err()
        .contains("SHA-256"));
        fs::write(&path, bytes).unwrap();

        let oversized = vec![0u8; MAX_GENERATED_VIDEO_PREVIEW_BYTES as usize + 1];
        let mut oversized = oversized;
        oversized[..12].copy_from_slice(b"\0\0\0\x10ftypisom");
        let large_hash = Sha256::digest(&oversized)
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect::<String>();
        write_generated_video_file(
            &workspace,
            Some(workspace_root.to_str().unwrap()),
            "large.mp4",
            &STANDARD.encode(&oversized),
        )
        .unwrap();
        assert!(read_generated_video_preview_file(
            &workspace_root,
            &workspace_root.join("large.mp4"),
            "video/mp4",
            oversized.len() as u64,
            &large_hash
        )
        .unwrap_err()
        .contains("16 MiB"));

        assert!(write_generated_video_file(
            &workspace,
            Some(workspace_root.to_str().unwrap()),
            "bad.mp4",
            &STANDARD.encode(b"not a video file")
        )
        .is_err());
        let outside = tempfile::tempdir().unwrap();
        assert!(write_generated_video_file(
            &workspace,
            Some(workspace_root.to_str().unwrap()),
            outside.path().join("escape.mp4").to_str().unwrap(),
            &STANDARD.encode(bytes)
        )
        .is_err());
    }

    #[test]
    fn generated_video_ipc_writer_registers_only_its_own_files_for_preview() {
        use crate::workspace::WorkspaceState;
        use tauri::{
            test::{get_ipc_response, mock_builder, mock_context, noop_assets, INVOKE_KEY},
            WebviewWindowBuilder,
        };
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().canonicalize().unwrap();
        let ordinary = b"\0\0\0\x10ftypisom\0\0\0\0";
        fs::write(root.join("ordinary.mp4"), ordinary).unwrap();
        let app = mock_builder()
            .manage(WorkspaceState::new(root.clone()))
            .invoke_handler(tauri::generate_handler![
                write_generated_video,
                read_generated_video_preview
            ])
            .build(mock_context(noop_assets()))
            .unwrap();
        let window = WebviewWindowBuilder::new(&app, "generated-video", Default::default())
            .build()
            .unwrap();
        let invoke = |command: &str, body: serde_json::Value| {
            get_ipc_response(
                &window,
                tauri::webview::InvokeRequest {
                    cmd: command.into(),
                    callback: tauri::ipc::CallbackFn(0),
                    error: tauri::ipc::CallbackFn(1),
                    url: "http://tauri.localhost".parse().unwrap(),
                    body: tauri::ipc::InvokeBody::Json(body),
                    headers: Default::default(),
                    invoke_key: INVOKE_KEY.into(),
                },
            )
            .unwrap()
            .deserialize::<serde_json::Value>()
            .unwrap()
        };
        let bytes = b"\0\0\0\x10ftypisom\0\0\0\0";
        let hash = Sha256::digest(bytes)
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect::<String>();
        let write = invoke(
            "write_generated_video",
            serde_json::json!({
                "workspacePath": root,
                "path": "clip.mp4",
                "contentBase64": STANDARD.encode(bytes)
            }),
        );
        assert_eq!(write["path"], "clip.mp4");
        assert_eq!(write["sha256"], hash);
        let read = invoke(
            "read_generated_video_preview",
            serde_json::json!({
                "workspacePath": root,
                "path": "clip.mp4",
                "expectedMime": "video/mp4",
                "expectedSize": bytes.len(),
                "expectedSha256": hash
            }),
        );
        assert_eq!(read["mime"], "video/mp4");
        assert_eq!(
            STANDARD.decode(read["content"].as_str().unwrap()).unwrap(),
            bytes
        );
        assert!(get_ipc_response(
            &window,
            tauri::webview::InvokeRequest {
                cmd: "read_generated_video_preview".into(),
                callback: tauri::ipc::CallbackFn(0),
                error: tauri::ipc::CallbackFn(1),
                url: "http://tauri.localhost".parse().unwrap(),
                body: tauri::ipc::InvokeBody::Json(serde_json::json!({
                    "workspacePath": root,
                    "path": "ordinary.mp4",
                    "expectedMime": "video/mp4",
                    "expectedSize": ordinary.len(),
                    "expectedSha256": hash
                })),
                headers: Default::default(),
                invoke_key: INVOKE_KEY.into(),
            }
        )
        .is_err());
    }

    #[test]
    fn generated_video_writer_can_reuse_a_deleted_output_path() {
        use crate::workspace::WorkspaceState;
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        let workspace = WorkspaceState::new(root.clone());
        let original = b"\0\0\0\x10ftypisom\0\0\0\0";
        let replacement = b"\0\0\0\x10ftypmp42\0\0\0\0";
        let first = write_generated_video_file(
            &workspace,
            Some(root.to_str().unwrap()),
            "video.mp4",
            &STANDARD.encode(original),
        ).unwrap();
        fs::remove_file(root.join("video.mp4")).unwrap();
        let second = write_generated_video_file(
            &workspace,
            Some(root.to_str().unwrap()),
            "video.mp4",
            &STANDARD.encode(replacement),
        ).unwrap();
        assert_ne!(first.sha256, second.sha256);
        assert_eq!(second.sha256, Sha256::digest(replacement).iter().map(|byte| format!("{byte:02x}")).collect::<String>());
        let registered = registered_generated_video(&root.join("video.mp4")).unwrap();
        assert_eq!(registered.sha256, second.sha256);
    }

    #[test]
    fn generated_video_registry_is_bounded_and_evicts_oldest() {
        let temp = tempfile::tempdir().unwrap();
        let mut registry: GeneratedVideoRegistry = (HashMap::new(), VecDeque::new());
        let identity = GeneratedVideoIdentity {
            size: 12,
            mime: "video/mp4".to_string(),
            sha256: "a".repeat(64),
        };
        for index in 0..=MAX_REGISTERED_VIDEO_ARTIFACTS {
            let path = temp.path().join(format!("video-{index}.mp4"));
            fs::write(&path, b"registered test output").unwrap();
            register_generated_video_in(&mut registry, path, identity.clone()).unwrap();
        }
        assert_eq!(registry.0.len(), MAX_REGISTERED_VIDEO_ARTIFACTS);
        assert!(!registry.0.contains_key(&temp.path().join("video-0.mp4")));
        assert!(registry.0.contains_key(&temp.path().join(format!(
            "video-{MAX_REGISTERED_VIDEO_ARTIFACTS}.mp4"
        ))));
    }

    #[test]
    fn workspace_media_ipc_rejects_outside_and_unregistered_workspaces() {
        use crate::workspace::WorkspaceState;
        use tauri::{
            test::{get_ipc_response, mock_builder, mock_context, noop_assets, INVOKE_KEY},
            WebviewWindowBuilder,
        };
        let directory = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let root = directory.path().canonicalize().unwrap();
        fs::write(root.join("sound.mp3"), b"ID3\0\xffaudio").unwrap();
        fs::write(outside.path().join("private.mp3"), b"private").unwrap();
        let app = mock_builder()
            .manage(WorkspaceState::new(root.clone()))
            .invoke_handler(tauri::generate_handler![read_workspace_attachment])
            .build(mock_context(noop_assets()))
            .unwrap();
        let window = WebviewWindowBuilder::new(&app, "media", Default::default())
            .build()
            .unwrap();
        let invoke = |body: serde_json::Value| {
            get_ipc_response(
                &window,
                tauri::webview::InvokeRequest {
                    cmd: "read_workspace_attachment".into(),
                    callback: tauri::ipc::CallbackFn(0),
                    error: tauri::ipc::CallbackFn(1),
                    url: "http://tauri.localhost".parse().unwrap(),
                    body: tauri::ipc::InvokeBody::Json(body),
                    headers: Default::default(),
                    invoke_key: INVOKE_KEY.into(),
                },
            )
        };
        let result = invoke(serde_json::json!({"workspacePath":root,"path":"sound.mp3"}))
            .unwrap()
            .deserialize::<serde_json::Value>()
            .unwrap();
        assert_eq!(result["kind"], "audio");
        assert!(invoke(
            serde_json::json!({"workspacePath":root,"path":outside.path().join("private.mp3")})
        )
        .is_err());
        assert!(
            invoke(serde_json::json!({"workspacePath":outside.path(),"path":"private.mp3"}))
                .is_err()
        );
    }

    #[test]
    fn classifies_supported_attachments() {
        assert_eq!(attachment_type(Path::new("demo.ts")).unwrap().0, "text");
        assert_eq!(
            attachment_type(Path::new("shot.webp")).unwrap().1,
            "image/webp"
        );
        assert!(attachment_type(Path::new("archive.exe")).is_none());
        assert_eq!(attachment_type(Path::new("document.pdf")).unwrap().3, "pdf");
        assert_eq!(
            attachment_type(Path::new("document.docx")).unwrap().3,
            "docx"
        );
        assert_eq!(attachment_type(Path::new("table.xlsx")).unwrap().3, "xlsx");
        assert_eq!(attachment_type(Path::new("slides.pptx")).unwrap().3, "pptx");
    }

    #[test]
    fn extracts_docx_text_and_xml_entities() {
        use std::io::Write;
        use zip::{write::SimpleFileOptions, ZipWriter};

        let temp = tempfile::NamedTempFile::new().unwrap();
        {
            let mut archive = ZipWriter::new(temp.reopen().unwrap());
            archive
                .start_file("word/document.xml", SimpleFileOptions::default())
                .unwrap();
            archive.write_all(br#"<w:document><w:body><w:p><w:r><w:t>Hello &amp; &#x4E2D;&#25991;</w:t></w:r></w:p><w:p><w:r><w:t>Next</w:t></w:r></w:p></w:body></w:document>"#).unwrap();
            archive.finish().unwrap();
        }
        let text = extract_docx_text(temp.path()).unwrap();
        assert!(text.contains("Hello & 中文"));
        assert!(text.contains("Next"));
    }

    #[test]
    fn rejects_docx_without_document_part() {
        use std::io::Write;
        use zip::{write::SimpleFileOptions, ZipWriter};

        let temp = tempfile::NamedTempFile::new().unwrap();
        {
            let mut archive = ZipWriter::new(temp.reopen().unwrap());
            archive
                .start_file("word/styles.xml", SimpleFileOptions::default())
                .unwrap();
            archive.write_all(b"<w:styles/>").unwrap();
            archive.finish().unwrap();
        }
        assert!(extract_docx_text(temp.path())
            .unwrap_err()
            .contains("缺少正文"));
    }

    #[test]
    fn extracts_text_from_pdf() {
        use lopdf::{
            content::{Content, Operation},
            dictionary, Document, Object, Stream,
        };

        let mut document = Document::with_version("1.5");
        let pages_id = document.new_object_id();
        let font_id = document.add_object(dictionary! {
            "Type" => "Font", "Subtype" => "Type1", "BaseFont" => "Courier",
        });
        let resources_id = document.add_object(dictionary! {
            "Font" => dictionary! { "F1" => font_id },
        });
        let content = Content {
            operations: vec![
                Operation::new("BT", vec![]),
                Operation::new("Tf", vec!["F1".into(), 12.into()]),
                Operation::new("Td", vec![72.into(), 720.into()]),
                Operation::new("Tj", vec![Object::string_literal("Hello PDF")]),
                Operation::new("ET", vec![]),
            ],
        };
        let content_id =
            document.add_object(Stream::new(dictionary! {}, content.encode().unwrap()));
        let page_id = document.add_object(dictionary! {
            "Type" => "Page", "Parent" => pages_id, "Contents" => content_id,
        });
        document.objects.insert(
            pages_id,
            Object::Dictionary(dictionary! {
                "Type" => "Pages", "Kids" => vec![page_id.into()], "Count" => 1,
                "Resources" => resources_id, "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
            }),
        );
        let catalog_id = document.add_object(dictionary! {
            "Type" => "Catalog", "Pages" => pages_id,
        });
        document.trailer.set("Root", catalog_id);
        let temp = tempfile::NamedTempFile::new().unwrap();
        document.save(temp.path()).unwrap();
        assert!(extract_pdf_text(temp.path()).unwrap().contains("Hello PDF"));
    }

    #[test]
    fn extracts_xlsx_cells_shared_strings_and_relationship_order() {
        use std::io::Write;
        use zip::{write::SimpleFileOptions, ZipWriter};
        let temp = tempfile::NamedTempFile::new().unwrap();
        {
            let mut archive = ZipWriter::new(temp.reopen().unwrap());
            archive.start_file("xl/workbook.xml", SimpleFileOptions::default()).unwrap();
            archive.write_all(r#"<workbook><sheets><sheet name="需求矩阵" sheetId="1" r:id="rId2"/><sheet name="说明" sheetId="2" r:id="rId1"/></sheets></workbook>"#.as_bytes()).unwrap();
            archive.start_file("xl/_rels/workbook.xml.rels", SimpleFileOptions::default()).unwrap();
            archive.write_all(br#"<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="worksheets/sheet10.xml"/><Relationship Id="external" Target="https://example.invalid/sheet.xml" TargetMode="External"/></Relationships>"#).unwrap();
            archive.start_file("xl/sharedStrings.xml", SimpleFileOptions::default()).unwrap();
            archive.write_all(r#"<sst><si><t>功能名称</t></si><si><t>登录</t></si></sst>"#.as_bytes()).unwrap();
            archive.start_file("xl/worksheets/sheet1.xml", SimpleFileOptions::default()).unwrap();
            archive.write_all(r#"<worksheet><sheetData><row><c r="A1" t="inlineStr"><is><t>第二张表</t></is></c></row></sheetData></worksheet>"#.as_bytes()).unwrap();
            archive.start_file("xl/worksheets/sheet10.xml", SimpleFileOptions::default()).unwrap();
            archive.write_all(br#"<worksheet><sheetData><row><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C2"><f>SUM(1,2)</f><v>3</v></c></row></sheetData></worksheet>"#).unwrap();
            archive.finish().unwrap();
        }
        let text = extract_xlsx_text(temp.path()).unwrap();
        assert!(text.find("工作表：需求矩阵").unwrap() < text.find("工作表：说明").unwrap());
        assert!(text.find("工作表：需求矩阵").unwrap() < text.find("A1\t第二张表").unwrap());
        assert!(text.contains("A1\t功能名称"));
        assert!(text.contains("C2\t=SUM(1,2) => 3"));
    }

    #[test]
    fn extracts_pptx_slides_in_presentation_relationship_order() {
        use std::io::Write;
        use zip::{write::SimpleFileOptions, ZipWriter};
        let temp = tempfile::NamedTempFile::new().unwrap();
        {
            let mut archive = ZipWriter::new(temp.reopen().unwrap());
            archive.start_file("ppt/presentation.xml", SimpleFileOptions::default()).unwrap();
            archive.write_all(br#"<p:presentation><p:sldIdLst><p:sldId id="2" r:id="rId2"/><p:sldId id="1" r:id="rId1"/></p:sldIdLst></p:presentation>"#).unwrap();
            archive.start_file("ppt/_rels/presentation.xml.rels", SimpleFileOptions::default()).unwrap();
            archive.write_all(br#"<Relationships><Relationship Id="rId1" Target="slides/slide2.xml"/><Relationship Id="rId2" Target="slides/slide10.xml"/></Relationships>"#).unwrap();
            archive.start_file("ppt/slides/slide10.xml", SimpleFileOptions::default()).unwrap();
            archive.write_all("<p:sld><a:p><a:r><a:t>先展示</a:t></a:r></a:p></p:sld>".as_bytes()).unwrap();
            archive.start_file("ppt/slides/slide2.xml", SimpleFileOptions::default()).unwrap();
            archive.write_all("<p:sld><a:p><a:r><a:t>后展示</a:t></a:r></a:p></p:sld>".as_bytes()).unwrap();
            archive.finish().unwrap();
        }
        let text = extract_pptx_text(temp.path()).unwrap();
        assert!(text.find("先展示").unwrap() < text.find("后展示").unwrap());
    }
}
