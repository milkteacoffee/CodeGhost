use super::*;
use std::io::Cursor;

#[test]
fn video_metadata_and_bounded_read_edges_are_explicit() {
    let directory = tempfile::tempdir().unwrap();
    let missing = directory.path().join("missing.mp4");
    assert!(read_video(missing.to_string_lossy().into_owned(), false).err().unwrap().contains("无法读取视频"));
    assert!(read_limited(&missing, 2).is_err());
    let path = directory.path().join("exact.bin");
    fs::write(&path, [0, 255]).unwrap();
    assert_eq!(read_limited(&path, 2).unwrap(), [0, 255]);
    assert!(read_limited(&path, 1).is_err());
    for duration in ["0", "-1", "inf", "not-a-number"] {
        let payload = serde_json::to_vec(&serde_json::json!({"format":{"duration":duration},"frames":[{"best_effort_timestamp_time":"0"}]})).unwrap();
        assert!(sample_probe(&payload).unwrap_err().contains("时长无效"));
    }
    for timestamp in ["NaN", "inf", "-1", "not-a-number"] {
        let payload = serde_json::to_vec(&serde_json::json!({"format":{"duration":"1"},"frames":[{"best_effort_timestamp_time":timestamp}]})).unwrap();
        assert!(sample_probe(&payload).unwrap_err().contains("无法定位时刻"));
    }
    let too_many = serde_json::to_vec(&serde_json::json!({"format":{"duration":"1"},"frames":vec![serde_json::json!({"best_effort_timestamp_time":"0"});100_001]})).unwrap();
    assert!(sample_probe(&too_many).unwrap_err().contains("10万帧"));
    let error = read_video(missing.to_string_lossy().into_owned(), false).err().unwrap();
    assert!(error.contains("无法读取视频"));
}

fn probe(times: &[f64]) -> Vec<u8> {
    serde_json::to_vec(&serde_json::json!({ "format": { "duration": "12" }, "frames": times.iter()
        .map(|value| serde_json::json!({ "best_effort_timestamp_time": value.to_string() })).collect::<Vec<_>>() })).unwrap()
}

#[test]
fn sample_preserves_first_last_and_uniform_times() {
    let (_, times, selected) = sample_probe(&probe(&(0..15).map(|index| index as f64 / 2.0).collect::<Vec<_>>())).unwrap();
    assert_eq!(selected, vec![0, 2, 4, 6, 8, 10, 12, 14]);
    assert_eq!(times.len() - selected.len(), 7);
    assert_eq!(sample_probe(&probe(&[0.0])).unwrap().2, vec![0]);
    assert_eq!(sample_probe(&probe(&[0.0, 1.0, 2.0])).unwrap().2, vec![0, 1, 2]);
}

#[test]
fn variable_frame_rates_and_duplicate_times_remain_unique() {
    let (_, _, selected) = sample_probe(&probe(&[0.0, 0.01, 0.02, 0.03, 0.04, 0.05, 1.0, 2.0, 9.0, 10.0])).unwrap();
    assert_eq!(selected.len(), 8);
    assert_eq!(selected[0], 0);
    assert_eq!(selected[7], 9);
    assert!(selected.windows(2).all(|pair| pair[0] < pair[1]));
    assert_eq!(sample_probe(&probe(&[0.0; 10])).unwrap().2.len(), 8);
}

#[test]
fn invalid_probe_does_not_drop_frames_silently() {
    for bytes in [b"invalid".to_vec(), probe(&[]), probe(&[2.0, 1.0]), probe(&[-1.0]),
        br#"{"format":{"duration":"NaN"},"frames":[{}]}"#.to_vec(),
        br#"{"format":{"duration":"1"},"frames":[{}]}"#.to_vec()] {
        assert!(sample_probe(&bytes).is_err());
    }
}

#[test]
fn bounded_video_reads_reject_large_nonfiles_and_unsupported_formats() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("large.mp4");
    File::create(&path).unwrap().set_len(MAX_VIDEO_BYTES + 1).unwrap();
    assert!(read_video(path.to_string_lossy().to_string(), false).unwrap_err().contains("100 MiB"));
    assert!(read_limited(directory.path(), 100).is_err());
    let unsupported = directory.path().join("clip.m3u8");
    fs::write(&unsupported, b"not video").unwrap();
    assert!(read_video(unsupported.to_string_lossy().to_string(), false).is_err());
    fs::write(&path, b"").unwrap();
    assert!(read_video(path.to_string_lossy().to_string(), true).unwrap_err().contains("为空"));
}

