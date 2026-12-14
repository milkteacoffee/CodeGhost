use crate::process_command::background_command;
use crate::workspace::WorkspaceState;
use regex::{Captures, Regex};
use serde::{Deserialize, Serialize};
use std::fs::OpenOptions;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_http::reqwest::Client;

const WEBSITE_URL: &str = "https://modelghost.cn/";
const CONFIG_URL: &str = "https://modelghost.cn/api/public/client-config/codeghost";
const MAX_REPORT_BYTES: usize = 256 * 1024;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SupportCheck {
    pub id: String,
    pub label: String,
    pub status: String,
    pub detail: String,
    pub latency_ms: Option<u128>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SupportDiagnostics {
    pub schema_version: u8,
    pub generated_at: u64,
    pub app_version: String,
    pub runtime_version: String,
    pub platform: String,
    pub architecture: String,
    pub proxy_configured: bool,
    pub checks: Vec<SupportCheck>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub endpoint_stats: Option<EndpointStatsReport>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EndpointStatsReport {
    pub retention_days: u8,
    pub omitted_buckets: u64,
    pub buckets: Vec<EndpointDayStats>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EndpointDayStats {
    pub provider: u32,
    pub model: u32,
    pub day: String,
    pub requests: u64,
    pub failures: u64,
    pub switched_away: u64,
    pub switched_to: u64,
    pub latency_sum: f64,
    pub latency_samples: u64,
}

/// 掩码：优先使用语义化占位符，但绝不比被替换文本更长（保持等长或更短）。
fn redaction_marker(matched: &str, preferred: &str) -> String {
    if preferred.chars().count() <= matched.chars().count() {
        preferred.to_string()
    } else {
        "*".repeat(matched.chars().count())
    }
}

fn url_userinfo_rule() -> &'static Regex {
    static RULE: OnceLock<Regex> = OnceLock::new();
    RULE.get_or_init(|| {
        Regex::new(r"(?i)\b([a-z][a-z0-9+.-]*://)([^\s/\\?#@]+)@")
            .expect("内置 URL 身份清理规则必须合法")
    })
}

fn credential_option_rule() -> &'static Regex {
    static RULE: OnceLock<Regex> = OnceLock::new();
    RULE.get_or_init(|| {
        Regex::new(
            r#"(?i)(^|[\s;|&("'])(--?(?:api[_-]?key|access[_-]?token|auth[_-]?token|token|password|passwd|pwd|secret|credential|authorization))([\t ]+)((?:(?:Basic|Bearer|Digest|Token)[\t ]+)?(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s"';|&]+))"#,
        )
        .expect("内置凭据选项清理规则必须合法")
    })
}

fn authorization_field_rule() -> &'static Regex {
    static RULE: OnceLock<Regex> = OnceLock::new();
    RULE.get_or_init(|| {
        Regex::new(
            r#"(?i)(?:proxy-)?authorization["']?\s*[:=]\s*(?:(?:Basic|Bearer|Digest|Token)\s+)?(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s"',;}]+)"#,
        )
        .expect("内置 Authorization 清理规则必须合法")
    })
}

fn credential_field_rule() -> &'static Regex {
    static RULE: OnceLock<Regex> = OnceLock::new();
    RULE.get_or_init(|| {
        Regex::new(
            r#"(?i)(?:api[_-]?key|access[_-]?token|auth[_-]?token|token|password|passwd|pwd|secret|credential)["']?\s*[=:]\s*(?:(?:Basic|Bearer|Digest|Token)\s+)?(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s"',}]+)"#,
        )
        .expect("内置凭据字段清理规则必须合法")
    })
}

fn standalone_bearer_rule() -> &'static Regex {
    static RULE: OnceLock<Regex> = OnceLock::new();
    RULE.get_or_init(|| {
        Regex::new(r#"(?i)\bBearer\s+[^\s"']+"#).expect("内置 Bearer 清理规则必须合法")
    })
}

