//! 原生命令行索引入口：沿用桌面的增量同步、缓存与扫描统计。
use std::io::Write;
use serde_json::json;

#[derive(Debug, PartialEq, Eq)]
struct Options { workspace: Option<String>, refresh: bool }

fn parse(args: &[String]) -> Result<Option<Options>, String> {
    if args.len() == 1 && matches!(args[0].as_str(), "--help" | "-h") { return Ok(None); }
    let mut options=Options { workspace:None, refresh:false };
    let mut index=0;
    while index<args.len() {
        match args[index].as_str() {
            "--refresh" if !options.refresh => options.refresh=true,
            "--workspace" | "-w" if options.workspace.is_none() => {
                index+=1;
                let value=args.get(index).ok_or("工作区参数缺少目录")?;
                if value.trim().is_empty() || value.starts_with("--") { return Err("工作区目录无效".into()); }
                options.workspace=Some(value.clone());
            }
            _ => return Err("index 参数无效或重复".into()),
        }
        index+=1;
    }
    Ok(Some(options))
}

pub fn run(args: &[String]) -> i32 {
    super::attach_parent_console();
    let result=(|| {
        let options=match parse(args).map_err(|error|(2,error))? {
            Some(value)=>value,
            None=>return Ok(None),
        };
        let root=super::resolve_workspace(&options.workspace).map_err(|error|(2,error))?;
        let state=crate::indexer::IndexState::default();
        let status=state.with_index(&root,options.refresh,|index|Ok(index.status())).map_err(|error|(1,error))?;
        Ok(Some(status))
    })();
    let (code,text)=match result {
        Ok(None)=>(0,"用法：codeghost index [--refresh] [-w <目录>]\n默认增量同步，--refresh 强制扫描；仅写入本地派生索引缓存，不修改源文件。输出包含扫描省略统计与警告。".into()),
        Ok(Some(data))=>(0,json!({"success":true,"exitCode":0,"data":data}).to_string()),
        Err((code,error))=>(code,json!({"success":false,"exitCode":code,"error":error}).to_string()),
    };
    if writeln!(std::io::stdout().lock(),"{text}").is_err() { return 6; }
    code
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn index_arguments_are_strict() {
        assert_eq!(parse(&[]).unwrap(),Some(Options{workspace:None,refresh:false}));
        assert_eq!(parse(&["--refresh".into(),"-w".into(),"project".into()]).unwrap(),Some(Options{workspace:Some("project".into()),refresh:true}));
        for input in [vec!["--refresh","--refresh"],vec!["--workspace"],vec!["query"],vec!["-w","a","-w","b"]] {
            assert!(parse(&input.into_iter().map(String::from).collect::<Vec<_>>()).is_err());
        }
    }
    #[test]
    fn shared_index_build_and_refresh_keep_sources_unchanged() {
        let fixture=tempfile::tempdir().unwrap();
        let source="pub fn pelican_cycle() {}\n";
        std::fs::write(fixture.path().join("main.rs"),source).unwrap();
        let state=crate::indexer::IndexState::default();
        let first=state.with_index(fixture.path(),false,|index|Ok(index.status())).unwrap();
        assert_eq!(first.files,1);
        assert!(first.symbols>=1);
        let refreshed=state.with_index(fixture.path(),true,|index|Ok(index.status())).unwrap();
        assert_eq!(refreshed.files,1);
        assert_eq!(std::fs::read_to_string(fixture.path().join("main.rs")).unwrap(),source);
        assert!(state.symbols_page(fixture.path(),"pelican_cycle",10).unwrap().items.len()==1);
    }
}
