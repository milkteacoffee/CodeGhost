use super::*;
use std::{
    sync::{mpsc, Arc, Mutex},
    thread,
    time::Duration,
};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};
use webview2_com::{CallDevToolsProtocolMethodCompletedHandler, ExecuteScriptCompletedHandler};
use windows::core::HSTRING;

fn evaluate(app: &AppHandle, script: &str) -> serde_json::Value {
    let (sender, receiver) = mpsc::channel();
    let script = script.to_owned();
    app.get_webview_window("main")
        .unwrap()
        .with_webview(move |platform| unsafe {
            platform
                .controller()
                .CoreWebView2()
                .unwrap()
                .ExecuteScript(
                    &HSTRING::from(script),
                    &ExecuteScriptCompletedHandler::create(Box::new(move |error, result| {
                        let _ = sender.send(error.map(|_| result));
                        Ok(())
                    })),
                )
                .unwrap();
        })
        .unwrap();
    serde_json::from_str(
        &receiver
            .recv_timeout(Duration::from_secs(8))
            .unwrap()
            .unwrap(),
    )
    .unwrap()
}

fn mouse(app: &AppHandle, event: &str, coordinates: &serde_json::Value) {
    let (sender, receiver) = mpsc::channel();
    let parameters = serde_json::json!({"type": event, "x": coordinates[0], "y": coordinates[1],
        "button": "right", "clickCount": 1})
    .to_string();
    app.get_webview_window("main")
        .unwrap()
        .with_webview(move |platform| unsafe {
            platform
                .controller()
                .CoreWebView2()
                .unwrap()
                .CallDevToolsProtocolMethod(
                    &HSTRING::from("Input.dispatchMouseEvent"),
                    &HSTRING::from(parameters),
                    &CallDevToolsProtocolMethodCompletedHandler::create(Box::new(
                        move |error, _| {
                            let _ = sender.send(error);
                            Ok(())
                        },
                    )),
                )
                .unwrap();
        })
        .unwrap();
    receiver
        .recv_timeout(Duration::from_secs(8))
        .unwrap()
        .unwrap();
}

fn click(app: &AppHandle, id: &str) {
    let coordinates = evaluate(app, &format!("(() => {{ const bounds = document.getElementById({}).getBoundingClientRect(); return [bounds.x + 12, bounds.y + 12]; }})()", serde_json::to_string(id).unwrap()));
    mouse(app, "mousePressed", &coordinates);
    mouse(app, "mouseReleased", &coordinates);
}

fn journeys(app: &AppHandle, receiver: mpsc::Receiver<(Vec<String>, bool)>) {
    evaluate(
        app,
        r#"document.body.innerHTML = '<style>body{margin:0}div,textarea{display:block;width:500px;height:65px;margin:8px}</style><div id="blank"></div><div id="text">Synthetic selected text</div><textarea id="input">Synthetic editable text</textarea><textarea id="readonly" readonly>Read only text</textarea><div id="rich" contenteditable="true">Editable rich text</div><div id="custom">Companion menu</div>'; document.getElementById('custom').addEventListener('contextmenu', event => { event.preventDefault(); document.body.dataset.custom = 'shown'; }); true"#,
    );
    for _ in 0..20 {
        evaluate(
            app,
            "getSelection().removeAllRanges(); document.activeElement.blur(); true",
        );
        click(app, "blank");
        let (names, handled) = receiver.recv_timeout(Duration::from_secs(8)).unwrap();
        assert!(names.is_empty(), "空白区域不能出现浏览器菜单：{names:?}");
        assert!(handled);
    }
    evaluate(
        app,
        "getSelection().selectAllChildren(document.getElementById('text')); true",
    );
    click(app, "text");
    let (names, handled) = receiver.recv_timeout(Duration::from_secs(8)).unwrap();
    assert!(names.iter().any(|name| name == "copy"), "{names:?}");
    assert!(
        names
            .iter()
            .all(|name| matches!(name.as_str(), "copy" | "selectAll")),
        "{names:?}"
    );
    assert!(!handled);
    for id in ["input", "rich"] {
        evaluate(
            app,
            &format!(
                "getSelection().removeAllRanges(); document.getElementById({}).focus(); true",
                serde_json::to_string(id).unwrap()
            ),
        );
        click(app, id);
        let (names, handled) = receiver.recv_timeout(Duration::from_secs(8)).unwrap();
        assert!(names.iter().any(|name| name == "paste"), "{id}:{names:?}");
        assert!(
            names
                .iter()
                .all(|name| editing_command(name, true, true, false)),
            "{id}:{names:?}"
        );
        assert!(!handled);
    }
    evaluate(app, "document.getElementById('readonly').focus(); document.getElementById('readonly').select(); true");
    click(app, "readonly");
    let (names, _) = receiver.recv_timeout(Duration::from_secs(8)).unwrap();
    assert!(
        !names
            .iter()
            .any(|name| matches!(name.as_str(), "cut" | "paste")),
        "{names:?}"
    );
    click(app, "custom");
    assert!(matches!(
        receiver.recv_timeout(Duration::from_millis(250)),
        Err(mpsc::RecvTimeoutError::Timeout)
    ));
    assert_eq!(evaluate(app, "document.body.dataset.custom"), "shown");
    println!(
        "NATIVE_CONTEXT_MENU_PROBE {}",
        serde_json::json!({"blankRapidClicks":20,"selectedText":true,
        "textarea":true,"contentEditable":true,"readOnly":true,"customMenuPreserved":true,
        "realWebview2":true,"isolatedData":true,"paidProvider":"not_run","exactReleaseGui":"not_run"})
    );
}