fn environment_reference_rule() -> &'static Regex {
    static RULE: OnceLock<Regex> = OnceLock::new();
    RULE.get_or_init(|| {
        Regex::new(
            r"^(?:process\.env\.[A-Za-z_][A-Za-z0-9_]*|import\.meta\.env\.[A-Za-z_][A-Za-z0-9_]*);?$",
        )
        .expect("内置环境变量引用规则必须合法")
    })
}

fn token_run_rule() -> &'static Regex {
    static RULE: OnceLock<Regex> = OnceLock::new();
    RULE.get_or_init(|| Regex::new(r"[^\t ]+").expect("内置分词清理规则必须合法"))
}

fn redact_token_runs(value: &str) -> String {
    token_run_rule()
        .replace_all(value, |caps: &Captures| {
            redaction_marker(&caps[0], "[REDACTED]")
        })
        .into_owned()
}

fn value_after_separator(matched: &str) -> &str {
    match matched.find(['=', ':']) {
        Some(index) => matched[index + 1..].trim(),
        None => matched,
    }
}

/// 生成报告的清理副本：识别常见凭据语法并替换为等长或更短的掩码。
///
/// 绝不改动传入的原对象，也不打印任何输入内容；普通诊断文本、计数与 latency 保持不变。
/// Rust regex 无 lookaround，选项值以 `--` 开头时（说明是下一个选项而非值）在闭包内原样保留。
pub(crate) fn sanitize_support_text(value: &str) -> String {
    let text = url_userinfo_rule()
        .replace_all(value, |caps: &Captures| {
            format!("{}{}@", &caps[1], redaction_marker(&caps[2], "[REDACTED]"))
        })
        .into_owned();
    let text = credential_option_rule()
        .replace_all(&text, |caps: &Captures| {
            if caps[4].starts_with("--") {
                return caps[0].to_string();
            }
            format!(
                "{}{}{}{}",
                &caps[1],
                &caps[2],
                &caps[3],
                redact_token_runs(&caps[4])
            )
        })
        .into_owned();
    let text = authorization_field_rule()
        .replace_all(&text, |caps: &Captures| {
            redaction_marker(&caps[0], "Authorization: [REDACTED]")
        })
        .into_owned();
    let text = credential_field_rule()
        .replace_all(&text, |caps: &Captures| {
            if environment_reference_rule().is_match(value_after_separator(&caps[0])) {
                caps[0].to_string()
            } else {
                redaction_marker(&caps[0], "[REDACTED]")
            }
        })
        .into_owned();
    standalone_bearer_rule()
        .replace_all(&text, |caps: &Captures| {
            redaction_marker(&caps[0], "Bearer [REDACTED]")
        })
        .into_owned()
}

fn sanitize_support_check(item: &SupportCheck) -> SupportCheck {
    SupportCheck {
        id: sanitize_support_text(&item.id),
        label: sanitize_support_text(&item.label),
        status: sanitize_support_text(&item.status),
        detail: sanitize_support_text(&item.detail),
        latency_ms: item.latency_ms,
    }
}

fn sanitize_support_report(report: &SupportDiagnostics) -> SupportDiagnostics {
    SupportDiagnostics {
        schema_version: report.schema_version,
        generated_at: report.generated_at,
        app_version: sanitize_support_text(&report.app_version),
        runtime_version: sanitize_support_text(&report.runtime_version),
        platform: sanitize_support_text(&report.platform),
        architecture: sanitize_support_text(&report.architecture),
        proxy_configured: report.proxy_configured,
        checks: report.checks.iter().map(sanitize_support_check).collect(),
        endpoint_stats: report
            .endpoint_stats
            .as_ref()
            .map(|stats| EndpointStatsReport {
                retention_days: stats.retention_days,
                omitted_buckets: stats.omitted_buckets,
                buckets: stats
                    .buckets
                    .iter()
                    .map(|bucket| EndpointDayStats {
                        provider: bucket.provider,
                        model: bucket.model,
                        day: sanitize_support_text(&bucket.day),
                        requests: bucket.requests,
                        failures: bucket.failures,
                        switched_away: bucket.switched_away,
                        switched_to: bucket.switched_to,
                        latency_sum: bucket.latency_sum,
                        latency_samples: bucket.latency_samples,
                    })
                    .collect(),
            }),
    }
}

