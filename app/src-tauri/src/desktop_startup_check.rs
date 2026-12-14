use std::sync::atomic::{AtomicBool, Ordering};
use tauri::Manager;

static COMPLETED: AtomicBool = AtomicBool::new(false);

fn requested() -> bool {
    std::env::args().skip(1).collect::<Vec<_>>() == ["--desktop-startup-check"]
}

pub fn install_timeout(app: &tauri::AppHandle) {
    if !requested() { return; }
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_secs(40));
        if !COMPLETED.load(Ordering::SeqCst) {
            eprintln!("CodeGhost native startup check timed out before the workbench became ready");
            app.exit(3);
        }
    });
}

pub fn on_page_load(webview: &tauri::Webview) {
    if !requested() || webview.label() != "main" { return; }
    let script = r#"(() => {
        const check = window.setInterval(() => {
            const root = document.getElementById('root');
            if (!root?.querySelector('.topbar') || !root.querySelector('textarea')) return;
            window.clearInterval(check);
            requestAnimationFrame(() => requestAnimationFrame(() => {
                window.__TAURI_INTERNALS__.invoke('codeghost_desktop_startup_ready').catch(console.error);
            }));
        }, 100);
    })();"#;
    if let Err(error) = webview.eval(script) {
        eprintln!("CodeGhost native startup check could not inspect the workbench: {error}");
        webview.app_handle().exit(3);
    }
}

pub fn complete(invoke: tauri::ipc::Invoke) -> bool {
    let webview = invoke.message.webview_ref();
    let visible = webview.app_handle().get_webview_window("main")
        .and_then(|window| window.is_visible().ok()).unwrap_or(false);
    if !requested() || webview.label() != "main" || !visible {
        invoke.resolver.reject("原生启动检查未启用或主窗口不可见");
        return true;
    }
    COMPLETED.store(true, Ordering::SeqCst);
    println!("CODEGHOST_NATIVE_WORKBENCH_READY");
    let app = webview.app_handle().clone();
    invoke.resolver.resolve(true);
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(200));
        app.exit(0);
    });
    true
}
