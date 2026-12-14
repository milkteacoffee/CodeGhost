//! Windows连续听写API，不调用RecognizeWithUIAsync或键盘快捷键。
use super::{session::{Control, CANCEL, RUNNING, STOP}, VoiceEvent};
use std::{sync::{atomic::Ordering, mpsc}, time::{Duration, Instant}};
use windows::{core::{HSTRING, Result as WinResult}, Foundation::{TimeSpan, TypedEventHandler},
    Media::SpeechRecognition::*, Win32::System::WinRT::{RoInitialize, RoUninitialize, RO_INIT_MULTITHREADED}};
const POLL: Duration = Duration::from_millis(25);
const SETUP_LIMIT: Duration = Duration::from_secs(20);
const LISTEN_LIMIT: Duration = Duration::from_secs(60);
const STOP_LIMIT: Duration = Duration::from_secs(5);
#[path = "voice_recognition_local.rs"]
mod local;
use super::session;

pub(super) fn foreground(hwnd: usize) -> bool {
    hwnd != 0 && unsafe { windows_sys::Win32::UI::WindowsAndMessaging::GetForegroundWindow() } as usize == hwnd
}
fn error(error: windows::core::Error) -> String {
    match error.code().0 as u32 {
        0x80070005 => "麦克风未获授权，请在Windows隐私设置中允许桌面应用使用麦克风".into(),
        0x80045509 => "请在Windows设置中开启在线语音识别后重试".into(),
        0x8004503A | 0x800455BC => "当前Windows语音语言不可用，请安装对应的语音语言包".into(),
        code => format!("系统语音暂不可用（{code:08X}），请检查网络、麦克风与语音语言"),
    }
}
struct Apartment;
impl Drop for Apartment { fn drop(&mut self) { unsafe { RoUninitialize(); } } }
struct Engine(SpeechRecognizer);
impl Drop for Engine { fn drop(&mut self) { let _ = self.0.Close(); } }
enum EngineEvent { Text(VoiceEvent), Completed(SpeechRecognitionResultStatus) }

fn wait_ready(mut status: impl FnMut() -> WinResult<bool>, cancel: impl FnOnce(),
    context: (&Control, usize, Duration)) -> Result<(), String> {
    let (control, hwnd, timeout) = context;
    let started = Instant::now();
    loop {
        if control.load(Ordering::SeqCst) != RUNNING || !foreground(hwnd) || started.elapsed() >= timeout {
            cancel(); return Err("语音输入已停止或等待超时".into());
        }
        if status().map_err(error)? { return Ok(()); }
        std::thread::sleep(POLL);
    }
}

fn prepare(engine: &SpeechRecognizer, control: &Control, hwnd: usize) -> Result<(), String> {
    let topic = SpeechRecognitionTopicConstraint::Create(SpeechRecognitionScenario::Dictation, &HSTRING::new()).map_err(error)?;
    engine.Constraints().and_then(|items| items.Append(&topic)).map_err(error)?;
    let compile = engine.CompileConstraintsAsync().map_err(error)?;
    wait_ready(|| Ok(compile.Status()?.0 != 0), || { let _ = compile.Cancel(); }, (control, hwnd, SETUP_LIMIT))?;
    let status = compile.GetResults().and_then(|result| result.Status()).map_err(error)?;
    if status != SpeechRecognitionResultStatus::Success { return Err(format!("语音语言或在线识别未就绪（{}）", status.0)); }
    Ok(())
}

