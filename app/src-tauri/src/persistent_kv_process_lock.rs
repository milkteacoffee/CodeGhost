//! GUI 与 CLI 共用的跨进程存储事务锁。进程退出后由操作系统释放，
//! 不删除锁文件，不用 PID 或超时猜测另一个写入者已经死亡。
use fs2::FileExt;
use std::{
    fs::{File, OpenOptions},
    path::Path,
    time::{Duration, Instant},
};

pub struct StoreProcessLock {
    _file: File,
}

impl StoreProcessLock {
    pub fn acquire(directory: &Path) -> Result<Self, String> {
        Self::acquire_for(directory, Duration::from_secs(2))
    }

    fn acquire_for(directory: &Path, timeout: Duration) -> Result<Self, String> {
        let file = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(directory.join(".transaction.lock"))
            .map_err(|e| format!("无法打开应用存储事务锁：{e}"))?;
        let deadline = Instant::now() + timeout;
        loop {
            match file.try_lock_exclusive() {
                Ok(()) => return Ok(Self { _file: file }),
                Err(e) if e.raw_os_error() == fs2::lock_contended_error().raw_os_error() => {
                    if Instant::now() >= deadline {
                        return Err("应用存储正在被其他进程更新，请重试".into());
                    }
                    std::thread::sleep(Duration::from_millis(10));
                }
                Err(e) => return Err(format!("无法锁定应用存储：{e}")),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::{Command, Stdio};

    #[test]
    fn conflicting_handle_times_out_and_drop_releases() {
        let directory = tempfile::tempdir().unwrap();
        let guard = StoreProcessLock::acquire(directory.path()).unwrap();
        let started = Instant::now();
        assert!(
            StoreProcessLock::acquire_for(directory.path(), Duration::from_millis(20))
                .err()
                .unwrap()
                .contains("请重试")
        );
        assert!(started.elapsed() >= Duration::from_millis(20));
        drop(guard);
        assert!(StoreProcessLock::acquire(directory.path()).is_ok());
        assert!(directory.path().join(".transaction.lock").exists());
    }

    #[test]
    #[ignore = "仅由跨进程测试启动"]
    fn child_writer() {
        let directory = std::env::var_os("CODEGHOST_KV_LOCK_TEST_DIR").expect("缺少隔离夹具");
        let directory = Path::new(&directory);
        if std::env::var_os("CODEGHOST_KV_LOCK_TEST_HOLD").is_some() {
            let _guard = StoreProcessLock::acquire(directory).unwrap();
            std::fs::write(directory.join("locked"), "ready").unwrap();
            std::thread::sleep(Duration::from_secs(10));
            return;
        }
        for _ in 0..30 {
            let _guard = StoreProcessLock::acquire(directory).unwrap();
            let path = directory.join("counter");
            let value: usize = std::fs::read_to_string(&path).unwrap().parse().unwrap();
            std::thread::sleep(Duration::from_millis(1));
            std::fs::write(&path, (value + 1).to_string()).unwrap();
        }
    }

    #[test]
    fn independent_processes_preserve_all_updates() {
        let directory = tempfile::tempdir().unwrap();
        std::fs::write(directory.path().join("counter"), "0").unwrap();
        let mut children = Vec::new();
        for _ in 0..4 {
            let mut command = Command::new(std::env::current_exe().unwrap());
            command
                .args([
                    "persistent_kv_process_lock::tests::child_writer",
                    "--ignored",
                    "--exact",
                ])
                .env("CODEGHOST_KV_LOCK_TEST_DIR", directory.path())
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped());
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                command.creation_flags(0x08000000);
            }
            children.push(command.spawn().unwrap());
        }
        let outputs: Vec<_> = children
            .into_iter()
            .map(|child| child.wait_with_output().unwrap())
            .collect();
        for output in outputs {
            assert!(
                output.status.success(),
                "{}\n{}",
                String::from_utf8_lossy(&output.stdout),
                String::from_utf8_lossy(&output.stderr)
            );
            assert!(String::from_utf8_lossy(&output.stdout).contains("1 passed"));
        }
        assert_eq!(
            std::fs::read_to_string(directory.path().join("counter")).unwrap(),
            "120"
        );
    }

    #[test]
    fn killed_process_releases_lock_without_deleting_lock_file() {
        let directory = tempfile::tempdir().unwrap();
        let mut command = Command::new(std::env::current_exe().unwrap());
        command
            .args([
                "persistent_kv_process_lock::tests::child_writer",
                "--ignored",
                "--exact",
            ])
            .env("CODEGHOST_KV_LOCK_TEST_DIR", directory.path())
            .env("CODEGHOST_KV_LOCK_TEST_HOLD", "1")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000);
        }
        let mut child = command.spawn().unwrap();
        let deadline = Instant::now() + Duration::from_secs(3);
        while !directory.path().join("locked").exists() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(10));
        }
        let ready = directory.path().join("locked").exists();
        let blocked = ready
            && StoreProcessLock::acquire_for(directory.path(), Duration::from_millis(20)).is_err();
        let _ = child.kill();
        child.wait().unwrap();
        assert!(ready && blocked, "子进程未实际持有事务锁");
        assert!(directory.path().join(".transaction.lock").exists());
        assert!(StoreProcessLock::acquire(directory.path()).is_ok());
    }
}
