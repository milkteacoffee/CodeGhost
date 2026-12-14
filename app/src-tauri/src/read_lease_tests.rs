mod tests {
    use super::*;
    use std::{sync::mpsc, time::Duration};

    struct FailingSystem<const STAGE: u8>;

    impl<const STAGE: u8> LeaseSystem for FailingSystem<STAGE> {
        fn metadata(&self, file: &File) -> std::io::Result<std::fs::Metadata> {
            if STAGE == 1 { Err(std::io::Error::other("injected metadata failure")) }
            else { WindowsSystem.metadata(file) }
        }
        fn event(&self) -> windows_sys::Win32::Foundation::HANDLE {
            if STAGE == 2 { std::ptr::null_mut() } else { WindowsSystem.event() }
        }
        fn request(&self, file: &File, input: &REQUEST_OPLOCK_INPUT_BUFFER,
            output: &mut REQUEST_OPLOCK_OUTPUT_BUFFER, overlapped: &mut OVERLAPPED) -> (i32, u32) {
            if STAGE == 3 { (1, 0) }
            else if STAGE == 4 { (0, 5) }
            else { WindowsSystem.request(file, input, output, overlapped) }
        }
        fn wait(&self, context: *mut std::ffi::c_void) -> PTP_WAIT {
            if STAGE == 5 { 0 } else { WindowsSystem.wait(context) }
        }
    }

    fn assert_failure_releases_file<const STAGE: u8>(expected: &str) {
        use std::os::windows::fs::OpenOptionsExt;
        let directory = tempfile::tempdir().unwrap();
        let file = directory.path().join("source.ts");
        std::fs::write(&file, "actual bytes").unwrap();
        let observed = ReadLease::acquire_using(&file, &FailingSystem::<STAGE>);
        assert!(observed.is_err());
        assert!(observed.err().unwrap().contains(expected));
        let exclusive = File::options().read(true).share_mode(0).open(&file).unwrap();
        drop(exclusive);
        let healthy = ReadLease::acquire(&file).unwrap();
        assert!(healthy.valid());
        drop(healthy);
        std::fs::remove_file(&file).unwrap();
    }

    #[test]
    fn kernel_failures_return_visible_errors_release_resources_and_allow_retry() {
        assert_failure_releases_file::<1>("句柄");
        assert_failure_releases_file::<2>("事件");
        assert_failure_releases_file::<3>("不支持");
        assert_failure_releases_file::<4>("不支持");
        assert_failure_releases_file::<5>("释放通知");
    }

    #[test]
    fn poisoned_lease_state_does_not_block_an_external_rename() {
        let directory = tempfile::tempdir().unwrap();
        let file = directory.path().join("source.ts");
        let moved = directory.path().join("renamed.ts");
        std::fs::write(&file, "actual bytes").unwrap();
        let lease = ReadLease::acquire(&file).unwrap();
        let interrupted = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _state = lease.state.lock().unwrap();
            panic!("isolated lease observation interrupted");
        }));
        assert!(interrupted.is_err());
        assert!(!lease.valid());
        let (sender, receiver) = mpsc::channel();
        let worker = std::thread::spawn(move || { sender.send(std::fs::rename(file, moved)).unwrap(); });
        let completed = receiver.recv_timeout(Duration::from_secs(3));
        drop(lease);
        worker.join().unwrap();
        assert!(completed.is_ok(), "租约锁异常后，外部重命名仍被阻塞");
        completed.unwrap().unwrap();
    }

    #[test]
    fn junctions_are_rejected_before_an_oplock_is_issued() {
        let directory = tempfile::tempdir().unwrap();
        let target = directory.path().join("target");
        std::fs::create_dir(&target).unwrap();
        let link = directory.path().join("link");
        let output = crate::process_command::background_command("cmd.exe")
            .args(["/d", "/c", "mklink", "/J"]).arg(&link).arg(&target).output().unwrap();
        assert!(output.status.success());
        let observed = ReadLease::acquire(&link);
        assert!(observed.is_err());
        assert!(observed.err().unwrap().contains("链接"));
        std::fs::remove_dir(&link).unwrap();
        assert!(target.is_dir());
    }
}
