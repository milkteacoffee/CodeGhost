use super::{Direction, VisualRequest, VisualResult};
use crate::embedded_browser::{BrowserPhase, IPC_TIMEOUT_SECONDS};
use crate::embedded_browser_events::text;
use crate::embedded_browser_native::{layout_visible, BrowserSession, SESSION};
use base64::{engine::general_purpose::STANDARD, Engine};
use std::{
    sync::{mpsc, Mutex},
    time::{Duration, Instant},
};
use webview2_com::{
    CapturePreviewCompletedHandler, ExecuteScriptCompletedHandler,
    Microsoft::Web::WebView2::Win32::*,
};
use windows::{
    core::HSTRING,
    Win32::System::Com::{
        IStream, StructuredStorage::CreateStreamOnHGlobal, STATFLAG_NONAME, STREAM_SEEK_SET,
    },
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    GetAncestor, IsIconic, IsWindowVisible, GA_ROOT,
};

const MAX_BYTES: u64 = 8 * 1024 * 1024;
const CHANGED: &str = "当前网页已切换、隐藏或尚未就绪，请重新查看";
const FAILED: &str = "无法截取当前网页，请稍后重试";
const TIMEOUT: &str = "读取网页超时，请稍后重试";
static IN_PROGRESS: Mutex<()> = Mutex::new(());

#[derive(Clone, PartialEq)]
struct Page {
    owner: String,
    url: String,
    generation: u64,
    navigation_id: u64,
    width: u32,
    height: u32,
}

fn check_size(width: u32, height: u32) -> Result<(), String> {
    if !(80..=4096).contains(&width)
        || !(60..=4096).contains(&height)
        || width * height > 8 * 1024 * 1024
    {
        return Err("网页区域尺寸超出限制，请调整窗口大小".into());
    }
    Ok(())
}

impl Page {
    fn current(session: &BrowserSession) -> Result<Self, String> {
        let snapshot = &session.snapshot;
        if !layout_visible(session) {
            return Err("请先显示内置网页".into());
        }
        if !matches!(
            snapshot.phase,
            BrowserPhase::Interactive | BrowserPhase::Ready
        ) || session.navigation_id == 0
        {
            return Err("请等待网页加载完成后重试".into());
        }
        let bounds = session.bounds.as_ref().ok_or(CHANGED)?;
        let (width, height) = (bounds.width as u32, bounds.height as u32);
        check_size(width, height)?;
        Ok(Self {
            owner: snapshot.owner.clone(),
            url: snapshot.url.clone(),
            generation: session.generation,
            navigation_id: session.navigation_id,
            width,
            height,
        })
    }

    fn verify(&self, deadline: Instant) -> Result<(ICoreWebView2, String), String> {
        if Instant::now() >= deadline {
            return Err(TIMEOUT.into());
        }
        // Release the session borrow before invoking COM, which may dispatch events.
        let (core, controller, host, title) = SESSION.with_borrow(|slot| {
            let session = slot.as_ref().ok_or(CHANGED)?;
            if Self::current(session)? != *self {
                return Err(CHANGED.to_string());
            }
            Ok((
                session.core.clone().ok_or(CHANGED)?,
                session.controller.clone().ok_or(CHANGED)?,
                session.host.clone().ok_or(CHANGED)?,
                session.snapshot.title.clone(),
            ))
        })?;
        unsafe {
            let mut visible = Default::default();
            controller.IsVisible(&mut visible).map_err(|_| CHANGED)?;
            let root = GetAncestor(host.window.0, GA_ROOT);
            if !visible.as_bool()
                || root.is_null()
                || IsIconic(root) != 0
                || IsWindowVisible(host.window.0) == 0
            {
                return Err("请先恢复主窗口并显示内置网页".into());
            }
            if text(|value| core.Source(value)).map_err(|_| CHANGED)? != self.url {
                return Err(CHANGED.into());
            }
        }
        Ok((core, title))
    }
}

fn read_png(stream: &IStream) -> Result<Vec<u8>, String> {
    unsafe {
        let mut metadata = Default::default();
        stream
            .Stat(&mut metadata, STATFLAG_NONAME)
            .map_err(|_| FAILED)?;
        if !(1..=MAX_BYTES).contains(&metadata.cbSize) {
            return Err("网页截图为空或过大，请缩小窗口后重试".into());
        }
        let mut bytes = vec![0u8; metadata.cbSize as usize];
        let mut read = 0;
        stream.Seek(0, STREAM_SEEK_SET, None).map_err(|_| FAILED)?;
        stream
            .Read(
                bytes.as_mut_ptr().cast(),
                bytes.len() as u32,
                Some(&mut read),
            )
            .ok()
            .map_err(|_| FAILED)?;
        if read as usize != bytes.len() {
            return Err(FAILED.into());
        }
        Ok(bytes)
    }
}

