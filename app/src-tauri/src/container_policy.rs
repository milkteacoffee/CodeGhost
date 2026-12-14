//! 容器命令的固定宿主策略。生成代码不能提供引擎参数、挂载、网络或镜像标签。
use serde::{Deserialize, Serialize};
use std::{collections::HashMap, path::{Path, PathBuf}};

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(tag = "backend", rename_all = "lowercase", deny_unknown_fields)]
pub enum ShellBackend {
    Local {},
    Container { engine: Engine, executable: String, endpoint: String, image: String, uid: u32, gid: u32, sha256: String },
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Engine { Docker, Podman }

impl Default for ShellBackend { fn default() -> Self { Self::Local {} } }

impl ShellBackend {
    pub fn validate(&self) -> Result<(), String> {
        let Self::Container { engine, executable, endpoint, image, uid, gid, sha256 } = self else { return Ok(()) };
        if !Path::new(executable).is_absolute() || executable.chars().any(char::is_control) {
            return Err("容器引擎必须是用户选择的本机绝对路径".into());
        }
        let digest = |value: &str| value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase());
        if !digest(sha256) || !image.strip_prefix("sha256:").is_some_and(digest) {
            return Err("容器只接受完整本地镜像ID与已核对的引擎SHA-256，不接受标签或自动拉取".into());
        }
        if !(1000..=65534).contains(uid) || !(1000..=65534).contains(gid) {
            return Err("容器命令UID/GID须为1000–65534，不允许root执行生成代码".into());
        }
        if let Some(socket) = endpoint.strip_prefix("unix://") {
            if cfg!(windows) || !Path::new(socket).is_absolute() || socket.contains([',', '\n', '\r']) || socket.contains("/../") {
                return Err("本地容器Socket路径无效".into());
            }
        } else if let Some(pipe) = endpoint.strip_prefix("npipe:////./pipe/") {
            if !cfg!(windows) || *engine != Engine::Docker || pipe.is_empty() || pipe.len() > 100
                || !pipe.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-')) {
                return Err("只允许本机Docker兼容命名管道；Podman原生客户端当前仅支持本机Unix Socket".into());
            }
        } else { return Err("拒绝TCP、SSH、云端及默认Context；请选择本机命名管道或Unix Socket".into()); }
        Ok(())
    }
}

pub struct ContainerCall<'a> {
    pub name: &'a str, pub root: &'a Path, pub cwd: &'a Path, pub cmd: &'a str,
    pub args: &'a [String], pub env: Option<&'a HashMap<String, String>>, pub seconds: u64,
}

pub fn mount_root(root: &Path) -> Result<String, String> {
    // Docker的--mount解析器将逗号解释为另一个选项，必须拒绝而不是转义猜测。
    let root = crate::process_command::command_working_directory(root);
    let text = root.to_str().ok_or("工作区路径不是有效Unicode")?;
    if !root.is_absolute() || text.contains([',', '\n', '\r', '\0']) || root.parent().is_none() {
        return Err("此工作区路径不能安全挂载到容器".into());
    }
    Ok(text.into())
}

pub fn create_arguments(config: &ShellBackend, call: &ContainerCall<'_>) -> Result<Vec<String>, String> {
    config.validate()?;
    let ShellBackend::Container { image, uid, gid, .. } = config else { return Err("未选择容器后端".into()) };
    if !call.name.starts_with("codeghost-") || call.name.len() != 42 || !call.name[10..].bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("容器运行身份无效".into());
    }
    if call.cmd.trim().is_empty() || call.cmd.starts_with('-') || call.cmd.contains('\0') || call.args.len() > 4096
        || call.args.iter().map(String::len).sum::<usize>() + call.cmd.len() > 1024 * 1024
        || call.args.iter().any(|arg| arg.contains('\0')) { return Err("容器命令参数无效或超限".into()); }
    let relative = call.cwd.strip_prefix(call.root).map_err(|_| "容器cwd必须位于当前任务工作区内，完全控制也不能越界")?;
    let relative: PathBuf = relative.components().collect();
    let workdir = format!("/workspace/{}", relative.to_string_lossy().replace('\\', "/"));
    let mount = format!("type=bind,source={},target=/workspace,bind-propagation=rprivate", mount_root(call.root)?);
    let mut args: Vec<String> = vec!["create", "--pull=never", "--name", call.name,
        "--label", "io.codeghost.owner=container-shell-v1", "--network=none", "--read-only", "--ipc=private",
        "--pids-limit=128", "--memory=512m", "--memory-swap=512m", "--cpus=2", "--ulimit=nofile=256:256",
        "--cap-drop=ALL", "--cap-add=SETUID", "--cap-add=SETGID", "--cap-add=SETPCAP", "--cap-add=KILL", "--security-opt=no-new-privileges",
        "--user=0:0", "--log-driver=none", "--no-healthcheck", "--tmpfs=/tmp:rw,nosuid,nodev,noexec,size=67108864,mode=1777",
        "--workdir", &workdir, "--mount", &mount, "--entrypoint=/usr/bin/timeout"].into_iter().map(str::to_owned).collect();
    if let Some(env) = call.env {
        if env.len() > 5 { return Err("容器不继承宿主环境，只允许LANG、CI、NO_COLOR和两项发布恢复身份".into()); }
        let mut pairs: Vec<_> = env.iter().collect(); pairs.sort_by_key(|(key, _)| *key);
        for (key, value) in pairs {
            if !matches!(key.as_str(), "LANG" | "CI" | "NO_COLOR" | "CODEGHOST_OPERATION_ID" | "CODEGHOST_ARGUMENTS_DIGEST")
                || value.len() > 256 || value.chars().any(char::is_control) { return Err("容器环境含未授权变量或无效值".into()); }
            args.extend(["--env".into(), format!("{key}={value}")]);
        }
    }
    // PID1是不可变镜像中的可信root监督者；不可信子命令降权后无法向它发送信号。
    args.extend([image.clone(), "--signal=KILL".into(), "--kill-after=1s".into(), format!("{}s", call.seconds.clamp(1, 600)),
        "/usr/bin/setpriv".into(), format!("--reuid={uid}"), format!("--regid={gid}"), "--clear-groups".into(),
        "--bounding-set=-all".into(), "--inh-caps=-all".into(), "--ambient-caps=-all".into(), "--no-new-privs".into(),
        "--".into(), call.cmd.into()]);
    args.extend(call.args.iter().cloned());
    Ok(args)
}

#[cfg(test)]
#[path = "container_policy_tests.rs"]
mod tests;