fn callbacks(engine: &SpeechRecognizer, session: &SpeechContinuousRecognitionSession,
    sender: mpsc::SyncSender<EngineEvent>, control: Control) -> Result<(), String> {
    let finals = sender.clone(); let final_control = control.clone();
    session.ResultGenerated(&TypedEventHandler::<SpeechContinuousRecognitionSession, SpeechContinuousRecognitionResultGeneratedEventArgs>::new(move |_, args| {
        if let Some(args) = args.as_ref() {
            let result = args.Result()?;
            if result.Status()? == SpeechRecognitionResultStatus::Success {
                let text = result.Text()?.to_string();
                if !text.trim().is_empty() && finals.try_send(EngineEvent::Text(VoiceEvent::Final { text })).is_err() {
                    final_control.store(CANCEL, Ordering::SeqCst);
                }
            }
        } Ok(())
    })).map_err(error)?;
    let partials = sender.clone();
    engine.HypothesisGenerated(&TypedEventHandler::<SpeechRecognizer, SpeechRecognitionHypothesisGeneratedEventArgs>::new(move |_, args| {
        if let Some(args) = args.as_ref() { let _ = partials.try_send(EngineEvent::Text(VoiceEvent::Partial { text: args.Hypothesis()?.Text()?.to_string() })); }
        Ok(())
    })).map_err(error)?;
    session.Completed(&TypedEventHandler::<SpeechContinuousRecognitionSession, SpeechContinuousRecognitionCompletedEventArgs>::new(move |_, args| {
        if let Some(args) = args.as_ref() {
            if sender.try_send(EngineEvent::Completed(args.Status()?)).is_err() { control.store(CANCEL, Ordering::SeqCst); }
        } Ok(())
    })).map_err(error)?;
    Ok(())
}

fn listen(session: &SpeechContinuousRecognitionSession, receiver: mpsc::Receiver<EngineEvent>,
    context: (&Control, usize, &dyn Fn(VoiceEvent) -> Result<(), String>)) -> Result<(), String> {
    let (control, hwnd, output) = context;
    let began = Instant::now(); let mut stopping = None;
    loop {
        if !foreground(hwnd) || control.load(Ordering::SeqCst) == CANCEL {
            let _ = session.CancelAsync(); return Ok(());
        }
        if stopping.is_none() && (control.load(Ordering::SeqCst) == STOP || began.elapsed() >= LISTEN_LIMIT) {
            session.StopAsync().map_err(error)?; stopping = Some(Instant::now());
        }
        if stopping.is_some_and(|at: Instant| at.elapsed() >= STOP_LIMIT) {
            let _ = session.CancelAsync(); return Err("语音已停止，最后一句未能确认，请重试".into());
        }
        match receiver.recv_timeout(POLL) {
            Ok(EngineEvent::Text(event)) => {
                if control.load(Ordering::SeqCst) == CANCEL || !foreground(hwnd) { return Ok(()); }
                output(event)?;
            }
            Ok(EngineEvent::Completed(status)) => {
                return if status == SpeechRecognitionResultStatus::Success { Ok(()) }
                    else { Err(format!("语音识别已结束（{}），请检查麦克风和网络", status.0)) };
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => return Err("系统语音连接已结束".into()),
        }
    }
}

pub(super) fn recognize(hwnd: usize, control: Control, output: impl Fn(VoiceEvent) -> Result<(), String>) -> Result<(), String> {
    if control.load(Ordering::SeqCst) != RUNNING || !foreground(hwnd) { return Ok(()); }
    unsafe { RoInitialize(RO_INIT_MULTITHREADED) }.map_err(error)?;
    let _apartment = Apartment;
    if let Some(engine) = local::prepare()? { return engine.recognize(hwnd, control, output); }
    let engine = Engine(SpeechRecognizer::new().map_err(error)?);
    prepare(&engine.0, &control, hwnd)?;
    let session = engine.0.ContinuousRecognitionSession().map_err(error)?;
    session.SetAutoStopSilenceTimeout(TimeSpan { Duration: 15 * 10_000_000 }).map_err(error)?;
    let (sender, receiver) = mpsc::sync_channel(32);
    callbacks(&engine.0, &session, sender, control.clone())?;
    let start = session.StartAsync().map_err(error)?;
    wait_ready(|| Ok(start.Status()?.0 != 0), || { let _ = start.Cancel(); }, (&control, hwnd, SETUP_LIMIT))?;
    start.GetResults().map_err(error)?;
    output(VoiceEvent::Listening)?;
    listen(&session, receiver, (&control, hwnd, &output))
}

#[cfg(test)]
mod local_tests {
    use super::*;
    #[test]
    fn local_voice_language_readiness_without_microphone() {
        unsafe { RoInitialize(RO_INIT_MULTITHREADED).unwrap(); }
        let _apartment = Apartment;
        // 无语言包可返回None，不强迫其他开发机安装；本机探针另记录Some证据。
        let engine = local::prepare().expect("只读枚举和本机听写准备失败");
        println!("local dictation prepared={}, microphone=not_started", engine.is_some());
    }
}