type Reply<T> = mpsc::Sender<Result<T, String>>;

fn scroll(core: &ICoreWebView2, direction: Direction, reply: Reply<()>) -> Result<(), String> {
    let script = match direction {
        Direction::Up => "window.scrollBy({top:-window.innerHeight*0.85,behavior:'instant'})",
        Direction::Down => "window.scrollBy({top:window.innerHeight*0.85,behavior:'instant'})",
    };
    unsafe {
        core.ExecuteScript(
            &HSTRING::from(script),
            &ExecuteScriptCompletedHandler::create(Box::new(move |result, _| {
                let _ = reply.send(result.map_err(|_| "网页翻页失败".into()));
                Ok(())
            })),
        )
        .map_err(|_| "网页翻页失败".into())
    }
}

fn capture(page: Page, deadline: Instant, reply: Reply<(Vec<u8>, String)>) -> Result<(), String> {
    let (core, _) = page.verify(deadline)?;
    unsafe {
        let stream = CreateStreamOnHGlobal(Default::default(), true).map_err(|_| FAILED)?;
        let captured = stream.clone();
        core.CapturePreview(
            COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG,
            &stream,
            &CapturePreviewCompletedHandler::create(Box::new(move |result| {
                let frame = result
                    .map_err(|_| FAILED.to_string())
                    .and_then(|_| page.verify(deadline))
                    .and_then(|(_, title)| Ok((read_png(&captured)?, title)));
                let _ = reply.send(frame);
                Ok(())
            })),
        )
        .map_err(|_| FAILED.into())
    }
}

fn on_main<T: Send + 'static>(
    window: &tauri::WebviewWindow,
    deadline: Instant,
    operation: impl FnOnce(Reply<T>) -> Result<(), String> + Send + 'static,
) -> Result<T, String> {
    let (sender, receiver) = mpsc::channel();
    window
        .with_webview(move |_| {
            if let Err(error) = operation(sender.clone()) {
                let _ = sender.send(Err(error));
            }
        })
        .map_err(|_| CHANGED)?;
    receiver
        .recv_timeout(deadline.saturating_duration_since(Instant::now()))
        .map_err(|_| TIMEOUT.to_string())?
}

pub(super) fn run(
    window: tauri::WebviewWindow,
    request: VisualRequest,
) -> Result<VisualResult, String> {
    let _busy = IN_PROGRESS
        .try_lock()
        .map_err(|_| "正在读取网页，请稍后重试")?;
    let deadline = Instant::now() + Duration::from_secs(IPC_TIMEOUT_SECONDS);
    let page = on_main(&window, deadline, move |reply| {
        let current = SESSION.with_borrow(|slot| Page::current(slot.as_ref().ok_or(CHANGED)?))?;
        if current.owner != request.owner || current.url != request.url {
            return Err(CHANGED.into());
        }
        let _ = reply.send(Ok(current));
        Ok(())
    })?;
    if let Some(direction) = request.direction {
        let prior = page.clone();
        on_main(&window, deadline, move |reply| {
            let (core, _) = prior.verify(deadline)?;
            scroll(&core, direction, reply)
        })?;
        // Wait off the UI thread for the compositor to paint the new viewport.
        std::thread::sleep(Duration::from_millis(120));
    }
    let prior = page.clone();
    let (png, title) = on_main(&window, deadline, move |reply| {
        capture(prior, deadline, reply)
    })?;
    let mut decoder = png::Decoder::new(png.as_slice());
    let info = decoder.read_header_info().map_err(|_| FAILED)?;
    // CapturePreview can round physical pixels differently at fractional display scales.
    let (width, height) = (info.width, info.height);
    check_size(width, height)?;
    if width.abs_diff(page.width) > 2 || height.abs_diff(page.height) > 2 {
        return Err("网页截图尺寸已变化，请稍后重试".into());
    }
    let image_base64 = STANDARD.encode(png);
    let url = page.url.clone();
    on_main(&window, deadline, move |reply| {
        page.verify(deadline)?;
        let _ = reply.send(Ok(()));
        Ok(())
    })?;
    Ok(VisualResult {
        image_base64,
        width,
        height,
        url,
        title,
    })
}

#[cfg(test)]
#[path = "embedded_browser_visual_windows_tests.rs"]
mod tests;
