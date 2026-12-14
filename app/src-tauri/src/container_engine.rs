//! CLI只作本机引擎的受控客户端；不读取用户Context、登录配置或代理环境。
use super::container_policy::{Engine, ShellBackend};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{io::Read, path::Path, process::{Command, Stdio}, sync::{Arc, Mutex, atomic::{AtomicBool, Ordering}}, time::{Duration, Instant}};

pub struct EngineClient { config: ShellBackend, isolated: tempfile::TempDir }
pub struct Output { pub code: Option<i32>, pub stdout: String, pub stderr: String, pub interrupted: bool, pub complete: bool }

pub fn executable_hash(path: &Path) -> Result<String, String> {
    let metadata = std::fs::symlink_metadata(path).map_err(|_| "本机未找到容器引擎，请先自行安装并启动Docker Desktop或Podman")?;
    if !metadata.is_file() || metadata.file_type().is_symlink() || metadata.len() > 256 * 1024 * 1024 {
        return Err("容器引擎必须是普通本地可执行文件，不能是链接或超限文件".into());
    }
    let mut file = std::fs::File::open(path).map_err(|_| "无法读取容器引擎身份")?;
    let mut hash = Sha256::new(); let mut buffer = [0_u8; 64 * 1024];
    loop { let n = file.read(&mut buffer).map_err(|_| "无法完整核对引擎身份")?; if n == 0 { break; } hash.update(&buffer[..n]); }
    Ok(format!("{:x}", hash.finalize()))
}

impl EngineClient {
    pub fn new(config: &ShellBackend, app_data: &Path) -> Result<Self, String> {
        config.validate()?;
        let ShellBackend::Container { executable, sha256, .. } = config else { return Err("未配置容器后端".into()) };
        if executable_hash(Path::new(executable))? != *sha256 { return Err("容器引擎文件已变化，请在设置中重新核对后启用；未改用本地Shell".into()); }
        let isolated = tempfile::Builder::new().prefix("container-client-").tempdir_in(app_data).map_err(|_| "无法准备独立容器客户端配置")?;
        std::fs::write(isolated.path().join("config.json"), b"{\"auths\":{}}").map_err(|_| "无法准备空容器凭据配置")?;
        std::fs::write(isolated.path().join("containers.conf"), b"[engine]\n").map_err(|_| "无法准备独立Podman配置")?;
        Ok(Self { config: config.clone(), isolated })
    }

    fn command(&self, arguments: &[String]) -> Command {
        let ShellBackend::Container { engine, executable, endpoint, .. } = &self.config else { unreachable!() };
        // 禁止调用background_command的运行时重映射；准确绝对路径与hash绑定。
        let mut command = Command::new(executable);
        command.env_clear();
        for name in ["SystemRoot", "WINDIR"] { if let Some(value) = std::env::var_os(name) { command.env(name, value); } }
        command.env("DOCKER_CONFIG", self.isolated.path()).env("REGISTRY_AUTH_FILE", self.isolated.path().join("config.json"))
            .env("CONTAINERS_CONF", self.isolated.path().join("containers.conf")).env("XDG_CONFIG_HOME", self.isolated.path())
            .env("TEMP", self.isolated.path()).env("TMP", self.isolated.path()).current_dir(self.isolated.path());
        match engine {
            Engine::Docker => { command.args(["--config", self.isolated.path().to_str().unwrap(), "--host", endpoint]); },
            Engine::Podman => { command.args(["--remote", "--url", endpoint]); },
        }
        command.args(arguments).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
        #[cfg(windows)] { use std::os::windows::process::CommandExt; command.creation_flags(0x08000000); }
        command
    }

