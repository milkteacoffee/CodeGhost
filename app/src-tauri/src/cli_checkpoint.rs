//! 面向用户的检查点命令；复用桌面检查点与跨进程工作区租约。
use std::{io::Write, path::Path};
use serde_json::{json, Value};

const HELP: &str = "用法：codeghost checkpoint list [-w <目录>]\n      codeghost checkpoint restore <id> [-w <目录>] --allow-write\n默认使用当前目录；恢复会覆盖检查点中的文件，必须显式授权。输出为 JSON。\n";

#[derive(Debug, PartialEq, Eq)]
struct Options { restore: Option<String>, workspace: Option<String> }

fn parse(args: &[String]) -> Result<Option<Options>, String> {
    if args.len() == 1 && matches!(args[0].as_str(), "--help" | "-h") { return Ok(None); }
    let action = args.first().map(String::as_str).ok_or("缺少检查点操作")?;
    if !matches!(action, "list" | "restore") { return Err("检查点操作只支持 list 或 restore".into()); }
    let mut restore = None;
    let mut workspace = None;
    let mut allow_write = false;
    let mut index = 1;
    while index < args.len() {
        match args[index].as_str() {
            "-w" | "--workspace" => {
                if workspace.is_some() { return Err("工作区参数重复".into()); }
                index += 1;
                let value = args.get(index).ok_or("工作区参数缺少目录")?;
                if value.trim().is_empty() || value.starts_with("--") { return Err("工作区目录无效".into()); }
                workspace = Some(value.clone());
            }
            "--allow-write" => allow_write = true,
            value if !value.starts_with('-') && action == "restore" && restore.is_none() => restore = Some(value.to_owned()),
            _ => return Err("检查点参数无效或重复".into()),
        }
        index += 1;
    }
    if action == "restore" && (restore.as_ref().is_none_or(|id| id.trim().is_empty()) || !allow_write) {
        return Err("恢复检查点需要 <id> 和 --allow-write".into());
    }
    Ok(Some(Options { restore, workspace }))
}

struct Lease<'a> { directory: &'a Path, id: Option<String> }
impl Lease<'_> {
    fn release(&mut self) -> Result<(), String> {
        if let Some(id) = self.id.as_ref() {
            crate::workspace_lock::release_in(self.directory, id)?;
            self.id = None;
        }
        Ok(())
    }
}
impl Drop for Lease<'_> { fn drop(&mut self) { let _ = self.release(); } }

fn execute(options: &Options, root: &Path, locks: &Path) -> Result<Value, (i32, String)> {
    let id = crate::workspace_lock::acquire_native(locks, &root.to_string_lossy(), options.restore.is_none(), None)
        .map_err(|error| (1, error))?;
    let mut lease = Lease { directory: locks, id: Some(id) };
    let workspace = crate::workspace::WorkspaceState::new(root.to_owned());
    let result = match &options.restore {
        Some(id) => crate::checkpoint::restore_at(&workspace, None, id, None).map(|value| json!(value)),
        None => crate::checkpoint::list_at(&workspace, None).map(|value| json!(value)),
    };
    lease.release().map_err(|error| (6, error))?;
    result.map_err(|error| (1, error))
}

pub fn run(args: &[String]) -> i32 {
    super::attach_parent_console();
    let result = (|| {
        let options = match parse(args).map_err(|error| (2, error))? {
            Some(value) => value,
            None => return Ok(None),
        };
        let root = super::resolve_workspace(&options.workspace).map_err(|error| (2, error))?;
        let locks = crate::workspace_lock::headless_app_data_dir().map_err(|error| (6, error))?.join("workspace-locks");
        execute(&options, &root, &locks).map(Some)
    })();
    let (code, text) = match result {
        Ok(None) => (0, HELP.to_owned()),
        Ok(Some(data)) => (0, json!({"success":true,"exitCode":0,"data":data}).to_string()),
        Err((code, error)) => (code, json!({"success":false,"exitCode":code,"error":error}).to_string()),
    };
    if writeln!(std::io::stdout().lock(), "{text}").is_err() { return 6; }
    code
}

#[cfg(test)]
mod tests {
    use super::*;
    fn args(items: &[&str]) -> Vec<String> { items.iter().map(|item| item.to_string()).collect() }
    #[test]
    fn restore_requires_explicit_authorization_and_strict_arguments() {
        for input in [vec![], vec!["restore"], vec!["restore","run1"], vec!["list","unexpected"], vec!["list","-w"], vec!["list","-w","a","-w","b"]] {
            assert!(parse(&args(&input)).is_err());
        }
        assert_eq!(parse(&args(&["list"])).unwrap().unwrap().restore,None);
        assert!(parse(&args(&["--help"])).unwrap().is_none());
        assert_eq!(parse(&args(&["restore","run1","--allow-write"])).unwrap().unwrap().restore.as_deref(),Some("run1"));
    }
    #[test]
    fn cli_lists_and_restores_shared_checkpoint_and_respects_workspace_lock() {
        let directory=tempfile::tempdir().unwrap();
        let root=directory.path().join("workspace");std::fs::create_dir(&root).unwrap();
        let locks=directory.path().join("locks");
        let workspace=crate::workspace::WorkspaceState::new(root.clone());
        std::fs::write(root.join("sample.txt"),"原始内容").unwrap();
        crate::checkpoint::create_at(&workspace,None,"run1",None,vec!["sample.txt".into()]).unwrap();
        std::fs::write(root.join("sample.txt"),"变更内容").unwrap();
        let list=Options{restore:None,workspace:None};
        assert_eq!(execute(&list,&root,&locks).unwrap()[0]["runId"],"run1");
        let restore=Options{restore:Some("run1".into()),workspace:None};
        let active=crate::workspace_lock::acquire_native(&locks,&root.to_string_lossy(),false,None).unwrap();
        assert!(execute(&restore,&root,&locks).is_err());
        assert_eq!(std::fs::read_to_string(root.join("sample.txt")).unwrap(),"变更内容");
        crate::workspace_lock::release_in(&locks,&active).unwrap();
        assert_eq!(execute(&restore,&root,&locks).unwrap()["restored"][0],"sample.txt");
        assert_eq!(std::fs::read_to_string(root.join("sample.txt")).unwrap(),"原始内容");
        let failure=Options{restore:Some("missing".into()),workspace:None};
        assert_eq!(execute(&failure,&root,&locks).unwrap_err().0,1);
        // 失败也释放租约，后续独立操作仍可运行。
        assert!(execute(&list,&root,&locks).is_ok());
    }
}
