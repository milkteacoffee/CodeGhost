use super::*;
use zip::{write::SimpleFileOptions, CompressionMethod, ZipWriter};

pub(super) fn write(
    store: &TraceStore,
    path: &Path,
    product_version: &str,
    client_dropped_events: u32,
) -> Result<Value, String> {
    if !path.is_absolute()
        || path
            .extension()
            .and_then(|text| text.to_str())
            .is_none_or(|text| !text.eq_ignore_ascii_case("zip"))
    {
        return Err("模型 Trace 必须导出为绝对路径的 ZIP 文件".into());
    }
    let parent = path.parent().ok_or("Trace 导出缺少父目录")?;
    checked_directory(parent)?;
    if path.exists() {
        return Err("导出文件已存在，请另选名称；不会覆盖已有文件".into());
    }
    let _lock = StoreProcessLock::acquire(&store.directory)?;
    let policy = store.policy()?;
    store.prune(&policy, 0)?;
    let files = store.files()?;
    let mut staged = tempfile::NamedTempFile::new_in(parent).map_err(io_error)?;
    let options = SimpleFileOptions::default()
        .compression_method(CompressionMethod::Deflated)
        .unix_permissions(0o600);
    let mut earliest: Option<u64> = None;
    let mut latest: Option<u64> = None;
    {
        let mut archive = ZipWriter::new(staged.as_file_mut());
        archive
            .start_file("requests.jsonl", options)
            .map_err(|_| "无法创建 Trace 记录文件")?;
        for file in &files {
            let content = read_checked(&file.path, MAX_EVENT_BYTES)?;
            let record: Value = serde_json::from_slice(&content)
                .map_err(|_| "Trace 记录损坏，导出未完成，不会静默跳过")?;
            if record["format"] != "codeghost.model-trace.event.v1" {
                return Err("Trace 文件版本不受支持".into());
            }
            let event: Event = serde_json::from_value(record["event"].clone())
                .map_err(|_| "Trace 记录结构无效")?;
            validate_event(&event)?;
            earliest = Some(earliest.map_or(event.timestamp, |value| value.min(event.timestamp)));
            latest = Some(latest.map_or(event.timestamp, |value| value.max(event.timestamp)));
            serde_json::to_writer(&mut archive, &record).map_err(|_| "Trace 记录写入失败")?;
            archive.write_all(b"\n").map_err(io_error)?;
        }
        archive
            .start_file("manifest.json", options)
            .map_err(|_| "无法创建 Trace 清单")?;
        let version = if product_version.len() <= 32
            && product_version
                .chars()
                .all(|value| value.is_ascii_digit() || matches!(value, 'v' | '.'))
        {
            product_version
        } else {
            "unknown"
        };
        serde_json::to_writer_pretty(&mut archive, &json!({"format":"codeghost.model-trace.bundle.v1", "generatedAt":now(), "productVersion":version,
            "events":files.len(), "earliestTimestamp":earliest, "latestTimestamp":latest, "policy":policy, "maxTotalBytes":MAX_TOTAL_BYTES, "maxFiles":MAX_FILES,
            "clientDroppedEvents":client_dropped_events, "clientDroppedEventsScope":"exporting-desktop-js-session-only",
            "completenessGuaranteed":false, "scope":"retained-local-records-only", "tamperResistant":false, "automaticUpload":false,
            "contentPolicy":"请求正文仅在明确启用后记录；移除认证头、已知凭据、原生思考回放和内联媒体，超限或非JSON明确标记。启用前、过期和容量淘汰的记录不在此包中。",
            "limitations":"本地记录可被本机用户修改或删除；不是不可篡改账单或用途判定，不能防止其他客户端使用公司密钥。脱敏为尽力处理，正文可能含商业代码或个人信息，发送前人工检查。"})).map_err(|_| "Trace 清单写入失败")?;
        archive
            .start_file("README.txt", options)
            .map_err(|_| "无法创建 Trace 说明")?;
        archive.write_all("CodeGhost 模型请求 Trace\nrequests.jsonl 按 traceId 关联 request、headers、transport-end 与 result。requestId 可对应本地费用预约；sessionId 对应会话；upstreamRequestId 由供应商返回，未返回时为空。\n每次重试/切换是独立Trace。transport-end=completed仅代表响应体读完，不能证明模型或任务成功；聊天语义结果和Token见result，取消或崩溃可缺少结束事件。\n记录仅包含本机实际经过统一模型传输通道的POST；不记录模型目录GET、下载、原始响应正文、隐藏思考或网络认证头。独立第三方客户端、启用前与被保留策略清理的记录不在范围内。\n关闭后不再新增，旧正文仍在保留期内，不因关闭而被改写。Trace导出含敏感业务信息，请核查后仅交给获授权的审计人员，不会自动上传。\n本地审计不是企业强制控制面。需要不可绕过、员工身份认证、不可篡改留存时，应使用企业模型网关和短期凭据。\n".as_bytes()).map_err(io_error)?;
        archive.write_all("完整性边界：clientDroppedEvents仅反映导出桌面窗口本次运行期的诊断，不能证明其他进程或历史无缺失。媒体生成只记录请求与传输，不记录解析后生成结果或最终媒体费用。Trace对应应用层providerFetch；底层传输回退不是独立网络抓包。request事件代表已准备发送，可能在上游收到前取消。".as_bytes()).map_err(io_error)?;
        archive.finish().map_err(|_| "Trace ZIP未完整写入")?;
    }
    let bytes = staged.as_file().metadata().map_err(io_error)?.len();
    staged.as_file().sync_all().map_err(io_error)?;
    staged
        .persist_noclobber(path)
        .map_err(|error| io_error(error.error))?;
    Ok(json!({"events":files.len(), "bytes":bytes}))
}
