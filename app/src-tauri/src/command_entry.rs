//! 只绑定结构化调用的项目入口。命令字符串、导入依赖和派生进程仍按原执行策略处理。
use super::Request;
use crate::refactor_fs;
use sha2::{Digest, Sha256};
use std::io::{ErrorKind, Read};
use std::path::{Path, PathBuf};

#[derive(PartialEq)]
pub(super) struct Script {
    path: PathBuf,
    identity: same_file::Handle,
    pub(super) digest: String,
}

fn operand<'a>(program: &str, args: &'a [String]) -> Option<&'a str> {
    let mut args = args.iter();
    while let Some(arg) = args.next() {
        if arg == "--" {
            return args.next().map(String::as_str);
        }
        if !arg.starts_with('-') {
            return Some(arg);
        }
        match program {
            "pwsh" | "powershell" => match arg.to_ascii_lowercase().as_str() {
                "-file" | "-f" => return args.next().map(String::as_str),
                "-executionpolicy" | "-ep" | "-windowstyle" => {
                    args.next()?;
                }
                "-noprofile" | "-nologo" | "-noninteractive" | "-nop" => (),
                _ => return None,
            },
            "python" | "python3" | "py" => match arg.as_str() {
                "-u" | "-B" | "-O" | "-I" | "-S" | "-E" | "-3" => (),
                _ => return None,
            },
            "node" | "nodejs" => match arg.as_str() {
                "--test" | "--check" | "-c" | "--no-warnings" | "--enable-source-maps" => (),
                _ => return None,
            },
            "bash" | "sh" | "zsh" if matches!(arg.as_str(), "-e" | "-x" | "-u" | "-n" | "-eu") => {
                ()
            }
            _ => return None,
        }
    }
    None
}

fn bind(root: &Path, path: &Path) -> Result<Option<Script>, String> {
    const LIMIT: u64 = 16 * 1024 * 1024;
    let path = crate::workspace::WorkspaceState::resolve_lexical(
        root,
        path.to_str().ok_or("入口路径编码无效")?,
    )?;
    let mut part = root.to_path_buf();
    for component in path
        .strip_prefix(root)
        .map_err(|_| "入口路径越界")?
        .components()
    {
        part.push(component);
        match part.symlink_metadata() {
            Ok(meta) if refactor_fs::is_link(&meta) => {
                return Err("命令入口路径包含链接或重解析点".into())
            }
            Ok(_) => (),
            Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
            Err(_) => return Err("无法检查命令入口路径".into()),
        }
    }
    let canonical = match path.canonicalize() {
        Ok(value) => value,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err("无法检查命令入口".into()),
    };
    if !canonical.starts_with(root) {
        return Err("命令入口超出项目，无法固定入口身份".into());
    }
    let metadata = canonical.metadata().map_err(|_| "无法核对入口类型")?;
    if metadata.is_dir() {
        return Ok(None);
    }
    if !metadata.is_file() || metadata.len() > LIMIT {
        return Err("命令入口必须为不超过 16 MiB 的普通文件".into());
    }
    let file = refactor_fs::open_checked(&canonical, false)?;
    let mut digest = Sha256::new();
    let bytes =
        std::io::copy(&mut (&file).take(LIMIT + 1), &mut digest).map_err(|_| "无法读取命令入口")?;
    if bytes != metadata.len() || bytes > LIMIT {
        return Err("读取期间入口文件已改变，请重新确认".into());
    }
    Ok(Some(Script {
        path: canonical,
        identity: same_file::Handle::from_file(file).map_err(|_| "无法固定入口文件身份")?,
        digest: format!("{:x}", digest.finalize()),
    }))
}

pub(super) fn capture(
    root: &Path,
    cwd: &Path,
    request: &Request,
    container: bool,
) -> Result<Option<Script>, String> {
    if request.args.is_empty() || !cwd.starts_with(root) {
        return Ok(None);
    }
    let name = request
        .cmd
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or_default()
        .to_ascii_lowercase();
    let program = name
        .strip_suffix(".exe")
        .or_else(|| name.strip_suffix(".cmd"))
        .unwrap_or(&name);
    match program {
        "npm" | "pnpm" | "yarn" => {
            for dir in cwd.ancestors().take_while(|dir| dir.starts_with(root)) {
                if let Some(script) = bind(root, &dir.join("package.json"))? {
                    return Ok(Some(script));
                }
            }
            Ok(None)
        }
        "node" | "nodejs" | "python" | "python3" | "py" | "powershell" | "pwsh" | "sh" | "bash"
        | "zsh" => {
            let Some(arg) = operand(program, &request.args) else {
                return Ok(None);
            };
            if arg.is_empty() || arg == "-" || arg.contains(['*', '?']) {
                return Ok(None);
            }
            if container && arg.starts_with('/') {
                return match arg.strip_prefix("/workspace/") {
                    Some(relative) => bind(root, &root.join(relative)),
                    None => Ok(None),
                };
            }
            bind(
                root,
                &crate::process_command::command_working_directory(cwd).join(arg),
            )
        }
        _ => Ok(None),
    }
}
