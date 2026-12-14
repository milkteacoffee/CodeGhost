use serde::{Deserialize, Serialize};
use std::fs::OpenOptions;
use std::io::Write;
use std::path::{Path, PathBuf};

const MAX_ENTRIES: usize = 100;
const MAX_EXPORT_BYTES: usize = 128 * 1024;

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct McpAuditExportEntry {
    timestamp: String,
    server_name: String,
    tool_name: String,
    duration_ms: u64,
    outcome: String,
    detail: String,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct McpAuditExport {
    schema_version: u8,
    product: String,
    generated_at: String,
    entries: Vec<McpAuditExportEntry>,
}

fn bounded(value: &str, max: usize) -> bool {
    !value.contains('\0') && value.chars().count() <= max
}

fn validate_report(report: &McpAuditExport) -> Result<(), String> {
    if report.schema_version != 1 || report.product != "CodeGhost" {
        return Err("MCP 审计文件版本或产品标识无效".to_string());
    }
    if !bounded(&report.generated_at, 64) || report.entries.len() > MAX_ENTRIES {
        return Err("MCP 审计记录数量或生成时间无效".to_string());
    }
    for entry in &report.entries {
        if !bounded(&entry.timestamp, 64)
            || !bounded(&entry.server_name, 120)
            || !bounded(&entry.tool_name, 160)
            || !bounded(&entry.detail, 160)
            || entry.duration_ms > 86_400_000
            || !matches!(entry.outcome.as_str(), "succeeded" | "failed" | "recovered")
        {
            return Err("MCP 审计记录包含无效或超限字段".to_string());
        }
    }
    Ok(())
}

fn write_report(path: &Path, report: &McpAuditExport) -> Result<(), String> {
    if !path.is_absolute()
        || path
            .extension()
            .and_then(|value| value.to_str())
            .map(|value| value.eq_ignore_ascii_case("json"))
            != Some(true)
    {
        return Err("MCP 审计必须保存为绝对路径的 .json 文件".to_string());
    }
    let parent = path
        .parent()
        .ok_or_else(|| "MCP 审计缺少父目录".to_string())?;
    if !parent.is_dir() {
        return Err("MCP 审计的目标目录不存在".to_string());
    }
    validate_report(report)?;
    let content =
        serde_json::to_vec_pretty(report).map_err(|_| "无法生成 MCP 审计文件".to_string())?;
    if content.len() > MAX_EXPORT_BYTES {
        return Err("MCP 审计超过 128 KB 安全上限".to_string());
    }
    let mut file = OpenOptions::new()
        .create(true)
        .truncate(true)
        .write(true)
        .open(path)
        .map_err(|error| format!("无法创建 MCP 审计文件：{error}"))?;
    file.write_all(&content)
        .map_err(|error| format!("无法写入 MCP 审计文件：{error}"))
}

#[tauri::command]
pub fn export_mcp_audit(path: String, report: McpAuditExport) -> Result<(), String> {
    write_report(&PathBuf::from(path), &report)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_report() -> McpAuditExport {
        McpAuditExport {
            schema_version: 1,
            product: "CodeGhost".into(),
            generated_at: "2026-09-08T13:00:00.000Z".into(),
            entries: vec![McpAuditExportEntry {
                timestamp: "2026-09-08T12:59:59.000Z".into(),
                server_name: "文档服务".into(),
                tool_name: "search".into(),
                duration_ms: 128,
                outcome: "succeeded".into(),
                detail: "调用完成".into(),
            }],
        }
    }

    #[test]
    fn export_is_bounded_and_contains_only_summary_fields() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("mcp-audit.json");
        write_report(&path, &sample_report()).unwrap();
        let content = std::fs::read_to_string(path).unwrap();
        assert!(content.contains("serverName") && content.contains("toolName"));
        assert!(
            !content.contains("arguments")
                && !content.contains("result")
                && !content.contains("headers")
        );
        assert!(write_report(Path::new("relative.json"), &sample_report()).is_err());
        assert!(write_report(&directory.path().join("audit.txt"), &sample_report()).is_err());
    }

    #[test]
    fn export_rejects_invalid_outcome_and_oversized_history() {
        let mut invalid = sample_report();
        invalid.entries[0].outcome = "unknown".into();
        assert!(validate_report(&invalid).is_err());
        let mut oversized = sample_report();
        let entry = oversized.entries.pop().unwrap();
        oversized.entries = (0..=MAX_ENTRIES)
            .map(|_| McpAuditExportEntry {
                timestamp: entry.timestamp.clone(),
                server_name: entry.server_name.clone(),
                tool_name: entry.tool_name.clone(),
                duration_ms: entry.duration_ms,
                outcome: entry.outcome.clone(),
                detail: entry.detail.clone(),
            })
            .collect();
        assert!(validate_report(&oversized).is_err());
    }
}
