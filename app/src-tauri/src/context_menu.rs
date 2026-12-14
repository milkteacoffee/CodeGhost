use webview2_com::{
    CoTaskMemPWSTR, ContextMenuRequestedEventHandler, Microsoft::Web::WebView2::Win32::*,
};
use windows::core::{Interface, PWSTR};

fn editing_command(name: &str, command: bool, editable: bool, selection: bool) -> bool {
    command
        && ((selection && matches!(name, "copy" | "selectAll"))
            || (editable
                && matches!(
                    name,
                    "undo" | "redo" | "cut" | "copy" | "paste" | "selectAll"
                )))
}

unsafe fn retain_editing_items(
    args: &ICoreWebView2ContextMenuRequestedEventArgs,
) -> windows::core::Result<()> {
    args.SetHandled(true)?;
    let target = args.ContextMenuTarget()?;
    let mut editable = Default::default();
    let mut selection = Default::default();
    target.IsEditable(&mut editable)?;
    target.HasSelection(&mut selection)?;
    let items = args.MenuItems()?;
    let mut count = 0;
    items.Count(&mut count)?;
    let mut kept = 0;
    for index in (0..count).rev() {
        let item = items.GetValueAtIndex(index)?;
        let mut kind = Default::default();
        item.Kind(&mut kind)?;
        let mut name = PWSTR::null();
        item.Name(&mut name)?;
        let name = CoTaskMemPWSTR::from(name);
        if editing_command(
            &name.to_string(),
            kind == COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_COMMAND,
            editable.as_bool(),
            selection.as_bool(),
        ) {
            kept += 1;
        } else {
            items.RemoveValueAtIndex(index)?;
        }
    }
    args.SetHandled(kept == 0)
}

pub(crate) unsafe fn configure(core: &ICoreWebView2) -> windows::core::Result<()> {
    let settings = core.Settings()?;
    settings.SetAreDefaultContextMenusEnabled(false)?;
    let extended = core.cast::<ICoreWebView2_11>()?;
    let handler = ContextMenuRequestedEventHandler::create(Box::new(|_, args| {
        if let Some(args) = args {
            if let Err(error) = unsafe { retain_editing_items(&args) } {
                eprintln!("[codeghost] 右键编辑菜单不可用：{error}");
            }
        }
        Ok(())
    }));
    let mut token = 0;
    extended.add_ContextMenuRequested(&handler, &mut token)?;
    settings.SetAreDefaultContextMenusEnabled(true)
}

pub(crate) fn install(window: &tauri::WebviewWindow) -> tauri::Result<()> {
    window.with_webview(|platform| unsafe {
        let result = platform
            .controller()
            .CoreWebView2()
            .and_then(|core| configure(&core));
        if let Err(error) = result {
            eprintln!("[codeghost] 右键菜单配置失败，请使用编辑快捷键：{error}");
        }
    })
}

#[cfg(test)]
#[path = "context_menu_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "context_menu_native_tests.rs"]
mod native_tests;
