use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::io::Read;
use std::path::PathBuf;
use std::time::Duration;
use tauri::{AppHandle, Emitter};
use tauri_plugin_http::reqwest::{redirect::Policy, Client, Response};

const API: &str = "https://modelghost.cn/api/feedback";
const MIB: u64 = 1024 * 1024;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FeedbackInput {
    request_id: String,
    kind: String,
    title: String,
    content: String,
    contact: String,
    app_version: String,
    attachments: Vec<String>,
}

#[derive(Serialize)]
pub struct FeedbackReceipt {
    id: String,
}

struct PreparedFile {
    filename: String,
    media_type: &'static str,
    bytes: Vec<u8>,
    sha256: String,
}

fn validate_input(input: &FeedbackInput) -> Result<(), String> {
    if !matches!(input.kind.as_str(), "bug" | "idea")
        || !(2..=120).contains(&input.title.trim().chars().count())
        || !(10..=10000).contains(&input.content.trim().chars().count())
        || input.contact.trim().chars().count() > 255
        || input.app_version.chars().count() > 64
        || input.attachments.len() > 5
        || input.request_id.len() != 36
        || !input.request_id.chars().all(|character| character.is_ascii_hexdigit() || character == '-')
    {
        return Err("请检查反馈内容：标题 2～120 字、描述 10～10000 字，附件最多 5 个".into());
    }
    Ok(())
}

fn prepare_files(paths: Vec<String>) -> Result<Vec<PreparedFile>, String> {
    let mut total = 0;
    let mut result = Vec::new();
    for raw in paths {
        let path = PathBuf::from(raw);
        let metadata = std::fs::symlink_metadata(&path).map_err(|_| "附件不可读，请重新选择")?;
        if !path.is_absolute() || !metadata.is_file() || metadata.file_type().is_symlink() {
            return Err("附件必须是你选择的本地图片或视频文件".into());
        }
        let suffix = path.extension().and_then(|value| value.to_str()).unwrap_or("").to_ascii_lowercase();
        let media_type = match suffix.as_str() {
            "png" => "image/png", "jpg" | "jpeg" => "image/jpeg", "gif" => "image/gif",
            "webp" => "image/webp", "mp4" => "video/mp4", "mov" => "video/quicktime", "webm" => "video/webm",
            _ => return Err("仅支持 PNG、JPEG、GIF、WebP、MP4、MOV、WebM".into()),
        };
        let limit = if media_type.starts_with("image/") { 10 * MIB } else { 50 * MIB };
        if metadata.len() == 0 || metadata.len() > limit {
            return Err("图片限 10 MiB，视频限 50 MiB，不支持空文件".into());
        }
        let filename = path.file_name().and_then(|value| value.to_str()).ok_or("附件文件名无效")?.to_string();
        if filename.chars().count() > 160 || filename.chars().any(|character| character.is_control()) {
            return Err("附件文件名过长或包含控制字符，请重命名".into());
        }
        let mut bytes = Vec::new();
        std::fs::File::open(&path).map_err(|_| "附件不可读，请重新选择")?
            .take(limit + 1).read_to_end(&mut bytes).map_err(|_| "读取附件失败")?;
        total += bytes.len() as u64;
        if bytes.len() as u64 != metadata.len() || bytes.len() as u64 > limit || total > 100 * MIB {
            return Err("附件已变化或合计超过 100 MiB，请重新选择".into());
        }
        let sha256 = format!("{:x}", Sha256::digest(&bytes));
        if !result.iter().any(|file: &PreparedFile| file.sha256 == sha256) {
            result.push(PreparedFile { filename, media_type, bytes, sha256 });
        }
    }
    Ok(result)
}

fn result_data(value: Value, success: bool) -> Result<Value, String> {
    if !success || value.get("code").and_then(Value::as_i64) != Some(0) {
        return Err(value.get("message").and_then(Value::as_str).unwrap_or("反馈提交失败，请稍后重试").to_string());
    }
    Ok(value.get("data").cloned().unwrap_or(Value::Null))
}

