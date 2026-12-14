use super::{Client, UpdateState, MAX_UPDATE_BYTES};
use std::{
    fs::File,
    io::{Seek, SeekFrom, Write},
    time::{Duration, Instant},
};
use tauri_plugin_http::reqwest::{header, Response};

const DOWNLOAD_ATTEMPTS: u32 = 5;
const DOWNLOAD_DEADLINE: Duration = Duration::from_secs(1800);

pub(super) struct DownloadSource<'source> {
    pub client: &'source Client,
    pub url: &'source str,
    pub state: &'source UpdateState,
}

#[derive(Default)]
struct DownloadCursor {
    received: u64,
    total: u64,
    etag: Option<String>,
}

#[derive(Debug)]
struct TransferFailure {
    message: String,
    retryable: bool,
    delay: Option<Duration>,
}

impl TransferFailure {
    fn fatal(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            retryable: false,
            delay: None,
        }
    }
    fn network(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            retryable: true,
            delay: None,
        }
    }
}

fn range_bounds(value: &str) -> Option<(u64, u64, u64)> {
    let (range, total) = value.strip_prefix("bytes ")?.split_once('/')?;
    let (start, end) = range.split_once('-')?;
    let (start, end, total) = (start.parse().ok()?, end.parse().ok()?, total.parse().ok()?);
    (start <= end && end < total && total <= MAX_UPDATE_BYTES).then_some((start, end, total))
}

fn prepare_response(
    response: &Response,
    file: &mut File,
    cursor: &mut DownloadCursor,
) -> Result<Option<u64>, TransferFailure> {
    let status = response.status().as_u16();
    if matches!(status, 408 | 429 | 500 | 502 | 503 | 504) {
        let delay = response
            .headers()
            .get(header::RETRY_AFTER)
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.parse::<u64>().ok())
            .map(|seconds| Duration::from_secs(seconds.clamp(1, 30)));
        return Err(TransferFailure {
            message: format!("官网下载暂时不可用（HTTP {status}）"),
            retryable: true,
            delay,
        });
    }
    let etag = response
        .headers()
        .get(header::ETAG)
        .and_then(|value| value.to_str().ok())
        .filter(|value| value.starts_with('"') && value.ends_with('"'))
        .map(str::to_owned);
    let length = response.content_length();
    if response
        .headers()
        .get(header::CONTENT_ENCODING)
        .is_some_and(|value| value != "identity")
    {
        return Err(TransferFailure::fatal("官网下载编码异常，请重新检查版本"));
    }
    if status == 206 && cursor.received > 0 {
        let (start, end, total) = response
            .headers()
            .get(header::CONTENT_RANGE)
            .and_then(|value| value.to_str().ok())
            .and_then(range_bounds)
            .ok_or_else(|| TransferFailure::fatal("官网续传范围无效，请重新检查版本"))?;
        if start != cursor.received
            || cursor.total != 0 && total != cursor.total
            || length.is_some_and(|length| length != end - start + 1)
            || cursor.etag.is_some() && etag != cursor.etag
        {
            return Err(TransferFailure::fatal(
                "官网更新包或续传位置已变化，请重新检查版本",
            ));
        }
        cursor.total = total;
        return Ok(Some(end + 1));
    }
    if status != 200 {
        return Err(TransferFailure::fatal(format!(
            "下载官网更新包失败（HTTP {status}），请重新检查版本"
        )));
    }
    if length.is_some_and(|length| length > MAX_UPDATE_BYTES) {
        return Err(TransferFailure::fatal("官网更新包超出大小限制"));
    }
    file.set_len(0)
        .and_then(|_| file.seek(SeekFrom::Start(0)))
        .map_err(|_| TransferFailure::fatal("无法重置更新文件，请检查磁盘权限"))?;
    *cursor = DownloadCursor {
        received: 0,
        total: length.unwrap_or(0),
        etag,
    };
    Ok(length)
}

