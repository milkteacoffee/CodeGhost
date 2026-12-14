use crate::{batch_transaction::{self, BatchPlan, FileChange}, indexer::IndexState,
    refactor_fs::{self, RefactorResult}, refactor_store};
use serde::{Deserialize, Serialize};
use std::{collections::{BTreeMap, BTreeSet}, path::Path};

const MAX_RENAME_LOCATIONS: usize = 500;
const LUA_RESERVED_IDENTIFIERS: &[&str] = &[
    "and", "break", "do", "else", "elseif", "end", "false", "for", "function", "if", "in",
    "goto", "local", "nil", "not", "or", "repeat", "return", "then", "true", "until", "while",
];
const RESERVED_IDENTIFIERS: &[&str] = &[
    "as", "async", "await", "break", "case", "catch", "class", "const", "continue", "debugger", "default",
    "delete", "do", "else", "enum", "export", "extends", "false", "finally", "for", "function", "if",
    "implements", "import", "in", "instanceof", "interface", "let", "new", "null", "package", "private",
    "protected", "public", "return", "static", "super", "switch", "this", "throw", "true", "try", "typeof",
    "var", "void", "while", "with", "yield", "fn", "struct", "impl", "match", "mod", "move", "mut",
    "pub", "ref", "self", "Self", "trait", "type", "unsafe", "use", "where", "dyn", "abstract", "become",
    "box", "crate", "extern", "final", "macro", "override", "priv", "unsized", "virtual", "def", "and",
    "assert", "del", "elif", "except", "from", "global", "is", "lambda", "nonlocal", "not", "or", "pass",
    "raise", "False", "None", "True", "chan", "defer", "fallthrough", "func", "go", "goto", "map", "range",
    "select", "nil",
];

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RenameLocation { pub relative_path: String, pub line: usize, pub column: usize }

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RenameRequest {
    pub old_name: String,
    pub new_name: String,
    #[serde(default)]
    pub include_comments: bool,
    pub semantic_locations: Option<Vec<RenameLocation>>,
    pub fallback_reason: Option<String>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SavedPreview {
    root_identity: String,
    request: RenameRequest,
    plan: BatchPlan,
    confidence: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RenamePreview {
    pub id: String,
    pub old_name: String,
    pub new_name: String,
    pub confidence: String,
    pub locations: Vec<RenameLocation>,
    pub files: Vec<String>,
    pub note: String,
    pub fallback_reason: Option<String>,
}

fn identifier_character(character: char) -> bool { character.is_alphanumeric() || matches!(character, '_' | '$') }

fn validate_names(request: &RenameRequest) -> RefactorResult<()> {
    for name in [&request.old_name, &request.new_name] {
        if name.is_empty() || name.chars().count() > 128 || !name.chars().all(identifier_character)
            || !name.chars().next().is_some_and(|first| first.is_alphabetic() || matches!(first, '_' | '$')) {
            return Err("重命名必须使用有效标识符，不能包含路径、空格或表达式".into());
        }
    }
    if request.old_name == request.new_name { return Err("新旧符号名不能相同".into()); }
    if RESERVED_IDENTIFIERS.contains(&request.new_name.as_str()) {
        return Err("新名称不能是语言关键字".into());
    }
    Ok(())
}

fn reference_locations(root: &Path, index: &IndexState, request: &RenameRequest) -> RefactorResult<(Vec<RenameLocation>, String)> {
    if let Some(locations) = &request.semantic_locations {
        if locations.len() > MAX_RENAME_LOCATIONS { return Err("语义引用超过500项，拒绝截断后写入".into()); }
        return Ok((locations.clone(), "semantic".into()));
    }
    let page = index.references_page(root, &request.old_name, MAX_RENAME_LOCATIONS)?;
    let invalid_syntax = index.with_index(root, false, |workspace| Ok(workspace.sources.iter().any(|(path, source)| {
        matches!(Path::new(path).extension().and_then(|value| value.to_str()), Some("ts" | "tsx" | "js" | "jsx" | "rs" | "py" | "go"))
            && !source.stamp.warnings.is_empty()
    })))?;
    if invalid_syntax { return Err("工作区含语法解析错误或不完整结果，拒绝生成可执行重命名".into()); }
    if page.omitted > 0 || page.index.scan.over_budget > 0 || page.index.scan.walk_errors > 0
        || page.index.scan.unreadable > 0 || page.index.scan.oversized > 0 {
        return Err("索引扫描或引用结果不完整，拒绝生成可执行重命名".into());
    }
    if page.items.iter().any(|item| !matches!(item.confidence.as_str(), "syntactic" | "textual")) {
        return Err("引用置信度未知，拒绝生成重命名预览".into());
    }
    let confidence = if page.items.iter().any(|item| item.confidence == "textual") {
        if !request.include_comments {
            return Err("命中仅文本匹配，可能包含普通文本、注释和字符串；如需查看预览请显式设置include_comments=true，或使用明确的batch_replace".into());
        }
        "textual"
    } else {
        "syntactic"
    };
    Ok((page.items.into_iter().map(|item| RenameLocation {
        relative_path: item.relative_path, line: item.line, column: item.column,
    }).collect(), confidence.into()))
}

fn byte_offset(source: &str, location: &RenameLocation) -> RefactorResult<usize> {
    if location.line == 0 || location.column == 0 { return Err("引用位置必须从1开始".into()); }
    let mut start = 0usize;
    let line = source.split_inclusive('\n').nth(location.line - 1).ok_or("引用行已不存在")?;
    for previous in source.split_inclusive('\n').take(location.line - 1) { start += previous.len(); }
    let mut utf16 = 0usize;
    for (offset, character) in line.char_indices() {
        if utf16 == location.column - 1 { return Ok(start + offset); }
        utf16 += character.len_utf16();
    }
    if utf16 == location.column - 1 { return Ok(start + line.len()); }
    Err("引用列无效或位于UTF-16代理对中间".into())
}

fn whole_identifier(source: &str, offset: usize, name: &str) -> bool {
    source.get(offset..offset + name.len()) == Some(name)
        && source[..offset].chars().next_back().is_none_or(|character| !identifier_character(character))
        && source[offset + name.len()..].chars().next().is_none_or(|character| !identifier_character(character))
}

fn changes_for_file(root: &Path, request: &RenameRequest, relative: &str,
    locations: &[RenameLocation]) -> RefactorResult<(FileChange, Vec<RenameLocation>)> {
    let bytes = refactor_fs::read_file(root, relative)?.ok_or("引用文件不存在")?;
    let document=decode_source(root,&bytes,None)?;
    document.confirm_edit(None,false)?;
    let source = document.text.clone();
    let mut extractor = crate::symbols::SymbolExtractor::default();
    let parsed = extractor.parse(&source, relative);
    if !request.include_comments && parsed.identifiers.is_none() {
        return Err("该语言无法独立排除字符串/注释，请使用明确的batch_replace".into());
    }
    if parsed.identifiers.is_some() && !parsed.warnings.is_empty() { return Err("引用文件语法不完整，拒绝重命名".into()); }
    let mut offsets = BTreeSet::new();
    for location in locations {
        let offset = byte_offset(&source, location)?;
        if !whole_identifier(&source, offset, &request.old_name) { return Err(format!("引用前像不匹配：{relative}:{}", location.line)); }
        if !request.include_comments && !parsed.identifiers.as_ref().is_some_and(|identifiers| identifiers.iter().any(|identifier| identifier.start_byte == offset)) {
            return Err("语义位置不是代码标识符，默认禁止改注释/字符串".into());
        }
        offsets.insert(offset);
    }
    if request.include_comments {
        for (offset, _) in source.match_indices(&request.old_name) {
            if whole_identifier(&source, offset, &request.old_name) { offsets.insert(offset); }
        }
    }
    let mut content = source.clone();
    let mut observed = Vec::new();
    for offset in offsets.iter().rev() {
        let prefix = &source[..*offset];
        let line = prefix.bytes().filter(|byte| *byte == b'\n').count() + 1;
        let column = prefix.rsplit('\n').next().unwrap_or("").encode_utf16().count() + 1;
        observed.push(RenameLocation { relative_path: relative.into(), line, column });
        content.replace_range(*offset..*offset + request.old_name.len(), &request.new_name);
    }
    observed.reverse();
    if parsed.identifiers.is_some() && !extractor.parse(&content, relative).warnings.is_empty() {
        return Err("新符号导致语法错误，拒绝生成写入计划".into());
    }
    Ok((FileChange::from_bytes(relative.into(),Some(document.encode(&content,refactor_fs::MAX_FILE_BYTES)?),refactor_fs::fingerprint(Some(&bytes))), observed))
}

pub fn preview(root: &Path, index: &IndexState, request: RenameRequest) -> RefactorResult<RenamePreview> {
    validate_names(&request)?;
    let (locations, confidence) = reference_locations(root, index, &request)?;
    if locations.is_empty() { return Err("未发现引用；未生成写入计划，不把LSP空结果改成文本命中".into()); }
    let mut grouped = BTreeMap::<String, Vec<RenameLocation>>::new();
    for location in locations { grouped.entry(location.relative_path.clone()).or_default().push(location); }
    let has_textual_lua_target = confidence == "textual"
        && grouped.keys().any(|path| Path::new(path).extension().and_then(|value| value.to_str())
            .is_some_and(|extension| extension.eq_ignore_ascii_case("lua")));
    if has_textual_lua_target {
        if LUA_RESERVED_IDENTIFIERS.contains(&request.new_name.as_str()) {
            return Err("新名称是Lua语言关键字，拒绝生成纯文本重命名预览".into());
        }
        if request.new_name.contains('$') {
            return Err("新名称包含Lua标识符不支持的'$'字符，拒绝生成纯文本重命名预览".into());
        }
    }
    if grouped.len() > refactor_fs::MAX_BATCH_FILES { return Err("重命名超过60文件上限，未截断".into()); }
    let mut changes = Vec::new();
    let mut observed = Vec::new();
    for (relative, locations) in grouped {
        let (change, positions) = changes_for_file(root, &request, &relative, &locations)?;
        changes.push(change);
        observed.extend(positions);
    }
    if observed.len() > MAX_RENAME_LOCATIONS { return Err("重命名位置超过500项，未截断".into()); }
    let id = refactor_store::new_id("rename");
    let plan = BatchPlan { id: id.clone(), label: format!("重命名 {} → {}", request.old_name, request.new_name), changes };
    refactor_store::save(root, "previews", &id, &SavedPreview { root_identity: refactor_fs::workspace_identity(root)?,
        request: request.clone(), plan: plan.clone(), confidence: confidence.clone() })?;
    let note = match confidence.as_str() {
        "textual" => "仅预览，未改源码。textual仅按文本匹配，可能命中普通文本内容、注释和字符串；重命名前请逐项核对dry_run文件/位置清单，执行需allow_textual显式确认。include_comments只扩展已命中的文件；全部前像须仍匹配。",
        "syntactic" => "仅预览，未改源码。syntactic可能混入同名不同作用域，执行需allow_syntactic显式确认。include_comments只扩展已命中的文件；全部前像须仍匹配。",
        _ => "仅预览，未改源码。semantic来自完整LSP结果；include_comments只扩展已命中的文件；全部前像须仍匹配。",
    };
    Ok(RenamePreview { id, old_name: request.old_name, new_name: request.new_name, confidence,
        files: plan.changes.iter().map(|change| change.path.clone()).collect(), locations: observed,
        fallback_reason: request.fallback_reason, note: note.into() })
}

pub fn apply(root: &Path, id: &str, request: &RenameRequest, allow_syntactic: bool, allow_textual: bool,
    observer: &mut dyn FnMut(&batch_transaction::BatchProgress) -> RefactorResult<()>) -> RefactorResult<batch_transaction::BatchReport> {
    let preview: SavedPreview = refactor_store::load(root, "previews", id)?;
    if preview.root_identity != refactor_fs::workspace_identity(root)? || preview.plan.id != id
        || preview.request.old_name != request.old_name || preview.request.new_name != request.new_name
        || preview.request.include_comments != request.include_comments {
        return Err("重命名预览与当前请求不一致，请重新dry_run".into());
    }
    match preview.confidence.as_str() {
        "semantic" => {}
        "syntactic" if !allow_syntactic => return Err("语法重命名必须显式确认allow_syntactic，不能冒充语义绑定".into()),
        "textual" if !allow_textual => return Err("纯文本重命名必须显式确认allow_textual，并核对全部dry_run匹配".into()),
        "syntactic" | "textual" => {}
        _ => return Err("预览置信度未知，拒绝执行重命名".into()),
    }
    batch_transaction::execute(root, preview.plan, observer)
}

pub fn targets(root: &Path, id: &str) -> RefactorResult<Vec<String>> {
    let preview: SavedPreview = refactor_store::load(root, "previews", id)?;
    if preview.root_identity != refactor_fs::workspace_identity(root)? || preview.plan.id != id {
        return Err("预览不属于当前工作区".into());
    }
    Ok(preview.plan.changes.into_iter().map(|change| change.path).collect())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Replacement { pub path: String, pub old_text: String, pub new_text: String, pub encoding: Option<String> }

fn decode_source(root:&Path,bytes:&[u8],explicit:Option<&str>)->RefactorResult<crate::encoded_text::Document>{
    let project=if explicit.is_none() && encoding_rs::Encoding::for_bom(bytes).is_none()
        && (bytes.contains(&0) || std::str::from_utf8(bytes).is_err()) {crate::source_files::context_policy::load(root)?.source_encoding}else{None};
    crate::encoded_text::decode(bytes,explicit.or(project.as_deref()))
}

pub fn replacements(root: &Path, label: String, edits: Vec<Replacement>) -> RefactorResult<BatchPlan> {
    if edits.is_empty() || edits.len() > 60 { return Err("批量替换需要1–60项".into()); }
    let mut changes = BTreeMap::<String, FileChange>::new();
    let mut encodings=BTreeMap::<String,String>::new();
    for edit in edits {
        if !changes.contains_key(&edit.path) {
            let bytes = refactor_fs::read_file(root, &edit.path)?.ok_or("精确替换目标不存在")?;
            let document=decode_source(root,&bytes,edit.encoding.as_deref())?;document.confirm_edit(None,false)?;
            encodings.insert(edit.path.clone(),document.identity.encoding);
            let expected=refactor_fs::fingerprint(Some(&bytes));
            changes.insert(edit.path.clone(),FileChange::from_bytes(edit.path.clone(),Some(bytes),expected));
        }
        let change = changes.get_mut(&edit.path).ok_or("替换计划丢失")?;
        let encoding=encodings.get(&edit.path).ok_or("替换编码缺失")?;
        if edit.encoding.as_deref().is_some_and(|value| crate::encoded_text::charset(value).map(|value|value.name()!=encoding).unwrap_or(true)) {return Err("同一批次同一文件不能改变编码".into());}
        let source=change.after_bytes()?.ok_or("替换内容缺失")?;
        let (updated,_)=crate::encoded_text::replace_bytes(&source,&edit.old_text,&edit.new_text,false,Some(encoding),None,refactor_fs::MAX_FILE_BYTES)?;
        *change=FileChange::from_bytes(edit.path.clone(),Some(updated),change.expected_hash.clone());
    }
    Ok(BatchPlan { id: refactor_store::new_id("replace"), label, changes: changes.into_values().collect() })
}

#[cfg(test)]
#[path = "refactor_preview_tests.rs"]
mod tests;