async fn response_data(mut response: Response) -> Result<Value, String> {
    let success = response.status().is_success();
    if response.status().as_u16() == 401 {
        return Err("登录已过期，请重新登录官网账号后重试".into());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "读取官网响应失败，请重试")? {
        if bytes.len() + chunk.len() > 65536 {
            return Err("官网响应异常，请稍后重试".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    let value = serde_json::from_slice(&bytes).map_err(|_| "官网响应异常，请稍后重试")?;
    result_data(value, success)
}

fn progress(app: &AppHandle, request_id: &str, message: &str) {
    let _ = app.emit("feedback://progress", json!({ "requestId": request_id, "message": message }));
}

#[tauri::command]
pub async fn submit_feedback(app: AppHandle, input: FeedbackInput) -> Result<FeedbackReceipt, String> {
    validate_input(&input)?;
    let token = crate::account::read_token()?.ok_or("请先登录官网账号后提交反馈")?;
    let paths = input.attachments.clone();
    progress(&app, &input.request_id, "正在检查附件…");
    let files = tauri::async_runtime::spawn_blocking(move || prepare_files(paths)).await
        .map_err(|_| "附件检查失败")??;
    let client = Client::builder().redirect(Policy::none()).connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(150)).build().map_err(|_| "无法连接官网")?;
    progress(&app, &input.request_id, "正在创建反馈…");
    let response = client.post(API).bearer_auth(&token).header("Content-Type", "application/json").body(json!({
        "request_id": input.request_id, "product_code": "codeghost", "kind": input.kind,
        "title": input.title.trim(), "content": input.content.trim(), "contact": input.contact.trim(),
        "app_version": input.app_version, "platform": format!("{} {}", std::env::consts::OS, std::env::consts::ARCH),
    }).to_string()).send().await.map_err(|_| "连接官网失败，请检查网络后重试；不会自动重复提交")?;
    let data = response_data(response).await?;
    let id = data.get("id").and_then(Value::as_str).filter(|value| value.len() == 32 && value.chars().all(|character| character.is_ascii_hexdigit()))
        .ok_or("官网返回的反馈编号无效")?.to_string();
    if data.get("status").and_then(Value::as_str) != Some("draft") {
        return Ok(FeedbackReceipt { id });
    }
    let existing = response_data(client.get(format!("{API}/{id}/attachments")).bearer_auth(&token)
        .send().await.map_err(|_| "读取附件状态失败，请重试")?).await?;
    let items = existing.get("items").and_then(Value::as_array).ok_or("官网附件状态异常")?;
    for item in items {
        let hash = item.get("sha256").and_then(Value::as_str).unwrap_or("");
        if !files.iter().any(|file| file.sha256 == hash) {
            let attachment_id = item.get("id").and_then(Value::as_str).filter(|value| value.len() == 32 && value.chars().all(|character| character.is_ascii_hexdigit())).ok_or("官网附件编号无效")?;
            response_data(client.delete(format!("{API}/{id}/attachments/{attachment_id}")).bearer_auth(&token)
                .send().await.map_err(|_| "同步附件失败，请重试")?).await?;
        }
    }
    let count = files.len();
    for (index, file) in files.into_iter().enumerate() {
        if items.iter().any(|item| item.get("sha256").and_then(Value::as_str) == Some(&file.sha256)) {
            continue;
        }
        progress(&app, &input.request_id, &format!("正在上传附件 {}/{}…", index + 1, count));
        response_data(client.post(format!("{API}/{id}/attachments")).bearer_auth(&token)
            .query(&[("filename", &file.filename)]).header("Content-Type", file.media_type).body(file.bytes)
            .send().await.map_err(|_| "附件上传失败，内容已保留；可再次提交继续上传")?).await?;
    }
    progress(&app, &input.request_id, "正在确认提交…");
    response_data(client.post(format!("{API}/{id}/submit")).bearer_auth(&token)
        .send().await.map_err(|_| "确认提交失败，请重试；相同反馈不会重复入库")?).await?;
    Ok(FeedbackReceipt { id })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn feedback_payload_boundaries() {
        let mut input = FeedbackInput { request_id: "12345678-1234-1234-1234-123456789abc".into(), kind: "bug".into(),
            title: "功能问题".into(), content: "这里是至少十个字的复现步骤".into(), contact: "".into(), app_version: "test".into(), attachments: vec![] };
        assert!(validate_input(&input).is_ok());
        input.content = "   ".into();
        assert!(validate_input(&input).is_err());
        input.content = "描".repeat(10001);
        assert!(validate_input(&input).is_err());
        assert!(result_data(json!({"code": 0, "data": {"id": "receipt"}}), true).is_ok());
        assert!(result_data(json!({"code": 1, "message": "失败"}), true).is_err());
        assert!(result_data(json!({"code": 0}), false).is_err());
    }

    #[test]
    fn files_are_selected_bounded_and_deduplicated() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("截图.png");
        std::fs::write(&path, b"test-image").unwrap();
        let raw = path.to_string_lossy().to_string();
        let files = prepare_files(vec![raw.clone(), raw]).unwrap();
        assert_eq!(files.len(), 1);
        assert_eq!(files[0].filename, "截图.png");
        assert_eq!(files[0].media_type, "image/png");
        assert!(prepare_files(vec!["relative.png".into()]).is_err());
        let empty = directory.path().join("empty.mp4");
        std::fs::write(&empty, b"").unwrap();
        assert!(prepare_files(vec![empty.to_string_lossy().to_string()]).is_err());
        let forbidden = directory.path().join("script.svg");
        std::fs::write(&forbidden, b"<svg/>").unwrap();
        assert!(prepare_files(vec![forbidden.to_string_lossy().to_string()]).is_err());
    }
}