#[test]
fn real_webview2_keeps_edit_actions_without_browser_commands() {
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../.dgb-local/context-menu-20261108/native-data");
    std::fs::create_dir_all(&root).unwrap();
    let data = tempfile::tempdir_in(root).unwrap();
    let directory = data.path().join("isolated-webview");
    let outcome = Arc::new(Mutex::new(None));
    let result = outcome.clone();
    let mut context = tauri::test::mock_context(tauri::test::noop_assets());
    context.config_mut().build.dev_url = Some("http://127.0.0.1:9/".parse().unwrap());
    let app = tauri::Builder::default()
        .any_thread()
        .setup(move |app| {
            let window = WebviewWindowBuilder::new(
                app,
                "main",
                WebviewUrl::External("about:blank".parse().unwrap()),
            )
            .inner_size(900.0, 600.0)
            .visible(false)
            .data_directory(directory.clone())
            .build()?;
            install(&window)?;
            let (sender, receiver) = mpsc::channel();
            window.with_webview(move |platform| unsafe {
                let core = platform
                    .controller()
                    .CoreWebView2()
                    .unwrap()
                    .cast::<ICoreWebView2_11>()
                    .unwrap();
                let handler = ContextMenuRequestedEventHandler::create(Box::new(move |_, args| {
                    let args = args.unwrap();
                    let items = args.MenuItems()?;
                    let mut count = 0;
                    items.Count(&mut count)?;
                    let mut names = Vec::new();
                    for index in 0..count {
                        let mut name = PWSTR::null();
                        items.GetValueAtIndex(index)?.Name(&mut name)?;
                        names.push(CoTaskMemPWSTR::from(name).to_string());
                    }
                    let mut handled = Default::default();
                    args.Handled(&mut handled)?;
                    args.SetHandled(true)?;
                    let _ = sender.send((names, handled.as_bool()));
                    Ok(())
                }));
                let mut token = 0;
                core.add_ContextMenuRequested(&handler, &mut token).unwrap();
            })?;
            let handle = app.handle().clone();
            let result = result.clone();
            thread::Builder::new()
                .name("context-menu-native-probe".into())
                .spawn(move || {
                    let checked = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                        journeys(&handle, receiver)
                    }));
                    let checked = checked.map_err(|error| {
                        error
                            .downcast_ref::<String>()
                            .cloned()
                            .or_else(|| error.downcast_ref::<&str>().map(|value| value.to_string()))
                            .unwrap_or_else(|| "原生菜单验收异常".into())
                    });
                    *result.lock().unwrap() = Some(checked);
                    handle.exit(0);
                })?;
            Ok(())
        })
        .build(context)
        .unwrap();
    app.run_return(|_, _| {});
    let checked = outcome.lock().unwrap().take().expect("原生菜单验收未运行");
    assert!(checked.is_ok(), "{checked:?}");
}