#[test]
fn decoder_lookup_only_uses_explicit_absolute_path_entries() {
    let directory = tempfile::tempdir().unwrap();
    assert!(executable_on_path("ffmpeg", std::ffi::OsStr::new(".")).is_none());
    let filename = if cfg!(windows) { "ffmpeg.exe" } else { "ffmpeg" };
    fs::write(directory.path().join(filename), b"fixture only; never executed").unwrap();
    assert!(executable_on_path("ffmpeg", directory.path().as_os_str()).unwrap().is_absolute());
    assert!(executable_on_path("ffprobe", directory.path().as_os_str()).is_none());
}

#[test]
fn video_input_cannot_enable_network_or_external_tracks() {
    for format in ["mov", "matroska"] {
        let mut command = Command::new("not-executed");
        configure_input(&mut command, format, Path::new("input.mp4"));
        let args = command.get_args().map(|value| value.to_string_lossy().to_string()).collect::<Vec<_>>();
        assert!(args.windows(2).any(|pair| pair == ["-protocol_whitelist", "file"]));
        assert!(args.windows(2).any(|pair| pair == ["-f", format]));
        assert_eq!(args.iter().any(|item| item == "-enable_drefs"), format == "mov");
        if format == "mov" { assert!(args.windows(2).any(|pair| pair == ["-enable_drefs", "0"])); }
    }
}

