use crate::{process_command::{background_command, command_working_directory}, refactor_fs::RefactorResult};
use std::{fs::File, io::{Read, Seek, SeekFrom, Write}, path::Path, process::Stdio,
    thread, time::{Duration, Instant}};

const GIT_TIMEOUT_SECONDS: u64 = 60;
const MAX_OUTPUT_BYTES: u64 = 32 * 1024 * 1024;
const MAX_DIAGNOSTIC_CHARACTERS: usize = 4000;

pub struct GitOutput { pub success: bool, pub output: Vec<u8>, pub error: String }

pub fn argument_path(path: &Path) -> String {
    let value = path.to_string_lossy();
    if let Some(suffix) = value.strip_prefix(r"\\?\UNC\") { return format!(r"\\{suffix}"); }
    value.strip_prefix(r"\\?\").unwrap_or(&value).to_string()
}

pub fn run(root: &Path, arguments: &[&str], input: Option<&[u8]>) -> RefactorResult<GitOutput> {
    run_indexed(root, arguments, input, None)
}

fn run_indexed(root: &Path, arguments: &[&str], input: Option<&[u8]>, index: Option<&Path>) -> RefactorResult<GitOutput> {
    let mut stdin = tempfile::tempfile().map_err(|error| error.to_string())?;
    if let Some(bytes) = input { stdin.write_all(bytes).map_err(|error| error.to_string())?; }
    stdin.seek(SeekFrom::Start(0)).map_err(|error| error.to_string())?;
    let stdout = tempfile::tempfile().map_err(|error| error.to_string())?;
    let stderr = tempfile::tempfile().map_err(|error| error.to_string())?;
    let mut command = background_command("git");
    command.args(["--literal-pathspecs", "-c", "core.hooksPath=", "-c", "core.fsmonitor=false",
        "-c", "core.autocrlf=false", "-c", "core.safecrlf=false", "-c", "core.longpaths=true"])
        .args(arguments).current_dir(command_working_directory(root))
        .env_remove("GIT_DIR").env_remove("GIT_WORK_TREE").env_remove("GIT_INDEX_FILE")
        .env("GIT_TERMINAL_PROMPT", "0").stdin(Stdio::from(stdin))
        .stdout(Stdio::from(stdout.try_clone().map_err(|error| error.to_string())?))
        .stderr(Stdio::from(stderr.try_clone().map_err(|error| error.to_string())?));
    if let Some(index) = index { command.env("GIT_INDEX_FILE", argument_path(index)); }
    let mut child = command.spawn().map_err(|error| format!("无法启动Git：{error}"))?;
    let started = Instant::now();
    let status = loop {
        let status = child.try_wait().map_err(|error| error.to_string())?;
        let bytes = stdout.metadata().map_err(|error| error.to_string())?.len()
            + stderr.metadata().map_err(|error| error.to_string())?.len();
        if started.elapsed() > Duration::from_secs(GIT_TIMEOUT_SECONDS) || bytes > MAX_OUTPUT_BYTES {
            let _ = child.kill();
            let _ = child.wait();
            return Err("Git操作超过60秒或输出32MiB，已终止".into());
        }
        if let Some(status) = status { break status; }
        thread::sleep(Duration::from_millis(10));
    };
    let output = read_output(stdout)?;
    let error = diagnostic(&read_output(stderr)?);
    Ok(GitOutput { success: status.success(), output, error })
}

fn diagnostic(bytes: &[u8]) -> String {
    let decoded = String::from_utf8_lossy(bytes);
    let mut characters = decoded.chars();
    let mut visible: String = characters.by_ref().take(MAX_DIAGNOSTIC_CHARACTERS).collect();
    let omitted = characters.count();
    if omitted > 0 { visible.push_str(&format!("\n[Git诊断已省略{omitted}个字符；未展示部分不能视为不存在]")); }
    visible
}

fn read_output(mut file: File) -> RefactorResult<Vec<u8>> {
    file.seek(SeekFrom::Start(0)).map_err(|error| error.to_string())?;
    let mut output = Vec::new();
    file.take(MAX_OUTPUT_BYTES + 1).read_to_end(&mut output).map_err(|error| error.to_string())?;
    if output.len() as u64 > MAX_OUTPUT_BYTES { return Err("Git输出超过32MiB".into()); }
    Ok(output)
}

pub fn checked(root: &Path, arguments: &[&str], input: Option<&[u8]>) -> RefactorResult<Vec<u8>> {
    let result = run(root, arguments, input)?;
    if !result.success { return Err(format!("Git操作失败：{}", result.error)); }
    Ok(result.output)
}

pub fn text(root: &Path, arguments: &[&str]) -> RefactorResult<String> {
    String::from_utf8(checked(root, arguments, None)?).map(|value| value.trim().to_string())
        .map_err(|_| "Git输出不是UTF-8".into())
}

/// 调用方只传入宿主自己创建的临时索引；不接收模型路径，不触碰子任务的可变暂存区。
pub fn checked_index(root: &Path, arguments: &[&str], input: Option<&[u8]>, index: &Path) -> RefactorResult<Vec<u8>> {
    let result = run_indexed(root, arguments, input, Some(index))?;
    if !result.success { return Err(format!("Git操作失败：{}", result.error)); }
    Ok(result.output)
}

pub fn stage_raw_files(root: &Path, paths: &[String]) -> RefactorResult<String> {
    checked(root, &["read-tree", "--empty"], None)?;
    if !paths.is_empty() {
        let lines = paths.iter().map(|path| serde_json::to_string(path).map_err(|error| error.to_string()))
            .collect::<RefactorResult<Vec<_>>>()?.join("\n") + "\n";
        let hashes = String::from_utf8(checked(root, &["hash-object", "-w", "--no-filters", "--stdin-paths"], Some(lines.as_bytes()))?)
            .map_err(|_| "Git对象散列输出无效")?;
        let hashes: Vec<_> = hashes.lines().collect();
        if hashes.len() != paths.len() { return Err("Git对象数量与文件不符".into()); }
        let mut entries = Vec::new();
        for (path, hash) in paths.iter().zip(hashes) {
            entries.extend_from_slice(format!("100644 {hash}\t{path}\0").as_bytes());
        }
        checked(root, &["update-index", "-z", "--index-info"], Some(&entries))?;
    }
    text(root, &["write-tree"])
}

#[cfg(test)]
#[path = "refactor_git_tests.rs"]
mod tests;
