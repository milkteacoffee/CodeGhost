#[cfg(windows)]
mod platform {
    use std::{fs::File, mem::size_of, os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle}, path::Path, sync::Mutex};
    use windows_sys::Win32::{Foundation::{ERROR_IO_INCOMPLETE, ERROR_IO_PENDING, GetLastError, INVALID_HANDLE_VALUE},
        Storage::FileSystem::{CreateFileW, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT,
            FILE_FLAG_OVERLAPPED, FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING},
        System::{IO::{CancelIoEx, DeviceIoControl, GetOverlappedResult, OVERLAPPED},
            Ioctl::{FSCTL_REQUEST_OPLOCK, OPLOCK_LEVEL_CACHE_HANDLE, OPLOCK_LEVEL_CACHE_READ, REQUEST_OPLOCK_CURRENT_VERSION,
                REQUEST_OPLOCK_INPUT_BUFFER, REQUEST_OPLOCK_OUTPUT_BUFFER, REQUEST_OPLOCK_INPUT_FLAG_REQUEST},
            Threading::{CloseThreadpoolWait, CreateEventW, CreateThreadpoolWait, PTP_CALLBACK_INSTANCE, PTP_WAIT,
                SetThreadpoolWait, WaitForThreadpoolWaitCallbacks}}};

    struct LeaseIo {
        file: File,
        event: OwnedHandle,
        overlapped: Box<OVERLAPPED>,
        input: Box<REQUEST_OPLOCK_INPUT_BUFFER>,
        output: Box<REQUEST_OPLOCK_OUTPUT_BUFFER>,
    }

    unsafe impl Send for LeaseIo {}

    pub struct ReadLease {
        state: Box<Mutex<Option<LeaseIo>>>,
        wait: PTP_WAIT,
    }

    unsafe impl Send for ReadLease {}

    trait LeaseSystem {
        fn metadata(&self, file: &File) -> std::io::Result<std::fs::Metadata>;
        fn event(&self) -> windows_sys::Win32::Foundation::HANDLE;
        fn request(&self, file: &File, input: &REQUEST_OPLOCK_INPUT_BUFFER,
            output: &mut REQUEST_OPLOCK_OUTPUT_BUFFER, overlapped: &mut OVERLAPPED) -> (i32, u32);
        fn wait(&self, context: *mut std::ffi::c_void) -> PTP_WAIT;
    }

    struct WindowsSystem;

    impl LeaseSystem for WindowsSystem {
        fn metadata(&self, file: &File) -> std::io::Result<std::fs::Metadata> { file.metadata() }
        fn event(&self) -> windows_sys::Win32::Foundation::HANDLE {
            unsafe { CreateEventW(std::ptr::null(), 1, 0, std::ptr::null()) }
        }
        fn request(&self, file: &File, input: &REQUEST_OPLOCK_INPUT_BUFFER,
            output: &mut REQUEST_OPLOCK_OUTPUT_BUFFER, overlapped: &mut OVERLAPPED) -> (i32, u32) {
            let result = unsafe { DeviceIoControl(file.as_raw_handle(), FSCTL_REQUEST_OPLOCK,
                input as *const _ as _, size_of::<REQUEST_OPLOCK_INPUT_BUFFER>() as u32,
                output as *mut _ as _, size_of::<REQUEST_OPLOCK_OUTPUT_BUFFER>() as u32,
                std::ptr::null_mut(), overlapped) };
            (result, unsafe { GetLastError() })
        }
        fn wait(&self, context: *mut std::ffi::c_void) -> PTP_WAIT {
            unsafe { CreateThreadpoolWait(Some(release_broken), context, std::ptr::null()) }
        }
    }

    unsafe extern "system" fn release_broken(_: PTP_CALLBACK_INSTANCE, context: *mut std::ffi::c_void, _: PTP_WAIT, _: u32) {
        let state = unsafe { &*(context as *const Mutex<Option<LeaseIo>>) };
        let mut io = match state.lock() {
            Ok(io) => io,
            Err(poisoned) => poisoned.into_inner(),
        };
        io.take();
    }

    impl ReadLease {
        pub fn acquire(path: &Path) -> Result<Self, String> {
            Self::acquire_using(path, &WindowsSystem)
        }

        fn acquire_using(path: &Path, system: &dyn LeaseSystem) -> Result<Self, String> {
            use std::os::windows::ffi::OsStrExt;
            let path: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
            let handle = unsafe { CreateFileW(path.as_ptr(), 0x80000000, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                std::ptr::null(), OPEN_EXISTING, FILE_FLAG_OVERLAPPED | FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT,
                std::ptr::null_mut()) };
            if handle == INVALID_HANDLE_VALUE { return Err("无法建立只读变化租约，使用实时查询".into()); }
            let file = unsafe { File::from_raw_handle(handle) };
            let Ok(metadata) = system.metadata(&file) else { return Err("无法检查变化租约句柄".into()); };
            if crate::source_files::is_link(&metadata) || (!metadata.is_file() && !metadata.is_dir()) {
                return Err("链接或非常规路径不使用执行缓存".into());
            }
            let event = system.event();
            if event.is_null() { return Err("无法建立租约事件，使用实时查询".into()); }
            let event = unsafe { OwnedHandle::from_raw_handle(event) };
            let mut overlapped: Box<OVERLAPPED> = Box::new(unsafe { std::mem::zeroed() });
            overlapped.hEvent = event.as_raw_handle();
            let mut output: Box<REQUEST_OPLOCK_OUTPUT_BUFFER> = Box::new(unsafe { std::mem::zeroed() });
            let input = Box::new(REQUEST_OPLOCK_INPUT_BUFFER { StructureVersion: REQUEST_OPLOCK_CURRENT_VERSION as u16,
                StructureLength: size_of::<REQUEST_OPLOCK_INPUT_BUFFER>() as u16,
                RequestedOplockLevel: OPLOCK_LEVEL_CACHE_READ | OPLOCK_LEVEL_CACHE_HANDLE, Flags: REQUEST_OPLOCK_INPUT_FLAG_REQUEST });
            let (result, error) = system.request(&file, &input, &mut output, &mut overlapped);
            if result != 0 || error != ERROR_IO_PENDING {
                return Err("文件系统不支持可靠变化租约，使用实时查询".into());
            }
            let event_handle = event.as_raw_handle();
            let mut state = Box::new(Mutex::new(Some(LeaseIo { file, event, overlapped, input, output })));
            let wait = system.wait(state.as_mut() as *mut _ as _);
            if wait == 0 { return Err("无法建立变化租约释放通知，使用实时查询".into()); }
            unsafe { SetThreadpoolWait(wait, event_handle, std::ptr::null()); }
            Ok(Self { state, wait })
        }

        pub fn valid(&self) -> bool {
            self.state.lock().ok().and_then(|state| state.as_ref().map(|io| {
                let mut transferred = 0;
                let result = unsafe { GetOverlappedResult(io.file.as_raw_handle(), io.overlapped.as_ref(), &mut transferred, 0) };
                result == 0 && unsafe { GetLastError() } == ERROR_IO_INCOMPLETE
            })).unwrap_or(false)
        }
    }

    impl Drop for ReadLease {
        fn drop(&mut self) {
            unsafe {
                SetThreadpoolWait(self.wait, std::ptr::null_mut(), std::ptr::null());
                WaitForThreadpoolWaitCallbacks(self.wait, 1);
                CloseThreadpoolWait(self.wait);
            }
        }
    }

    impl Drop for LeaseIo {
        fn drop(&mut self) {
            let mut transferred = 0;
            unsafe {
                CancelIoEx(self.file.as_raw_handle(), self.overlapped.as_ref());
                GetOverlappedResult(self.file.as_raw_handle(), self.overlapped.as_ref(), &mut transferred, 1);
            }
            let _ = (&self.event, &self.input, &self.output);
        }
    }

    #[cfg(test)]
    include!("read_lease_tests.rs");
}

#[cfg(not(windows))]
mod platform {
    pub struct ReadLease;
    impl ReadLease {
        pub fn acquire(_: &std::path::Path) -> Result<Self, String> { Err("当前平台未提供可靠变化租约，使用实时查询".into()) }
        pub fn valid(&self) -> bool { false }
    }
}

pub(crate) use platform::ReadLease;
