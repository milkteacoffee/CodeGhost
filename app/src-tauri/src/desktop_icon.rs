use std::sync::Mutex;
use windows_sys::Win32::{
    Foundation::{HINSTANCE, HWND},
    System::LibraryLoader::GetModuleHandleW,
    UI::WindowsAndMessaging::{
        DestroyIcon, IsWindow, LoadImageW, SendMessageW, HICON, ICON_BIG, ICON_SMALL, IMAGE_ICON,
        WM_GETICON, WM_SETICON,
    },
};

const BRAND_ICON_RESOURCE: *const u16 = 32512usize as *const u16;
const SMALL_ICON_SIZE: f64 = 16.0;
const LARGE_ICON_SIZE: f64 = 32.0;

struct OwnedIcon(isize);

impl Drop for OwnedIcon {
    fn drop(&mut self) {
        unsafe { DestroyIcon(self.0 as HICON) };
    }
}

#[derive(Default)]
pub struct DesktopIcons(Mutex<Option<[OwnedIcon; 2]>>);

fn dimensions(scale_factor: f64) -> Result<[i32; 2], String> {
    let small = (SMALL_ICON_SIZE * scale_factor).round();
    let large = (LARGE_ICON_SIZE * scale_factor).round();
    if !scale_factor.is_finite() || small < 1.0 || large > i32::MAX as f64 {
        return Err("窗口图标缩放比例无效".into());
    }
    Ok([small as i32, large as i32])
}

fn load_icon(instance: HINSTANCE, resource: *const u16, size: i32) -> Result<OwnedIcon, String> {
    let icon = unsafe { LoadImageW(instance, resource, IMAGE_ICON, size, size, 0) };
    if icon.is_null() {
        return Err(format!(
            "无法加载内嵌品牌图标：{}",
            std::io::Error::last_os_error()
        ));
    }
    Ok(OwnedIcon(icon as isize))
}

impl DesktopIcons {
    fn apply_resource(
        &self,
        window: HWND,
        instance: HINSTANCE,
        resource: *const u16,
        scale_factor: f64,
    ) -> Result<(), String> {
        self.apply_with(window, scale_factor, |size| {
            load_icon(instance, resource, size)
        })
    }

    fn apply_with(
        &self,
        window: HWND,
        scale_factor: f64,
        load: impl Fn(i32) -> Result<OwnedIcon, String>,
    ) -> Result<(), String> {
        if unsafe { IsWindow(window) } == 0 {
            return Err("无法为无效窗口设置品牌图标".into());
        }
        let [small_size, large_size] = dimensions(scale_factor)?;
        let small = load(small_size)?;
        let large = load(large_size)?;
        let mut state = self.0.lock().map_err(|_| "窗口图标状态不可用")?;
        let previous = [ICON_SMALL, ICON_BIG]
            .map(|kind| unsafe { SendMessageW(window, WM_GETICON, kind as usize, 0) });
        for (kind, icon) in [(ICON_SMALL, &small), (ICON_BIG, &large)] {
            unsafe { SendMessageW(window, WM_SETICON, kind as usize, icon.0) };
            if unsafe { SendMessageW(window, WM_GETICON, kind as usize, 0) } != icon.0 {
                for (kind, previous) in [ICON_SMALL, ICON_BIG].into_iter().zip(previous) {
                    unsafe { SendMessageW(window, WM_SETICON, kind as usize, previous) };
                }
                return Err("窗口未保留品牌图标".into());
            }
        }
        *state = Some([small, large]);
        Ok(())
    }

    pub fn apply(&self, window: HWND, scale_factor: f64) -> Result<(), String> {
        let instance = unsafe { GetModuleHandleW(std::ptr::null()) };
        if instance.is_null() {
            return Err("无法定位应用内嵌品牌图标".into());
        }
        self.apply_resource(window, instance, BRAND_ICON_RESOURCE, scale_factor)
    }
}

#[cfg(test)]
#[path = "desktop_icon_tests.rs"]
mod tests;
