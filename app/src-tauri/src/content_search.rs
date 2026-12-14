use super::{ContentMatch, FsResult};
use crate::workspace::WorkspaceState;
use std::{fs::File, io::Read};
use serde::Serialize;

const FILE_LIMIT: u64 = 2 * 1024 * 1024;
const TOTAL_LIMIT: u64 = 64 * 1024 * 1024;

#[derive(Default, Serialize)]
pub struct SearchSummary {
    pub total_matches: usize,
    pub omitted_matches: usize,
    pub scanned_files: usize,
    pub skipped_oversized: usize,
    pub skipped_non_text: usize,
    pub decoded_non_utf8: usize,
    pub guessed_encoding: usize,
    pub skipped_unreadable: usize,
    pub skipped_outside_workspace: usize,
    pub skipped_over_budget: usize,
    pub walk_errors: usize,
    pub bytes_read: u64,
    pub note: &'static str,
}

pub(super) fn search(workspace: &WorkspaceState, pattern: &str, path: Option<&str>, limit: Option<usize>, workspace_path: Option<&str>) -> FsResult<Vec<ContentMatch>> {
    let regex=match regex::Regex::new(pattern) { Ok(value)=>value, Err(error)=>return FsResult::err(format!("正则表达式无效: {error}")) };
    let (start,root)=match workspace.resolve_read_for(workspace_path,path.unwrap_or(".")) { Ok(value)=>value, Err(error)=>return FsResult::err(error) };
    let external = workspace.root_for(workspace_path).is_ok_and(|task_root| task_root != root);
    let policy=match crate::source_files::context_policy::load(&root) { Ok(value)=>value,Err(error)=>return FsResult::err(error) };
    let mut summary=SearchSummary { note:"仅扫描忽略规则允许的文件；遵循 gitignore 和项目依赖目录排除，不跟随符号链接。单文件上限 2 MiB，总读取预算 64 MiB；total_matches 仅统计已扫描文本。",..Default::default() };
    let mut matches=Vec::new();
    let limit=limit.unwrap_or(100).clamp(1,1000);
    let mut walker=ignore::WalkBuilder::new(&root);
    walker.hidden(false).follow_links(false).git_ignore(true).git_global(true).git_exclude(true).require_git(false)
        .filter_entry(|entry| !super::is_search_ignored(entry.path()));
    for entry in walker.build() {
        let entry=match entry { Ok(value)=>value,Err(_)=>{summary.walk_errors+=1;continue} };
        if !entry.path().starts_with(&start) || !entry.file_type().is_some_and(|kind|kind.is_file()) { continue; }
        let relative=match entry.path().strip_prefix(&root) { Ok(value)=>value.to_string_lossy().into_owned(),Err(_)=>{summary.skipped_outside_workspace+=1;continue} };
        let checked=match workspace.resolve_read_for(workspace_path,&entry.path().to_string_lossy()) {
            // 嵌套参考授权可能返回更具体的根；只要真实路径仍在本次搜索范围内就不能漏掉。
            Ok((value, _)) if value.starts_with(&root) && value.starts_with(&start) => value,
            _=>{summary.skipped_outside_workspace+=1;continue}
        };
        let metadata=match entry.metadata() { Ok(value)=>value,Err(_)=>{summary.skipped_unreadable+=1;continue} };
        if metadata.len()>FILE_LIMIT { summary.skipped_oversized+=1;continue; }
        // 保留一个完整文件的最大读取空间，防止扫描期间文件增长突破总预算。
        if TOTAL_LIMIT.saturating_sub(summary.bytes_read)<FILE_LIMIT+1 { summary.skipped_over_budget+=1;continue; }
        let file=match File::open(checked) { Ok(value)=>value,Err(_)=>{summary.skipped_unreadable+=1;continue} };
        let mut bytes=Vec::new();
        let read=file.take(FILE_LIMIT+1).read_to_end(&mut bytes);
        summary.bytes_read+=bytes.len() as u64;
        if read.is_err() { summary.skipped_unreadable+=1;continue; }
        if bytes.len() as u64>FILE_LIMIT { summary.skipped_oversized+=1;continue; }
        let hint=if encoding_rs::Encoding::for_bom(&bytes).is_some() || !bytes.contains(&0) && std::str::from_utf8(&bytes).is_ok() { None } else { policy.source_encoding.as_deref() };
        let document=match crate::encoded_text::decode(&bytes,hint) { Ok(value)=>value,Err(_)=>{summary.skipped_non_text+=1;continue} };
        summary.decoded_non_utf8+=usize::from(document.identity.encoding!="UTF-8");
        summary.guessed_encoding+=usize::from(document.identity.guessed);
        let text=document.text;
        summary.scanned_files+=1;
        for (line_index,line) in text.lines().enumerate() {
            if !regex.is_match(line) { continue; }
            summary.total_matches+=1;
            if matches.len()>=limit { summary.omitted_matches+=1;continue; }
            let display_path = if external { entry.path().to_string_lossy().into_owned() } else { relative.clone() };
            matches.push(ContentMatch { path:display_path,line:line_index+1,text:line.chars().take(500).collect(),omitted_chars:line.chars().count().saturating_sub(500),
                encoding:document.identity.encoding.clone(),encoding_guessed:document.identity.guessed });
        }
    }
    let mut result=FsResult::ok(matches);
    result.search_summary=Some(summary);
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn nested_references_remain_searchable_without_expanding_the_requested_scope() {
        let fixture = tempfile::tempdir().unwrap();
        let task = fixture.path().join("task");
        let reference = fixture.path().join("reference");
        let nested = reference.join("nested");
        let outside = fixture.path().join("reference-other");
        for root in [&task, &nested, &outside] { std::fs::create_dir_all(root).unwrap(); }
        for file in [reference.join("parent.txt"), nested.join("child.txt"), outside.join("outside.txt")] {
            std::fs::write(file, "cross-project-needle").unwrap();
        }
        let workspace = WorkspaceState::new(task.clone());
        assert!(!search(&workspace, "needle", Some(&reference.to_string_lossy()), None, None).success);
        workspace.authorize_reference_root(&reference.to_string_lossy()).unwrap();
        workspace.authorize_reference_root(&nested.to_string_lossy()).unwrap();
        let result = search(&workspace, "needle", Some(&reference.to_string_lossy()), None, None);
        assert!(result.success);
        assert_eq!(result.search_summary.as_ref().unwrap().skipped_outside_workspace, 0);
        let mut actual: Vec<_> = result.data.unwrap().into_iter().map(|item| std::path::PathBuf::from(item.path)).collect();
        actual.sort();
        let mut expected = vec![reference.join("parent.txt").canonicalize().unwrap(), nested.join("child.txt").canonicalize().unwrap()];
        expected.sort();
        assert_eq!(actual, expected, "更具体的嵌套授权不能导致父目录搜索漏掉文件");
        let child = search(&workspace, "needle", Some(&nested.to_string_lossy()), None, None);
        assert_eq!(child.data.unwrap().len(), 1, "子目录搜索不能包含父目录文件");
        assert!(search(&workspace, "needle", None, None, None).data.unwrap().is_empty());
        assert!(!search(&workspace, "needle", Some(&outside.to_string_lossy()), None, None).success);
        assert!(workspace.root_for(reference.to_str()).is_err());
        workspace.revoke_reference_root(&reference.canonicalize().unwrap().to_string_lossy()).unwrap();
        assert!(!search(&workspace, "needle", Some(&reference.to_string_lossy()), None, None).success);
        assert_eq!(search(&workspace, "needle", Some(&nested.to_string_lossy()), None, None).data.unwrap().len(), 1);
        workspace.revoke_reference_root(&nested.canonicalize().unwrap().to_string_lossy()).unwrap();
        assert!(!search(&workspace, "needle", Some(&nested.to_string_lossy()), None, None).success);
        assert_eq!(std::fs::read_to_string(nested.join("child.txt")).unwrap(), "cross-project-needle");
    }

    #[test]
    fn reports_result_text_and_file_omissions_without_changing_sources() {
        let fixture=tempfile::tempdir().unwrap();
        let content=format!("{}\n命中二\n命中三", "命".repeat(550));
        std::fs::write(fixture.path().join("a.txt"),&content).unwrap();
        std::fs::write(fixture.path().join("binary.bin"),[0,255,1]).unwrap();
        let oversized=File::create(fixture.path().join("large.txt")).unwrap();oversized.set_len(FILE_LIMIT+1).unwrap();
        let workspace=WorkspaceState::new(fixture.path().to_owned());
        let result=search(&workspace,"命",None,Some(1),None);
        assert!(result.success);
        let matches=result.data.unwrap();assert_eq!(matches.len(),1);assert_eq!(matches[0].omitted_chars,50);
        let summary=result.search_summary.unwrap();
        assert_eq!(summary.total_matches,3);assert_eq!(summary.omitted_matches,2);
        assert_eq!(summary.skipped_non_text,1);assert_eq!(summary.skipped_oversized,1);
        assert_eq!(std::fs::read_to_string(fixture.path().join("a.txt")).unwrap(),content);
        assert!(!search(&workspace,"[",None,None,None).success);
        assert!(!search(&workspace,"命",Some("../outside"),None,None).success);
    }
}
