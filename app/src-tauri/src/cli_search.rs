use std::{io::Write, path::Path};
use serde_json::{json,Value};
use crate::{code_intelligence::{execute as query_index, CodeRequest},indexer::IndexState};

#[derive(Debug, PartialEq, Eq)]
enum Mode { Code, Symbols, Content }
#[derive(Debug, PartialEq, Eq)]
struct Options { query:String,mode:Mode,workspace:Option<String>,limit:usize }

fn parse(args:&[String])->Result<Option<Options>,String> {
    if args.len()==1 && matches!(args[0].as_str(),"--help"|"-h") { return Ok(None); }
    let mut query=None;let mut mode=None;let mut workspace=None;let mut limit=None;let mut index=0;
    while index<args.len() {
        match args[index].as_str() {
            "--code"|"--symbols"|"--content" if mode.is_none()=>mode=Some(match args[index].as_str(){"--symbols"=>Mode::Symbols,"--content"=>Mode::Content,_=>Mode::Code}),
            "-w"|"--workspace" if workspace.is_none()=>{
                index+=1;let value=args.get(index).ok_or("工作区参数缺少目录")?;
                if value.trim().is_empty() || value.starts_with("--") { return Err("工作区目录无效".into()); }
                workspace=Some(value.clone());
            }
            "--limit" if limit.is_none()=>{
                index+=1;let value=args.get(index).and_then(|value|value.parse::<usize>().ok()).filter(|value|(1..=500).contains(value)).ok_or("--limit 必须为 1 至 500")?;
                limit=Some(value);
            }
            value if !value.starts_with('-') && query.is_none()=>query=Some(value.to_owned()),
            _=>return Err("search 参数无效或重复；含空格的查询请使用引号".into()),
        }
        index+=1;
    }
    let query=query.filter(|value|!value.trim().is_empty() && value.chars().count()<=512).ok_or("查询必须为 1 至 512 个字符")?;
    let mode=mode.unwrap_or(Mode::Code);
    if mode==Mode::Content { regex::Regex::new(&query).map_err(|_|"内容查询不是有效正则表达式")?; }
    Ok(Some(Options{query,mode,workspace,limit:limit.unwrap_or(100)}))
}

fn execute(options:&Options,root:&Path)->Result<Value,String> {
    match options.mode {
        Mode::Code=>query_index(&IndexState::default(),root,CodeRequest::SearchCode{query:options.query.clone(),path_prefix:String::new(),limit:Some(options.limit),refresh:false}),
        Mode::Symbols=>query_index(&IndexState::default(),root,CodeRequest::SearchSymbols{query:options.query.clone(),max_results:Some(options.limit)}),
        Mode::Content=>{
            let workspace=crate::workspace::WorkspaceState::new(root.to_owned());
            let result=crate::fs_tools::search_content_in_workspace(&workspace,options.query.clone(),None,Some(options.limit),None);
            if !result.success { return Err(result.error.unwrap_or_else(||"内容搜索失败".into())); }
            Ok(json!({"items":result.data,"summary":result.search_summary}))
        }
    }
}

pub fn run(args:&[String])->i32 {
    super::attach_parent_console();
    let result=(||{
        let options=match parse(args).map_err(|error|(2,error))? { Some(value)=>value,None=>return Ok(None) };
        let root=super::resolve_workspace(&options.workspace).map_err(|error|(2,error))?;
        execute(&options,&root).map(Some).map_err(|error|(1,error))
    })();
    let (code,text)=match result {
        Ok(None)=>(0,"用法：codeghost search <查询> [--symbols|--content|--code] [-w <目录>] [--limit 1..500]\n默认 BM25 代码搜索；--symbols 查询符号，--content 使用正则表达式。输出 JSON 含省略统计；忽略规则仍生效。".into()),
        Ok(Some(data))=>(0,json!({"success":true,"exitCode":0,"data":data}).to_string()),
        Err((code,error))=>(code,json!({"success":false,"exitCode":code,"error":error}).to_string()),
    };
    if writeln!(std::io::stdout().lock(),"{text}").is_err() { return 6; }code
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn search_modes_and_limits_are_strict() {
        for input in [vec![],vec!["q","--code","--content"],vec!["q","--limit","0"],vec!["[","--content"]] {
            assert!(parse(&input.into_iter().map(String::from).collect::<Vec<_>>()).is_err());
        }
        let fixture=tempfile::tempdir().unwrap();
        std::fs::write(fixture.path().join("main.rs"),"pub fn pelican_cycle() {}\n// pelican_cycle\n").unwrap();
        for mode in [Mode::Code,Mode::Symbols,Mode::Content] {
            let value=execute(&Options{query:"pelican_cycle".into(),mode,workspace:None,limit:1},fixture.path()).unwrap();
            assert_eq!(value["items"].as_array().unwrap().len(),1);
        }
        let result=execute(&Options{query:"pelican_cycle".into(),mode:Mode::Content,workspace:None,limit:1},fixture.path()).unwrap();
        assert_eq!(result["summary"]["omitted_matches"],1);
    }
}