async fn receive_response(
    mut response: Response,
    file: &mut File,
    state: &UpdateState,
    cursor: &mut DownloadCursor,
    mut report: impl FnMut(&str, u64, u64),
) -> Result<u64, TransferFailure> {
    let end = prepare_response(&response, file, cursor)?;
    let mut last_progress = Instant::now() - Duration::from_secs(1);
    report("downloading", cursor.received, cursor.total);
    loop {
        let chunk = state
            .wait(response.chunk())
            .await
            .map_err(TransferFailure::fatal)?
            .map_err(|_| TransferFailure::network("更新包传输中断或读取超时"))?;
        let Some(chunk) = chunk else {
            break;
        };
        state.check_cancelled().map_err(TransferFailure::fatal)?;
        let next = cursor.received + chunk.len() as u64;
        if next > MAX_UPDATE_BYTES || end.is_some_and(|end| next > end) {
            return Err(TransferFailure::fatal("官网更新包超出声明的大小限制"));
        }
        file.write_all(&chunk)
            .map_err(|_| TransferFailure::fatal("保存更新包失败，请检查磁盘空间和权限"))?;
        cursor.received = next;
        if last_progress.elapsed() >= Duration::from_millis(150) {
            report("downloading", cursor.received, cursor.total);
            last_progress = Instant::now();
        }
    }
    state.check_cancelled().map_err(TransferFailure::fatal)?;
    if cursor.received < 2 || cursor.total != 0 && cursor.total != cursor.received {
        return Err(TransferFailure::network("更新包下载不完整"));
    }
    file.sync_all()
        .map_err(|_| TransferFailure::fatal("写入更新包失败"))?;
    report("verifying", cursor.received, cursor.received);
    Ok(cursor.received)
}

pub(super) async fn download_package(
    source: DownloadSource<'_>,
    file: &mut File,
    report: impl FnMut(serde_json::Value),
) -> Result<u64, String> {
    download_with_policy(
        source,
        file,
        report,
        (DOWNLOAD_ATTEMPTS, Duration::from_secs(1), DOWNLOAD_DEADLINE),
    )
    .await
}

async fn download_with_policy(
    source: DownloadSource<'_>,
    file: &mut File,
    mut report: impl FnMut(serde_json::Value),
    policy: (u32, Duration, Duration),
) -> Result<u64, String> {
    let (attempts, backoff, deadline) = policy;
    let started = Instant::now();
    let mut cursor = DownloadCursor::default();
    for attempt in 0..attempts {
        source.state.check_cancelled()?;
        let remaining = deadline.saturating_sub(started.elapsed());
        if remaining.is_zero() {
            return Err("更新下载已达到整体时限，请稍后重试；当前版本未改变".into());
        }
        let mut request = source
            .client
            .get(source.url)
            .timeout(remaining)
            .header(header::CACHE_CONTROL, "no-cache")
            .header(header::ACCEPT_ENCODING, "identity");
        if cursor.received > 0 {
            request = request.header(header::RANGE, format!("bytes={}-", cursor.received));
            if let Some(etag) = &cursor.etag {
                request = request.header(header::IF_RANGE, etag);
            }
        }
        let result = match source.state.wait(request.send()).await? {
            Ok(response) => receive_response(
                response,
                file,
                source.state,
                &mut cursor,
                |phase, received, total| {
                    report(
                        serde_json::json!({ "phase": phase, "received": received, "total": total }),
                    );
                },
            )
            .await,
            Err(error) => Err(TransferFailure::network(if error.is_timeout() {
                "连接官网下载超时"
            } else {
                "连接官网下载失败"
            })),
        };
        let error = match result {
            Ok(bytes) => return Ok(bytes),
            Err(error) => error,
        };
        source.state.check_cancelled()?;
        if !error.retryable {
            return Err(error.message);
        }
        if attempt + 1 == attempts {
            return Err(format!(
                "{}，已自动重连 {} 次仍未完成，请检查网络或稍后重试；当前版本未改变",
                error.message,
                attempts - 1
            ));
        }
        report(
            serde_json::json!({ "phase": "retrying", "received": cursor.received, "total": cursor.total,
            "retryAttempt": attempt + 1, "retryLimit": attempts - 1 }),
        );
        let delay = error
            .delay
            .unwrap_or(backoff.saturating_mul(1 << attempt.min(3)))
            .min(deadline.saturating_sub(started.elapsed()));
        if !delay.is_zero() {
            source
                .state
                .wait(tauri::async_runtime::spawn_blocking(move || {
                    std::thread::sleep(delay)
                }))
                .await?
                .map_err(|_| "下载重连等待失败")?;
        }
    }
    Err("更新下载未完成".into())
}

#[cfg(test)]
pub(super) async fn save_download(
    response: Response,
    file: &mut File,
    state: &UpdateState,
    report: impl FnMut(&str, u64, u64),
) -> Result<u64, String> {
    receive_response(
        response,
        file,
        state,
        &mut DownloadCursor::default(),
        report,
    )
    .await
    .map_err(|error| error.message)
}

#[cfg(test)]
#[path = "app_update_download_tests.rs"]
mod tests;