    pub fn run(&self, arguments: &[String], seconds: u64, cancel: &AtomicBool) -> Result<Output, String> {
        if cancel.load(Ordering::Acquire) { return Err("容器客户端操作已取消，尚未发送".into()); }
        if let ShellBackend::Container { executable, sha256, .. } = &self.config {
            if executable_hash(Path::new(executable))? != *sha256 { return Err("容器引擎在本次操作前发生变化，拒绝发送；已有意图仍待核对".into()); }
        }
        let mut child = self.command(arguments).spawn().map_err(|_| "无法启动已核对的本机容器客户端；未回退本地执行")?;
        let stdout = drain(child.stdout.take().unwrap()); let stderr = drain(child.stderr.take().unwrap());
        let start = Instant::now(); let mut interrupted = false;
        let status = loop {
            if let Some(status) = child.try_wait().map_err(|_| "无法读取容器客户端退出状态")? { break status; }
            if cancel.load(Ordering::Acquire) || start.elapsed() >= Duration::from_secs(seconds) {
                interrupted = true; let _ = child.kill(); break child.wait().map_err(|_| "容器客户端停止未确认")?;
            }
            std::thread::sleep(Duration::from_millis(25));
        };
        let out = collected(&stdout); let err = collected(&stderr);
        let complete = [&stdout, &stderr].iter().all(|pipe| pipe.done.load(Ordering::Acquire) && !pipe.truncated.load(Ordering::Acquire));
        Ok(Output { code: status.code(), stdout: out, stderr: err, interrupted, complete })
    }

    pub fn inspect_image(&self) -> Result<(), String> {
        let ShellBackend::Container { image, .. } = &self.config else { unreachable!() };
        let output = self.run(&["image".into(), "inspect".into(), image.clone()], 15, &AtomicBool::new(false))?;
        if output.code != Some(0) || output.interrupted || !output.complete { return Err("本机引擎或指定镜像不可用或回执不完整，不会启动服务或拉取镜像，请在本地准备后重试".into()); }
        let parsed: Value = serde_json::from_str(&output.stdout).map_err(|_| "镜像检查回执无效或超限")?;
        let list = parsed.as_array().filter(|list| list.len() == 1).ok_or("镜像检查身份不唯一")?;
        let item = &list[0];
        if item["Id"].as_str() != Some(image) || item["Os"].as_str() != Some("linux")
            || item["Config"]["Volumes"].as_object().is_some_and(|volumes| !volumes.is_empty()) {
            return Err("需要准确ID的Linux镜像，且镜像不能声明额外挂载卷".into());
        }
        if item["Config"]["Env"].as_array().is_some_and(|values| values.iter().any(|value| {
            !value.as_str().is_some_and(|value| value.split_once('=').is_some_and(|(key, value)|
                matches!(key, "PATH" | "HOME" | "LANG" | "LC_ALL" | "TZ") && !value.contains("/workspace") && !value.chars().any(char::is_control)))
        })) { return Err("镜像包含非标准环境变量；请准备不含凭据、加载器注入或工作区路径环境的可信镜像".into()); }
        Ok(())
    }
}

struct Pipe { bytes: Mutex<Vec<u8>>, done: AtomicBool, truncated: AtomicBool }
fn drain(mut pipe: impl Read + Send + 'static) -> Arc<Pipe> {
    let state = Arc::new(Pipe { bytes: Mutex::new(Vec::new()), done: AtomicBool::new(false), truncated: AtomicBool::new(false) });
    let reader = state.clone();
    std::thread::spawn(move || {
        let mut buffer = [0_u8; 8192];
        loop { let Ok(n) = pipe.read(&mut buffer) else { reader.truncated.store(true, Ordering::Release); break };
            if n == 0 { break; }
            let Ok(mut bytes) = reader.bytes.lock() else { break };
            let keep = n.min((1024 * 1024_usize).saturating_sub(bytes.len())); bytes.extend_from_slice(&buffer[..keep]);
            if keep < n { reader.truncated.store(true, Ordering::Release); }
        }
        reader.done.store(true, Ordering::Release);
    });
    state
}
fn collected(pipe: &Pipe) -> String {
    let start = Instant::now();
    while !pipe.done.load(Ordering::Acquire) && start.elapsed() < Duration::from_millis(500) { std::thread::sleep(Duration::from_millis(5)); }
    let mut text = pipe.bytes.lock().map(|bytes| String::from_utf8_lossy(&bytes).into_owned()).unwrap_or_default();
    if pipe.truncated.load(Ordering::Acquire) || !pipe.done.load(Ordering::Acquire) { text.push_str("\n[容器客户端输出不完整；每路最多保留1MiB，不完整回执不能证明成功]"); }
    text
}
