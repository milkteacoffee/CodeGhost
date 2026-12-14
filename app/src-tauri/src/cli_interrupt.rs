//! 一次性 CLI 的 Windows 控制台中断。处理器内不分配、不输出、不等待锁。
#[cfg(windows)]
mod windows {
    use std::sync::{Arc, OnceLock, atomic::{AtomicBool, Ordering}};
    use windows_sys::Win32::System::Console::{SetConsoleCtrlHandler, CTRL_C_EVENT, CTRL_BREAK_EVENT};

    static CANCELLED: OnceLock<Arc<AtomicBool>> = OnceLock::new();
    static EXIT: OnceLock<Arc<AtomicBool>> = OnceLock::new();
    static ACTIVE: AtomicBool = AtomicBool::new(false);

    unsafe extern "system" fn handler(event: u32) -> i32 {
        if !matches!(event, CTRL_C_EVENT | CTRL_BREAK_EVENT) || !ACTIVE.load(Ordering::Acquire) { return 0; }
        if let Some(cancelled) = CANCELLED.get() {
            if cancelled.swap(true, Ordering::AcqRel) {
                if let Some(exit) = EXIT.get() { exit.store(true, Ordering::Release); }
            }
            return 1;
        }
        0
    }

    pub(crate) struct InterruptGuard { pub cancelled: Arc<AtomicBool>, pub exit_requested: Arc<AtomicBool> }
    impl InterruptGuard {
        pub fn install() -> Result<Self, String> {
            if ACTIVE.compare_exchange(false,true,Ordering::AcqRel,Ordering::Acquire).is_err() {
                return Err("已有 CLI 正在监听控制台中断".into());
            }
            let cancelled=CANCELLED.get_or_init(||Arc::new(AtomicBool::new(false))).clone();
            cancelled.store(false,Ordering::Release);
            let exit_requested=EXIT.get_or_init(||Arc::new(AtomicBool::new(false))).clone();
            exit_requested.store(false,Ordering::Release);
            if unsafe { SetConsoleCtrlHandler(Some(handler),1) } == 0 {
                ACTIVE.store(false,Ordering::Release);
                return Err("无法注册控制台中断处理器".into());
            }
            Ok(Self { cancelled, exit_requested })
        }
    }
    impl Drop for InterruptGuard {
        fn drop(&mut self) {
            unsafe { SetConsoleCtrlHandler(Some(handler),0); }
            ACTIVE.store(false,Ordering::Release);
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        #[test]
        fn handler_routes_interrupts_and_releases_registration() {
            let first=InterruptGuard::install().unwrap();
            assert!(InterruptGuard::install().is_err());
            assert_eq!(unsafe { handler(2) },0);
            assert!(!first.cancelled.load(Ordering::Acquire));
            assert_eq!(unsafe { handler(CTRL_C_EVENT) },1);
            assert!(first.cancelled.load(Ordering::Acquire));
            assert!(!first.exit_requested.load(Ordering::Acquire));
            assert_eq!(unsafe { handler(CTRL_C_EVENT) },1);
            assert!(first.exit_requested.load(Ordering::Acquire));
            drop(first);
            assert_eq!(unsafe { handler(CTRL_C_EVENT) },0);
            let second=InterruptGuard::install().unwrap();
            assert!(!second.cancelled.load(Ordering::Acquire));
            assert!(!second.exit_requested.load(Ordering::Acquire));
            assert_eq!(unsafe { handler(CTRL_BREAK_EVENT) },1);
            assert!(second.cancelled.load(Ordering::Acquire));
        }
    }
}

#[cfg(windows)]
pub(crate) use windows::InterruptGuard;
