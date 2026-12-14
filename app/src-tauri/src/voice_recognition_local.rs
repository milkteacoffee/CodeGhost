//! 已安装中文SAPI听写优先在本机执行，不启用在线语音、下载模型或保存录音。
use super::{foreground, VoiceEvent};
use super::session::{Control, CANCEL, RUNNING, STOP};
use std::{sync::atomic::Ordering, time::{Duration, Instant}};
use windows::{core::{w, Interface, IUnknown, PCWSTR, PWSTR}, Win32::{
    Media::Speech::*, System::Com::{CoCreateInstance, CoTaskMemFree, CLSCTX_INPROC_SERVER},
}};

const POLL: Duration = Duration::from_millis(25);
const LISTEN_LIMIT: Duration = Duration::from_secs(60);
const STOP_LIMIT: Duration = Duration::from_secs(5);
const EVENT_FLAG_CHECK: u64 = (1 << 30) | (1 << 33);

pub(super) struct LocalEngine { recognizer: ISpRecognizer, context: ISpRecoContext, grammar: ISpRecoGrammar }
impl Drop for LocalEngine {
    fn drop(&mut self) { unsafe {
        let _ = self.grammar.SetDictationState(SPRS_INACTIVE);
        let _ = self.recognizer.SetRecoState(SPRST_INACTIVE_WITH_PURGE);
    } }
}

fn error(cause: windows::core::Error) -> String {
    if cause.code().0 as u32 == 0x80070005 { "麦克风未获授权，请检查系统权限".into() }
    else { format!("本机语音识别暂不可用（{:08X}）", cause.code().0 as u32) }
}

/// 只读枚举中文语言；没有中文离线引擎才返回None，准备阶段不接入麦克风。
pub(super) fn prepare() -> Result<Option<LocalEngine>, String> {
    unsafe {
        let category: ISpObjectTokenCategory = CoCreateInstance(&SpObjectTokenCategory, None, CLSCTX_INPROC_SERVER).map_err(error)?;
        category.SetId(SPCAT_RECOGNIZERS, false).map_err(error)?;
        let tokens = category.EnumTokens(w!("Language=804"), PCWSTR::null()).map_err(error)?;
        let mut token = None;
        tokens.Next(1, &mut token, None).map_err(error)?;
        let Some(token) = token else { return Ok(None); };
        let recognizer: ISpRecognizer = CoCreateInstance(&SpInprocRecognizer, None, CLSCTX_INPROC_SERVER).map_err(error)?;
        recognizer.SetRecognizer(&token).map_err(error)?;
        let context = recognizer.CreateRecoContext().map_err(error)?;
        let interest = EVENT_FLAG_CHECK | (1 << SPEI_RECOGNITION.0) | (1 << SPEI_END_SR_STREAM.0);
        context.SetInterest(interest, interest).map_err(error)?;
        let grammar = context.CreateGrammar(1).map_err(error)?;
        grammar.LoadDictation(PCWSTR::null(), SPLO_STATIC).map_err(error)?;
        Ok(Some(LocalEngine { recognizer, context, grammar }))
    }
}

/// 事件持有的COM引用只释放一次；文字内存即使转换失败也必须释放。
fn recognized_text(event: &SPEVENT) -> Result<Option<String>, String> {
    let kind = event._bitfield & 0xffff;
    let payload = (event._bitfield >> 16) & 0xffff;
    if event.lParam.0 == 0 { return Ok(None); }
    unsafe {
        if payload == SPET_LPARAM_IS_OBJECT.0 || payload == SPET_LPARAM_IS_TOKEN.0 {
            let object = IUnknown::from_raw(event.lParam.0 as *mut _);
            if kind != SPEI_RECOGNITION.0 { return Ok(None); }
            let result: ISpRecoResult = object.cast().map_err(error)?;
            let mut text = PWSTR::null();
            result.GetText(0, u32::MAX, true, &mut text, None).map_err(error)?;
            let value = text.to_string().map_err(|_| "语音识别文字无效".to_string());
            CoTaskMemFree(Some(text.0.cast()));
            return value.map(Some);
        }
        if payload == SPET_LPARAM_IS_POINTER.0 || payload == SPET_LPARAM_IS_STRING.0 {
            CoTaskMemFree(Some(event.lParam.0 as *const _));
        }
        Ok(None)
    }
}

impl LocalEngine {
    /// 仅在前台授权会话接入默认麦克风；取消／失焦立即停止，结束最多等待五秒。
    pub(super) fn recognize(self, hwnd: usize, control: Control,
        output: impl Fn(VoiceEvent) -> Result<(), String>) -> Result<(), String> {
        if control.load(Ordering::SeqCst) != RUNNING || !foreground(hwnd) { return Ok(()); }
        unsafe { self.recognizer.SetInput(None::<&IUnknown>, true).map_err(error)?; }
        self.listen(hwnd, control, output)
    }

    fn listen(self, hwnd: usize, control: Control,
        output: impl Fn(VoiceEvent) -> Result<(), String>) -> Result<(), String> {
        if control.load(Ordering::SeqCst) != RUNNING || !foreground(hwnd) { return Ok(()); }
        unsafe {
            self.grammar.SetDictationState(SPRS_ACTIVE).map_err(error)?;
            self.recognizer.SetRecoState(SPRST_ACTIVE_ALWAYS).map_err(error)?;
        }
        output(VoiceEvent::Listening)?;
        let started = Instant::now(); let mut stopping = None;
        loop {
            if !foreground(hwnd) || control.load(Ordering::SeqCst) == CANCEL { return Ok(()); }
            if stopping.is_none() && (control.load(Ordering::SeqCst) == STOP || started.elapsed() >= LISTEN_LIMIT) {
                unsafe { self.recognizer.SetRecoState(SPRST_INACTIVE).map_err(error)?; }
                stopping = Some(Instant::now());
            }
            let mut event = SPEVENT::default(); let mut fetched = 0;
            unsafe { self.context.GetEvents(1, &mut event, &mut fetched).map_err(error)?; }
            if fetched != 0 {
                let text = recognized_text(&event)?;
                if let Some(text) = text.filter(|text| !text.trim().is_empty()) {
                    if foreground(hwnd) && control.load(Ordering::SeqCst) != CANCEL { output(VoiceEvent::Final { text })?; }
                }
                if event._bitfield & 0xffff == SPEI_END_SR_STREAM.0 { return Ok(()); }
            }
            if stopping.is_some_and(|at: Instant| at.elapsed() >= STOP_LIMIT) {
                return Err("语音已停止，最后一句未能确认，请重试".into());
            }
            std::thread::sleep(POLL);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn empty_events_and_system_errors_preserve_actionable_failures() {
        assert_eq!(recognized_text(&SPEVENT::default()).unwrap(), None);
        let denied = windows::core::Error::from_hresult(windows::core::HRESULT(0x80070005u32 as i32));
        assert!(error(denied).contains("权限"));
        let unknown = windows::core::Error::from_hresult(windows::core::HRESULT(0x80004005u32 as i32));
        assert!(error(unknown).contains("80004005"));
    }
}