fn check(id: &str, label: &str, status: &str, detail: impl Into<String>) -> SupportCheck {
    SupportCheck {
        id: id.to_string(),
        label: label.to_string(),
        status: status.to_string(),
        detail: sanitize_support_text(&detail.into()),
        latency_ms: None,
    }
}

async fn probe_https(client: &Client, id: &str, label: &str, url: &str) -> SupportCheck {
    let started = Instant::now();
    let result = client
        .get(url)
        .header("Accept", "application/json,text/html")
        .send()
        .await;
    let elapsed = started.elapsed().as_millis();
    let mut item = match result {
        Ok(response) if response.status().is_success() => check(
            id,
            label,
            "passed",
            format!("HTTPS 可访问（HTTP {}）", response.status().as_u16()),
        ),
        Ok(response) => check(
            id,
            label,
            "failed",
            format!("服务器返回 HTTP {}", response.status().as_u16()),
        ),
        Err(error) if error.is_timeout() => {
            check(id, label, "failed", "连接超时，请检查网络或代理")
        }
        Err(_) => check(
            id,
            label,
            "failed",
            "HTTPS/TLS 连接失败，请检查证书、代理或网络",
        ),
    };
    item.latency_ms = Some(elapsed);
    item
}

async fn probe_release_config(client: &Client) -> SupportCheck {
    let started = Instant::now();
    let result = client
        .get(CONFIG_URL)
        .header("Accept", "application/json")
        .send()
        .await;
    let elapsed = started.elapsed().as_millis();
    let mut item = match result {
        Ok(response) if !response.status().is_success() => check(
            "release-config",
            "CodeGhost 发布清单",
            "failed",
            format!("服务器返回 HTTP {}", response.status().as_u16()),
        ),
        Ok(response) => match response.bytes().await.ok().and_then(|content| {
            if content.len() > 1024 * 1024 {
                None
            } else {
                serde_json::from_slice::<serde_json::Value>(&content).ok()
            }
        }) {
            Some(value) => {
                let data = value.get("data").unwrap_or(&value);
                let product_ok =
                    data.get("product").and_then(|item| item.as_str()) == Some("codeghost");
                let version_ok = data
                    .pointer("/release/version")
                    .and_then(|item| item.as_str())
                    .is_some_and(|value| !value.trim().is_empty());
                if product_ok && version_ok {
                    check(
                        "release-config",
                        "CodeGhost 发布清单",
                        "passed",
                        "发布清单结构与产品标识有效",
                    )
                } else {
                    check(
                        "release-config",
                        "CodeGhost 发布清单",
                        "failed",
                        "发布清单内容无效或缺少版本信息",
                    )
                }
            }
            None => check(
                "release-config",
                "CodeGhost 发布清单",
                "failed",
                "发布清单不是有效 JSON 或内容超过安全上限",
            ),
        },
        Err(error) if error.is_timeout() => check(
            "release-config",
            "CodeGhost 发布清单",
            "failed",
            "连接超时，请检查网络或代理",
        ),
        Err(_) => check(
            "release-config",
            "CodeGhost 发布清单",
            "failed",
            "HTTPS/TLS 连接失败，请检查证书、代理或网络",
        ),
    };
    item.latency_ms = Some(elapsed);
    item
}

fn git_check() -> SupportCheck {
    match background_command("git").arg("--version").output() {
        Ok(output) if output.status.success() => {
            let version = String::from_utf8_lossy(&output.stdout)
                .trim()
                .chars()
                .take(120)
                .collect::<String>();
            check(
                "git",
                "Git 命令",
                "passed",
                if version.is_empty() {
                    "Git 可用".to_string()
                } else {
                    version
                },
            )
        }
        _ => check(
            "git",
            "Git 命令",
            "warning",
            "未找到 Git；对话仍可使用，但 Git 审查、提交与 Worktree 不可用",
        ),
    }
}

