use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs::{self, File};
use std::io::{BufRead, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};

const MAX_VIDEO_BYTES: u64 = 100 * 1024 * 1024;
const MAX_AUDIO_BYTES: u64 = 25 * 1024 * 1024;
const MAX_FRAME_BYTES: u64 = 2 * 1024 * 1024;
const MAX_FRAMES: usize = 8;
const MAX_PROBE_BYTES: u64 = 16 * 1024 * 1024;
const MAX_VIDEO_REQUEST_BYTES: u64 = 4096;
static VIDEO_READER: Mutex<()> = Mutex::new(());

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoFrame {
    content: String,
    mime: &'static str,
    size: u64,
    timestamp_ms: f64,
    frame_index: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoAttachment {
    name: String,
    path: String,
    kind: &'static str,
    mime: &'static str,
    size: u64,
    content: &'static str,
    frames: Vec<VideoFrame>,
    duration_ms: f64,
    total_frames: usize,
    notice: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    audio: Option<VideoAudioAttachment>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoAudioAttachment {
    name: String,
    path: String,
    kind: &'static str,
    mime: &'static str,
    size: u64,
    content: String,
    transcription_only: bool,
    notice: &'static str,
}

fn executable_on_path(name: &str, path: &std::ffi::OsStr) -> Option<PathBuf> {
    let filename = if cfg!(windows) { format!("{name}.exe") } else { name.to_string() };
    std::env::split_paths(path).filter(|directory| directory.is_absolute()).find_map(|directory| {
        let candidate = directory.join(&filename);
        candidate.is_file().then(|| fs::canonicalize(candidate).ok()).flatten()
    })
}

fn read_limited(path: &Path, maximum: u64) -> Result<Vec<u8>, String> {
    let file = File::open(path).map_err(|error| format!("无法读取视频文件：{error}"))?;
    if !file.metadata().is_ok_and(|metadata| metadata.is_file() && metadata.len() <= maximum) {
        return Err(format!("视频处理文件不是普通文件或超过 {} MiB 上限", maximum / 1024 / 1024));
    }
    let mut bytes = Vec::new();
    file.take(maximum + 1).read_to_end(&mut bytes).map_err(|error| format!("视频读取失败：{error}"))?;
    if bytes.len() as u64 > maximum { return Err("视频读取过程中超过大小上限".to_string()); }
    Ok(bytes)
}

fn run_bounded(command: &mut Command, directory: &Path, deadline: Instant) -> Result<Vec<u8>, String> {
    let output = tempfile::NamedTempFile::new_in(directory).map_err(|error| error.to_string())?;
    let errors = tempfile::NamedTempFile::new_in(directory).map_err(|error| error.to_string())?;
    command.current_dir(directory).stdin(Stdio::null())
        .stdout(output.reopen().map_err(|error| error.to_string())?)
        .stderr(errors.reopen().map_err(|error| error.to_string())?);
    let mut child = command.spawn().map_err(|error| format!("无法启动视频解码器：{error}；请安装 ffmpeg 与 ffprobe"))?;
    let result = loop {
        if Instant::now() >= deadline {
            break Err("无法解析该视频：本机抽帧超过60秒安全时限，请提供关键帧截图".to_string());
        }
        if output.as_file().metadata().map(|item| item.len()).unwrap_or(u64::MAX) > MAX_PROBE_BYTES
            || errors.as_file().metadata().map(|item| item.len()).unwrap_or(u64::MAX) > 128 * 1024 {
            break Err("视频解码输出超过安全上限，未返回不完整帧".to_string());
        }
        match child.try_wait() {
            Ok(Some(status)) if status.success() => break Ok(()),
            Ok(Some(_)) => break Err("无法解析该视频：ffmpeg/ffprobe 解码失败，请提供关键帧截图".to_string()),
            Ok(None) => std::thread::sleep(Duration::from_millis(20)),
            Err(error) => break Err(format!("无法等待视频解码器：{error}")),
        }
    };
    if result.is_err() { let _ = child.kill(); let _ = child.wait(); }
    result?;
    read_limited(output.path(), MAX_PROBE_BYTES)
}

fn sample_probe(bytes: &[u8]) -> Result<(f64, Vec<f64>, Vec<usize>), String> {
    let value: Value = serde_json::from_slice(bytes).map_err(|_| "视频帧信息不是有效JSON".to_string())?;
    let duration = value["format"]["duration"].as_str().and_then(|value| value.parse::<f64>().ok())
        .filter(|value| value.is_finite() && *value > 0.0).ok_or("视频时长无效，无法保证首尾采样")?;
    let frames = value["frames"].as_array().filter(|frames| !frames.is_empty() && frames.len() <= 100_000)
        .ok_or("视频帧信息为空或超过10万帧安全上限")?;
    let timestamps: Vec<f64> = frames.iter().map(|frame| frame["best_effort_timestamp_time"].as_str()
        .and_then(|value| value.parse::<f64>().ok()).filter(|value| value.is_finite() && *value >= 0.0)
        .ok_or_else(|| "视频含无法定位时刻的帧，不能静默丢弃".to_string())).collect::<Result<_, _>>()?;
    if timestamps.windows(2).any(|pair| pair[1] < pair[0]) { return Err("视频时间戳倒退，无法均匀采样".to_string()); }
    let count = timestamps.len().min(MAX_FRAMES);
    let mut selected = vec![0];
    if count > 1 {
        for position in 1..count - 1 {
            let target = timestamps[0] + (timestamps[timestamps.len() - 1] - timestamps[0]) * position as f64 / (count - 1) as f64;
            let start = selected[selected.len() - 1] + 1;
            let end = timestamps.len() - (count - position);
            let nearest = (start..=end).min_by(|left, right| (timestamps[*left] - target).abs().total_cmp(&(timestamps[*right] - target).abs())).unwrap_or(start);
            selected.push(nearest);
        }
        selected.push(timestamps.len() - 1);
    }
    Ok((duration, timestamps, selected))
}

fn configure_input(command: &mut Command, format: &str, input: &Path) {
    command.args(["-v", "error", "-max_alloc", "67108864", "-protocol_whitelist", "file", "-threads", "1", "-f", format]);
    if format == "mov" { command.args(["-enable_drefs", "0", "-use_absolute_path", "0"]); }
    command.arg("-i").arg(input);
}

fn extract_audio(ffmpeg: &Path, input: &Path, format: &str, deadline: Instant) -> Result<Vec<u8>, String> {
    let output = input.with_file_name("audio.wav");
    let directory = input.parent().ok_or("视频音轨缺少临时目录")?;
    let mut decoder = crate::process_command::background_command(ffmpeg);
    decoder.args(["-nostdin"]);
    configure_input(&mut decoder, format, input);
    decoder.args(["-map", "0:a:0", "-vn", "-sn", "-dn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le",
        "-threads", "1", "-f", "wav", "-fs"]).arg((MAX_AUDIO_BYTES + 1).to_string()).arg(&output);
    run_bounded(&mut decoder, directory, deadline)
        .map_err(|error| format!("音轨提取失败；视频可能没有音轨。未返回部分附件、未外发：{error}"))?;
    let bytes = read_limited(&output, MAX_AUDIO_BYTES)?;
    if bytes.len() < 44 || !bytes.starts_with(b"RIFF") || &bytes[8..12] != b"WAVE" {
        return Err("音轨不是有效WAV，未返回部分附件、未外发".into());
    }
    Ok(bytes)
}

fn read_video(path: String, include_audio: bool) -> Result<VideoAttachment, String> {
    let canonical = fs::canonicalize(&path).map_err(|error| format!("无法读取视频：{error}"))?;
    let extension = canonical.extension().and_then(|value| value.to_str()).unwrap_or("").to_ascii_lowercase();
    let (format, mime) = match extension.as_str() {
        "mp4" => ("mov", "video/mp4"), "mov" => ("mov", "video/quicktime"), "webm" => ("matroska", "video/webm"),
        _ => return Err("视频附件只支持 MP4、MOV、WebM".to_string()),
    };
    let _permit = VIDEO_READER.try_lock().map_err(|_| "另一个视频正在抽帧，请等处理结束后重试".to_string())?;
    let bytes = read_limited(&canonical, MAX_VIDEO_BYTES)?;
    if bytes.is_empty() { return Err("视频为空，无法抽取关键帧".to_string()); }
    let search_path = std::env::var_os("PATH").unwrap_or_default();
    let ffmpeg = executable_on_path("ffmpeg", &search_path).ok_or("无法解析该视频，请安装 ffmpeg 与 ffprobe 并加入 PATH，或提供关键帧截图")?;
    let ffprobe = executable_on_path("ffprobe", &search_path).ok_or("无法解析该视频，请安装 ffmpeg 与 ffprobe 并加入 PATH，或提供关键帧截图")?;
    let directory = tempfile::Builder::new().prefix("codeghost-video-").tempdir().map_err(|error| error.to_string())?;
    let input = directory.path().join(format!("input.{extension}"));
    let size = bytes.len() as u64;
    fs::write(&input, bytes).map_err(|error| format!("无法准备本机视频抽帧：{error}"))?;
    let deadline = Instant::now() + Duration::from_secs(60);
    let mut probe = crate::process_command::background_command(ffprobe);
    configure_input(&mut probe, format, &input);
    probe.args(["-select_streams", "v:0", "-show_entries", "frame=best_effort_timestamp_time:format=duration", "-of", "json"]);
    let (duration, timestamps, selected) = sample_probe(&run_bounded(&mut probe, directory.path(), deadline)?)?;
    let selection = selected.iter().map(|index| format!("eq(n\\,{index})")).collect::<Vec<_>>().join("+");
    let mut decoder = crate::process_command::background_command(&ffmpeg);
    decoder.args(["-nostdin", "-filter_threads", "1"]);
    configure_input(&mut decoder, format, &input);
    decoder.args(["-map", "0:v:0", "-an", "-sn", "-dn", "-vf"])
        .arg(format!("select={selection},scale=1024:1024:force_original_aspect_ratio=decrease"))
        .args(["-fps_mode", "passthrough", "-frames:v"]).arg(selected.len().to_string())
        .args(["-threads", "1", "-q:v", "4"]).arg(directory.path().join("frame-%02d.jpg"));
    run_bounded(&mut decoder, directory.path(), deadline)?;
    let mut frames = Vec::new();
    for (position, index) in selected.iter().enumerate() {
        let bytes = read_limited(&directory.path().join(format!("frame-{:02}.jpg", position + 1)), MAX_FRAME_BYTES)?;
        if !bytes.starts_with(&[255, 216]) || !bytes.ends_with(&[255, 217]) { return Err("视频抽帧返回无效图片，未返回部分帧".to_string()); }
        frames.push(VideoFrame { content: STANDARD.encode(&bytes), mime: "image/jpeg", size: bytes.len() as u64, timestamp_ms: timestamps[*index] * 1000.0, frame_index: *index });
    }
    let audio = if include_audio {
        let bytes = extract_audio(&ffmpeg, &input, format, deadline)?;
        Some(VideoAudioAttachment {
            name: format!("{}.audio.wav", canonical.file_name().unwrap_or_default().to_string_lossy()),
            path: format!("{}#audio:0", canonical.to_string_lossy()), kind: "audio", mime: "audio/wav",
            size: bytes.len() as u64, content: STANDARD.encode(bytes), transcription_only: true,
            notice: "第一条音轨仅在本机提取为16kHz单声道WAV；发送任务前须逐次批准独立ASR费用与外发，未批准不会上传。",
        })
    } else { None };
    let audio_notice = if audio.is_some() { "第一条音轨已在本机提取，待逐次批准ASR转写；其余音轨未处理，不代表音色、音乐或环境声理解。" }
        else { "音轨未转写、未发送。" };
    let notice = format!("这是从 {duration:.3} 秒视频均匀抽取的 {} 帧（原视频 {} 帧，省略 {} 帧，含首尾；选取最接近均匀时刻的独立帧）。帧间发生的变化不可见；图片缩放至最长边1024像素；{audio_notice}", frames.len(), timestamps.len(), timestamps.len() - frames.len());
    Ok(VideoAttachment { name: canonical.file_name().unwrap_or_default().to_string_lossy().to_string(), path: canonical.to_string_lossy().to_string(),
        kind: "video", mime, size, content: "", duration_ms: duration * 1000.0, total_frames: timestamps.len(), frames, notice, audio })
}

#[tauri::command]
pub async fn read_video_attachment<R: tauri::Runtime>(app: tauri::AppHandle<R>, path: String, include_audio: Option<bool>) -> Result<VideoAttachment, String> {
    crate::attachment_consent::confirm(&app, &path)?;
    tauri::async_runtime::spawn_blocking(move || read_video(path, include_audio.unwrap_or(false))).await
        .map_err(|error| format!("视频处理线程失败：{error}"))?
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct VideoReadRequest {
    path: String,
    #[serde(default)]
    include_audio: bool,
}

fn cli_request(args: &[String], reader: impl BufRead) -> Result<VideoAttachment, String> {
    if args.len() != 2 || args[0] != "--workspace" {
        return Err("视频读取必须明确指定 --workspace <绝对目录>，此入口只读".into());
    }
    let root = Path::new(&args[1]);
    if !root.is_absolute() { return Err("视频读取需要绝对工作区目录".into()); }
    let root = root.canonicalize().map_err(|error| format!("工作区不可用：{error}"))?;
    if !root.is_dir() { return Err("工作区必须是目录".into()); }
    let mut input = Vec::new();
    reader.take(MAX_VIDEO_REQUEST_BYTES + 1).read_until(b'\n', &mut input).map_err(|error| error.to_string())?;
    if input.len() as u64 > MAX_VIDEO_REQUEST_BYTES { return Err("视频读取请求超过4096字节".into()); }
    let request: VideoReadRequest = serde_json::from_slice(&input).map_err(|_| "视频读取请求无效")?;
    let workspace = crate::workspace::WorkspaceState::new(root);
    let path = workspace.resolve_existing_for(None, &request.path)?;
    read_video(path.to_string_lossy().into_owned(), request.include_audio)
}

pub fn run_cli(args: &[String]) -> i32 {
    crate::cli::attach_parent_console();
    let (code, response) = match cli_request(args, std::io::stdin().lock()) {
        Ok(attachment) => (0, serde_json::json!({"success":true,"data":attachment})),
        Err(error) => (2, serde_json::json!({"success":false,"error":error})),
    };
    if writeln!(std::io::stdout().lock(), "{response}").is_err() { return 2; }
    code
}

#[cfg(test)]
#[path = "video_attachments_tests.rs"]
mod tests;