#[test]
fn video_cli_is_read_only_bounded_and_workspace_confined() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    let args = vec!["--workspace".into(), root.to_string_lossy().into_owned()];
    for invalid in [vec![], vec!["--workspace".into(), ".".into()], vec!["--unknown".into(), args[1].clone()],
        vec!["--workspace".into(), args[1].clone(), "--allow-write".into()]] {
        assert!(cli_request(&invalid, Cursor::new(b"{}")).is_err());
    }
    for invalid in ["{}", "invalid", r#"{"path":"clip.mp4","extra":true}"#,
        r#"{"path":"../outside.mp4"}"#, r#"{"path":"absent.mp4"}"#] {
        assert!(cli_request(&args, Cursor::new(invalid)).is_err());
    }
    assert!(cli_request(&args, Cursor::new(vec![b'x'; 4097])).unwrap_err().contains("4096"));
    let file = root.join("file.mp4");
    fs::write(&file, b"").unwrap();
    assert!(cli_request(&["--workspace".into(), file.to_string_lossy().into_owned()], Cursor::new(b"{}"))
        .unwrap_err().contains("目录"));
    assert!(cli_request(&["--workspace".into(), root.join("absent").to_string_lossy().into_owned()], Cursor::new(b"{}"))
        .unwrap_err().contains("工作区不可用"));
    assert!(cli_request(&args, Cursor::new(br#"{"path":"file.mp4"}"#)).unwrap_err().contains("视频为空"));
    assert_eq!(fs::read(&file).unwrap(), b"");
}

#[test]
fn decoder_process_success_failure_deadline_and_spawn_are_bounded() {
    let directory = tempfile::tempdir().unwrap();
    let executable = std::env::current_exe().unwrap();
    let deadline = Instant::now() + Duration::from_secs(10);
    let mut listing = crate::process_command::background_command(&executable);
    listing.arg("--list");
    let output = run_bounded(&mut listing, directory.path(), deadline).unwrap();
    assert!(String::from_utf8(output).unwrap().contains("video_attachments"));
    let mut invalid = crate::process_command::background_command(&executable);
    invalid.arg("--unsupported-video-decoder-test-option");
    assert!(run_bounded(&mut invalid, directory.path(), deadline).unwrap_err().contains("解码失败"));
    let mut expired = crate::process_command::background_command(&executable);
    expired.arg("--list");
    assert!(run_bounded(&mut expired, directory.path(), Instant::now()).unwrap_err().contains("60秒"));
    let mut absent = crate::process_command::background_command(directory.path().join("missing.exe"));
    assert!(run_bounded(&mut absent, directory.path(), deadline).unwrap_err().contains("无法启动"));
    let mut missing_directory = crate::process_command::background_command(&executable);
    assert!(run_bounded(&mut missing_directory, &directory.path().join("missing"), deadline).is_err());
}

#[test]
fn video_parallel_reader_and_input_io_failures_are_explicit() {
    struct FailedInput;
    impl std::io::Read for FailedInput {
        fn read(&mut self, _buffer: &mut [u8]) -> std::io::Result<usize> { Err(std::io::Error::other("测试读取失败")) }
    }
    impl std::io::BufRead for FailedInput {
        fn fill_buf(&mut self) -> std::io::Result<&[u8]> { Err(std::io::Error::other("测试读取失败")) }
        fn consume(&mut self, _amount: usize) {}
    }
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    let args = vec!["--workspace".into(), root.to_string_lossy().into_owned()];
    assert!(cli_request(&args, FailedInput).unwrap_err().contains("测试读取失败"));
    let path = root.join("clip.mp4");
    fs::write(&path, b"not decoded while locked").unwrap();
    let lock = VIDEO_READER.lock().unwrap();
    let error = read_video(path.to_string_lossy().into_owned(), true).unwrap_err();
    drop(lock);
    assert!(error.contains("另一个视频正在抽帧"));
    assert_eq!(fs::read(path).unwrap(), b"not decoded while locked");
}

#[test]
fn decoder_stdout_and_stderr_are_bounded_before_process_exit() {
    if let Ok(stream) = std::env::var("CODEGHOST_TEST_DECODER_OVERFLOW") {
        if stream == "stdout" { std::io::stdout().write_all(&vec![b'x'; MAX_PROBE_BYTES as usize + 1]).unwrap(); }
        else { std::io::stderr().write_all(&vec![b'x'; 128 * 1024 + 1]).unwrap(); }
        std::thread::sleep(Duration::from_secs(2));
        return;
    }
    let directory = tempfile::tempdir().unwrap();
    for stream in ["stdout", "stderr"] {
        let mut command = crate::process_command::background_command(std::env::current_exe().unwrap());
        command.args(["--exact", "video_attachments::tests::decoder_stdout_and_stderr_are_bounded_before_process_exit",
            "--nocapture", "--test-threads=1"]).env("CODEGHOST_TEST_DECODER_OVERFLOW", stream);
        let error = run_bounded(&mut command, directory.path(), Instant::now() + Duration::from_secs(10)).unwrap_err();
        assert!(error.contains("输出超过安全上限"), "{stream}: {error}");
    }
}

#[test]
fn video_audio_is_opt_in_and_extraction_errors_are_explicit() {
    let request: VideoReadRequest = serde_json::from_str(r#"{"path":"video.mp4"}"#).unwrap();
    assert!(!request.include_audio);
    let request: VideoReadRequest = serde_json::from_str(r#"{"path":"video.mp4","includeAudio":true}"#).unwrap();
    assert!(request.include_audio);
    for invalid in [r#"{"path":"v.mp4","includeAudio":"true"}"#, r#"{"path":"v.mp4","include_audio":true}"#] {
        assert!(serde_json::from_str::<VideoReadRequest>(invalid).is_err());
    }
    let directory = tempfile::tempdir().unwrap();
    let input = directory.path().join("input.mp4");
    fs::write(&input, b"video fixture").unwrap();
    let deadline = Instant::now() + Duration::from_secs(1);
    let error = extract_audio(&directory.path().join("missing-ffmpeg"), &input, "mov", deadline).unwrap_err();
    assert!(error.contains("音轨提取失败") && error.contains("未外发"));
    assert_eq!(fs::read(input).unwrap(), b"video fixture");
    assert!(extract_audio(Path::new("unused"), Path::new(""), "mov", deadline).unwrap_err().contains("临时目录"));
}

#[test]
fn video_ipc_optional_audio_and_invalid_arguments_fail_without_side_effects() {
    use tauri::{test::{get_ipc_response, mock_builder, mock_context, noop_assets, INVOKE_KEY}, WebviewWindowBuilder};
    let directory = tempfile::tempdir().unwrap();
    let missing = directory.path().join("missing.mp4");
    let app = mock_builder().invoke_handler(tauri::generate_handler![read_video_attachment])
        .build(mock_context(noop_assets())).unwrap();
    let window = WebviewWindowBuilder::new(&app, "video", Default::default()).build().unwrap();
    for (body, expected) in [
        (serde_json::json!({"path":missing}), "无法读取视频"),
        (serde_json::json!({"path":missing,"includeAudio":true}), "无法读取视频"),
        (serde_json::json!({"path":missing,"includeAudio":"true"}), "invalid"),
        (serde_json::json!({"includeAudio":false}), "invalid"),
    ] {
        let window = window.clone();
        let (sender, receiver) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let result = get_ipc_response(&window, tauri::webview::InvokeRequest {
                cmd: "read_video_attachment".into(), callback: tauri::ipc::CallbackFn(0), error: tauri::ipc::CallbackFn(1),
                url: "http://tauri.localhost".parse().unwrap(), body: tauri::ipc::InvokeBody::Json(body),
                headers: Default::default(), invoke_key: INVOKE_KEY.into(),
            });
            let _ = sender.send(result.err().unwrap());
        });
        let error = receiver.recv_timeout(Duration::from_secs(10)).unwrap();
        assert!(error.as_str().unwrap().contains(expected), "{error}");
        assert!(fs::read_dir(directory.path()).unwrap().next().is_none());
    }
}