fn local_data_check(app: &AppHandle) -> SupportCheck {
    let directory = match app.path().app_local_data_dir() {
        Ok(path) => path,
        Err(_) => {
            return check(
                "local-data",
                "本地数据目录",
                "failed",
                "无法解析应用本地数据目录",
            )
        }
    };
    if std::fs::create_dir_all(&directory).is_err() {
        return check(
            "local-data",
            "本地数据目录",
            "failed",
            "应用本地数据目录不可创建",
        );
    }
    let probe = directory.join(format!(".support-probe-{}", std::process::id()));
    match std::fs::write(&probe, b"CodeGhost support probe") {
        Ok(()) => {
            let _ = std::fs::remove_file(probe);
            check(
                "local-data",
                "本地数据目录",
                "passed",
                "可写；报告不会包含目录路径",
            )
        }
        Err(_) => check(
            "local-data",
            "本地数据目录",
            "failed",
            "目录不可写，会影响会话和本地设置",
        ),
    }
}

fn workspace_check(workspace: &WorkspaceState, workspace_path: Option<&str>) -> SupportCheck {
    let Some(path) = workspace_path.filter(|value| !value.trim().is_empty()) else {
        return check(
            "workspace",
            "当前会话工作区",
            "warning",
            "当前会话尚未选择工作区",
        );
    };
    match workspace.root_for(Some(path)) {
        Ok(root) if root.is_dir() => check(
            "workspace",
            "当前会话工作区",
            "passed",
            "目录存在且已由用户授权；报告不会包含路径",
        ),
        _ => check(
            "workspace",
            "当前会话工作区",
            "failed",
            "目录不存在或授权已经失效，请重新选择工作区",
        ),
    }
}

fn proxy_is_configured() -> bool {
    [
        "HTTPS_PROXY",
        "https_proxy",
        "HTTP_PROXY",
        "http_proxy",
        "ALL_PROXY",
        "all_proxy",
    ]
    .iter()
    .any(|name| std::env::var_os(name).is_some())
}

#[tauri::command]
pub async fn run_support_diagnostics(
    app: AppHandle,
    workspace: State<'_, WorkspaceState>,
    workspace_path: Option<String>,
    product_version: String,
) -> Result<SupportDiagnostics, String> {
    let workspace = workspace_check(&workspace, workspace_path.as_deref());
    let client = Client::builder()
        .timeout(Duration::from_secs(10))
        .user_agent("CodeGhost-Support-Diagnostics/1")
        .build()
        .map_err(|_| "无法初始化网络诊断".to_string())?;
    let website = probe_https(&client, "website", "ModelGhost 官网 HTTPS", WEBSITE_URL).await;
    let config = probe_release_config(&client).await;
    let product_version = product_version.trim();
    let app_version = if !product_version.is_empty() && product_version.len() <= 32 {
        product_version.to_string()
    } else {
        env!("CARGO_PKG_VERSION").to_string()
    };
    let report = SupportDiagnostics {
        schema_version: 1,
        generated_at: SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs(),
        app_version,
        runtime_version: env!("CARGO_PKG_VERSION").to_string(),
        platform: std::env::consts::OS.to_string(),
        architecture: std::env::consts::ARCH.to_string(),
        proxy_configured: proxy_is_configured(),
        endpoint_stats: None,
        checks: vec![
            website,
            config,
            git_check(),
            local_data_check(&app),
            workspace,
        ],
    };
    Ok(sanitize_support_report(&report))
}

fn write_report(path: &Path, report: &SupportDiagnostics) -> Result<(), String> {
    if !path.is_absolute()
        || path
            .extension()
            .and_then(|value| value.to_str())
            .map(|value| value.eq_ignore_ascii_case("json"))
            != Some(true)
    {
        return Err("诊断报告必须保存为绝对路径的 .json 文件".to_string());
    }
    let parent = path
        .parent()
        .ok_or_else(|| "诊断报告缺少父目录".to_string())?;
    if !parent.is_dir() {
        return Err("诊断报告的目标目录不存在".to_string());
    }
    let sanitized = sanitize_support_report(report);
    let content =
        serde_json::to_vec_pretty(&sanitized).map_err(|_| "无法生成诊断报告".to_string())?;
    if content.len() > MAX_REPORT_BYTES {
        return Err("诊断报告超过 256 KB 安全上限".to_string());
    }
    let mut file = OpenOptions::new()
        .create(true)
        .truncate(true)
        .write(true)
        .open(path)
        .map_err(|error| format!("无法创建诊断报告：{error}"))?;
    file.write_all(&content)
        .map_err(|error| format!("无法写入诊断报告：{error}"))
}

#[tauri::command]
pub fn export_support_diagnostics(path: String, report: SupportDiagnostics) -> Result<(), String> {
    write_report(&PathBuf::from(path), &report)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_report() -> SupportDiagnostics {
        SupportDiagnostics {
            schema_version: 1,
            generated_at: 1,
            app_version: "0.1.0".into(),
            runtime_version: "0.1.0".into(),
            platform: "windows".into(),
            architecture: "x86_64".into(),
            proxy_configured: true,
            endpoint_stats: None,
            checks: vec![check("website", "官网", "passed", "HTTPS 可访问")],
        }
    }

    fn raw_check(id: &str, label: &str, status: &str, detail: &str) -> SupportCheck {
        SupportCheck {
            id: id.into(),
            label: label.into(),
            status: status.into(),
            detail: detail.into(),
            latency_ms: None,
        }
    }

    const INJECTED_SECRETS: [&str; 14] = [
        "sk-live-SECRET-TOKEN-123",
        "ghp_SECRETVALUE0001",
        "pass-SECRET",
        "sk-SECRET-KEY-0002",
        "hunter2-SECRET",
        "sk-stand-SECRET-0003",
        "SECRET-DAY-VALUE",
        "QVBJX1NFQ1JFVA",
        "sk-runtime-SECRET-0004",
        "SECRET-PLATFORM-0005",
        "SECRET-ARCH-0006",
        "SECRET-ID-0007",
        "SECRET-LABEL-0008",
        "SECRET-STATUS-0009",
    ];

    fn injected_report() -> SupportDiagnostics {
        SupportDiagnostics {
            schema_version: 1,
            generated_at: 1,
            app_version: "Authorization: Basic QVBJX1NFQ1JFVA==".into(),
            runtime_version: "runtime token=sk-runtime-SECRET-0004".into(),
            platform: "windows api_key=SECRET-PLATFORM-0005".into(),
            architecture: "x86_64 Authorization: Bearer SECRET-ARCH-0006".into(),
            proxy_configured: false,
            checks: vec![
                raw_check(
                    "credential=SECRET-ID-0007 website",
                    "官网 token=SECRET-LABEL-0008",
                    "passed api_key=SECRET-STATUS-0009",
                    "Authorization: Bearer sk-live-SECRET-TOKEN-123",
                ),
                raw_check(
                    "git",
                    "Git 命令",
                    "passed",
                    "git --version --token \"ghp_SECRETVALUE0001\"",
                ),
                raw_check(
                    "workspace",
                    "工作区",
                    "passed",
                    "https://user:pass-SECRET@example.com/repo",
                ),
                raw_check(
                    "local-data",
                    "本地数据",
                    "passed",
                    "api_key=sk-SECRET-KEY-0002",
                ),
                raw_check(
                    "release-config",
                    "发布清单",
                    "passed",
                    "password: hunter2-SECRET",
                ),
                raw_check(
                    "proxy",
                    "代理",
                    "passed",
                    "standalone Bearer sk-stand-SECRET-0003",
                ),
            ],
            endpoint_stats: Some(EndpointStatsReport {
                retention_days: 14,
                omitted_buckets: 0,
                buckets: vec![EndpointDayStats {
                    provider: 1,
                    model: 2,
                    day: "token=SECRET-DAY-VALUE".into(),
                    requests: 3,
                    failures: 0,
                    switched_away: 0,
                    switched_to: 0,
                    latency_sum: 1.5,
                    latency_samples: 3,
                }],
            }),
        }
    }

    #[test]
    fn write_report_redacts_injected_credentials_across_all_string_fields() {
        let report = injected_report();
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("support.json");
        write_report(&path, &report).unwrap();
        let content = std::fs::read_to_string(&path).unwrap();
        for secret in INJECTED_SECRETS {
            assert!(!content.contains(secret), "诊断报告泄露凭据：{secret}");
        }
        // 运行中的原对象必须保持不变（write_report 只写序列化副本）。
        assert!(report.checks[0].detail.contains("sk-live-SECRET-TOKEN-123"));
        assert!(report.endpoint_stats.as_ref().unwrap().buckets[0]
            .day
            .contains("SECRET-DAY-VALUE"));
    }

    #[test]
    fn export_support_diagnostics_redacts_injected_credentials() {
        let report = injected_report();
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("exported.json");
        export_support_diagnostics(path.to_string_lossy().to_string(), report).unwrap();
        let content = std::fs::read_to_string(&path).unwrap();
        for secret in INJECTED_SECRETS {
            assert!(!content.contains(secret), "导出报告泄露凭据：{secret}");
        }
    }

    #[test]
    fn endpoint_stats_survive_export_without_identity_fields() {
        let mut report = sample_report();
        report.schema_version = 2;
        report.endpoint_stats = Some(
            serde_json::from_value(serde_json::json!({
                "retentionDays": 14, "omittedBuckets": 2, "buckets": [{
                    "provider": 1, "model": 2, "day": "2026-09-19", "requests": 3,
                    "failures": 1, "switchedAway": 1, "switchedTo": 0,
                    "latencySum": 123.5, "latencySamples": 3,
                    "providerId": "private-identity", "apiKey": "private-credential"
                }]
            }))
            .unwrap(),
        );
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("stats.json");
        write_report(&path, &report).unwrap();
        let content = std::fs::read_to_string(path).unwrap();
        let restored: SupportDiagnostics = serde_json::from_str(&content).unwrap();
        let stats = restored.endpoint_stats.unwrap();
        assert_eq!(stats.retention_days, 14);
        assert_eq!(stats.omitted_buckets, 2);
        assert_eq!(stats.buckets[0].requests, 3);
        assert_eq!(stats.buckets[0].latency_sum, 123.5);
        assert!(!content.contains("private-identity"));
        assert!(!content.contains("private-credential"));
        assert!(!content.contains("providerId"));
        let legacy = serde_json::to_value(sample_report()).unwrap();
        assert!(serde_json::from_value::<SupportDiagnostics>(legacy)
            .unwrap()
            .endpoint_stats
            .is_none());
    }

    #[test]
    fn diagnostic_report_is_bounded_and_contains_no_secret_fields() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("support.json");
        write_report(&path, &sample_report()).unwrap();
        let content = std::fs::read_to_string(path).unwrap();
        assert!(content.contains("proxyConfigured"));
        assert!(
            !content.contains("proxyUrl")
                && !content.contains("apiKey")
                && !content.contains("accessToken")
        );
        assert!(write_report(Path::new("relative.json"), &sample_report()).is_err());
        assert!(write_report(&directory.path().join("support.txt"), &sample_report()).is_err());
    }

    #[test]
    fn sanitize_support_text_redacts_common_credential_syntax() {
        let cases = [
            (
                "Authorization: Bearer sk-live-0123456789",
                "sk-live-0123456789",
            ),
            ("Authorization: Basic QVBJX1NFQ1JFVA==", "QVBJX1NFQ1JFVA"),
            (
                "Authorization: bare-credential-0123456789",
                "bare-credential-0123456789",
            ),
            ("api_key=sk-key-0123456789", "sk-key-0123456789"),
            ("token: ghp_token_0123456789", "ghp_token_0123456789"),
            ("password: hunter2-0123456789", "hunter2-0123456789"),
            ("credential=cred-0123456789", "cred-0123456789"),
            (
                "tool --token \"ghp quoted 0123456789\"",
                "ghp quoted 0123456789",
            ),
            ("tool --password 'pw-0123456789'", "pw-0123456789"),
            ("tool --auth-token tok-0123456789", "tok-0123456789"),
            (
                "https://user:pass-0123456789@example.test/repo",
                "pass-0123456789",
            ),
            (
                "standalone Bearer sk-stand-0123456789",
                "sk-stand-0123456789",
            ),
        ];
        for (text, secret) in cases {
            let cleaned = sanitize_support_text(text);
            assert!(!cleaned.contains(secret), "未清理凭据：{text}");
            assert!(
                cleaned.chars().count() <= text.chars().count(),
                "清理后长度增长：{text}"
            );
            assert_eq!(
                sanitize_support_text(&cleaned),
                cleaned,
                "清理不幂等：{text}"
            );
        }
    }

    #[test]
    fn sanitize_support_text_preserves_ordinary_diagnostics() {
        let cases = [
            "HTTPS 可访问（HTTP 200）",
            "Git 可用",
            "tool --tokenize file.txt",
            "tool --token-count 42",
            "https://example.test/repo.git",
            "user@example.test",
            "src/auth/token.ts",
            "const api_key = process.env.API_KEY;",
            "Authorization failed with status 401",
            "const credentialCount = 42;",
            "普通测试输出",
        ];
        for text in cases {
            assert_eq!(sanitize_support_text(text), text, "普通文本被改动：{text}");
        }
        // 后续选项在清理后仍然保留。
        let cleaned = sanitize_support_text("tool --token sk-live-0123456789 --verbose");
        assert!(cleaned.ends_with(" --verbose"), "后续选项被吞掉：{cleaned}");
    }

    #[test]
    fn check_boundary_sanitizes_detail_without_touching_structure() {
        let item = check(
            "git",
            "Git 命令",
            "passed",
            "git --version --token \"ghp_SECRETVALUE0001\"",
        );
        assert!(!item.detail.contains("ghp_SECRETVALUE0001"));
        assert_eq!(item.id, "git");
        assert_eq!(item.label, "Git 命令");
        assert_eq!(item.status, "passed");
        assert_eq!(item.latency_ms, None);
    }

    #[test]
    fn sanitize_support_report_covers_every_string_field_and_keeps_original() {
        let report = injected_report();
        let cleaned = sanitize_support_report(&report);
        let serialized = serde_json::to_string(&cleaned).unwrap();
        for secret in INJECTED_SECRETS {
            assert!(!serialized.contains(secret), "清理副本仍含凭据：{secret}");
        }
        // 运行中的原对象保持不变。
        let original = serde_json::to_string(&report).unwrap();
        for secret in INJECTED_SECRETS {
            assert!(original.contains(secret), "原对象被改动：{secret}");
        }
        // 计数、latency 与基础字段保持不变。
        let stats = cleaned.endpoint_stats.unwrap();
        assert_eq!(stats.retention_days, 14);
        assert_eq!(stats.buckets[0].requests, 3);
        assert_eq!(stats.buckets[0].latency_samples, 3);
        assert_eq!(stats.buckets[0].latency_sum, 1.5);
        assert_eq!(cleaned.schema_version, 1);
        assert_eq!(cleaned.generated_at, 1);
        assert_eq!(cleaned.checks.len(), report.checks.len());
    }

    #[test]
    fn oversized_report_is_rejected_without_overwriting_existing_file() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("support.json");
        std::fs::write(&path, b"sentinel").unwrap();
        let mut report = sample_report();
        report.checks[0].detail = "x".repeat(MAX_REPORT_BYTES + 1024);
        assert!(write_report(&path, &report).is_err());
        assert_eq!(std::fs::read(&path).unwrap(), b"sentinel");
    }

    #[test]
    fn write_report_enforces_absolute_json_path_constraints() {
        let directory = tempfile::tempdir().unwrap();
        assert!(write_report(Path::new("relative.json"), &sample_report()).is_err());
        assert!(write_report(&directory.path().join("support.txt"), &sample_report()).is_err());
        let missing_parent = directory.path().join("nested").join("support.json");
        assert!(write_report(&missing_parent, &sample_report()).is_err());
    }
}
