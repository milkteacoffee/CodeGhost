use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use std::{fs, io::Read, path::{Component, Path, PathBuf}, sync::{Arc, Mutex}};

const MAX_ENTRIES: usize = 500;
const MAX_SCAN: usize = 10_000;
const MAX_IMAGE_BYTES: u64 = 8 * 1024 * 1024;

/// 仅识别可交给本机文档应用的类型，不将任意二进制当作UTF-8读取。
fn external_document(path: &Path) -> bool {
    matches!(path.extension().and_then(|value| value.to_str()).unwrap_or("").to_ascii_lowercase().as_str(),
        "doc" | "docx" | "xls" | "xlsx" | "ppt" | "pptx" | "odt" | "ods" | "odp" | "rtf" | "pdf")
}

#[path = "local_file_operations.rs"]
mod operations;

/// 用户浏览文件的临时授权与Agent项目根目录独立，不授予模型额外权限。
#[derive(Clone, Default)]
pub struct LocalBrowserState(Arc<Mutex<Option<(String, PathBuf, same_file::Handle)>>>);

fn link(path: &Path) -> Result<bool, String> {
    let meta = fs::symlink_metadata(path).map_err(|_| "无法读取文件属性")?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        return Ok(meta.file_type().is_symlink() || meta.file_attributes() & 0x400 != 0);
    }
    #[cfg(not(windows))]
    Ok(meta.file_type().is_symlink())
}

fn resolve(root: &Path, relative: &str) -> Result<PathBuf, String> {
    if relative.len() > 4096 || relative.contains('\0') { return Err("文件路径无效".into()); }
    let mut path = root.to_owned();
    for component in Path::new(relative).components() {
        match component {
            Component::Normal(name) => path.push(name),
            _ => return Err("仅可浏览已选择目录内的文件".into()),
        }
        if link(&path)? { return Err("不跟随符号链接或目录联接，请单独选择目标目录".into()); }
    }
    let path = path.canonicalize().map_err(|_| "文件已移动或无法访问")?;
    if !path.starts_with(root) { return Err("文件超出已选择目录".into()); }
    Ok(path)
}

fn listing(root: &Path, relative: &str) -> Result<Value, String> {
    let path = resolve(root, relative)?;
    let directory = fs::read_dir(&path).map_err(|_| "无法打开此目录")?;
    let mut entries = Vec::new();
    let mut scanned = 0;
    let mut omitted = false;
    for item in directory.take(MAX_SCAN + 1) {
        scanned += 1;
        if scanned > MAX_SCAN { omitted = true; break; }
        let item = item.map_err(|_| "目录内容读取失败，请重试")?;
        let meta = match fs::symlink_metadata(item.path()) {
            Ok(meta) => meta,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(_) => return Err("目录项属性无法读取，请检查访问权限后刷新".into()),
        };
        if meta.file_type().is_symlink() { continue; }
        #[cfg(windows)]
        { use std::os::windows::fs::MetadataExt; if meta.file_attributes() & 0x400 != 0 { continue; } }
        if !meta.is_dir() && !meta.is_file() { continue; }
        if entries.len() >= MAX_ENTRIES { omitted = true; continue; }
        let relative = item.path().strip_prefix(root).map_err(|_| "目录范围已变化")?.to_string_lossy().into_owned();
        let mut entry = json!({"name":item.file_name().to_string_lossy(),"path":relative,"directory":meta.is_dir()});
        if meta.is_file() { entry["bytes"] = json!(meta.len()); }
        entries.push(entry);
    }
    entries.sort_by(|a,b| (b["directory"] == true).cmp(&(a["directory"] == true))
        .then_with(|| a["name"].as_str().cmp(&b["name"].as_str())));
    Ok(json!({"path":relative,"entries":entries,"omitted":omitted}))
}

fn preview(root: &Path, relative: &str) -> Result<Value, String> {
    let path = resolve(root, relative)?;
    if external_document(&path) {
        if !fs::metadata(&path).map_err(|_| "无法读取文档属性")?.is_file() { return Err("请选择普通文档文件".into()); }
        return Ok(json!({"path":relative,"kind":"document","content":""}));
    }
    let extension = path.extension().and_then(|value| value.to_str()).unwrap_or("").to_ascii_lowercase();
    let mime = match extension.as_str() { "png"=>Some("image/png"), "jpg"|"jpeg"=>Some("image/jpeg"),
        "webp"=>Some("image/webp"), "gif"=>Some("image/gif"), "bmp"=>Some("image/bmp"), _=>None };
    if mime.is_none() {
        if !fs::metadata(&path).map_err(|_| "无法读取文件属性")?.is_file() { return Err("请选择普通文件".into()); }
        // 类型探测不再重复读取正文；分页器负责解码及提供手动编码恢复入口。
        return Ok(json!({"path":relative,"kind":"text","content":""}));
    }
    let mime = mime.ok_or("图片类型无效")?;
    let limit = MAX_IMAGE_BYTES;
    let file = fs::File::open(&path).map_err(|_| "文件无法读取")?;
    let metadata = file.metadata().map_err(|_| "文件属性无法读取")?;
    if !metadata.is_file() || metadata.len() > limit { return Err("此文件过大或不支持预览，请用本机应用打开".into()); }
    // 打开后复核身份；读入也有上限，防止替换路径或读取中增长绕过限制。
    let opened = same_file::Handle::from_file(file.try_clone().map_err(|_| "无法校验文件身份")?).map_err(|_| "无法校验文件身份")?;
    let current = same_file::Handle::from_path(&path).map_err(|_| "无法复核文件身份")?;
    if resolve(root, relative)? != path || opened != current {
        return Err("文件身份已变化，请刷新后重试".into());
    }
    let mut bytes = Vec::new();
    file.take(limit + 1).read_to_end(&mut bytes).map_err(|_| "文件读取失败")?;
    if bytes.len() as u64 > limit { return Err("文件在读取时增长，请刷新后重试".into()); }
    Ok(json!({"path":relative,"kind":"image","content":format!("data:{mime};base64,{}",STANDARD.encode(bytes))}))
}

impl LocalBrowserState {
    pub fn execute(&self, request: &Value) -> Result<Value, String> {
        let mut grant = self.0.lock().map_err(|_| "文件浏览状态暂不可用")?;
        let action = request["action"].as_str().ok_or("文件浏览操作无效")?;
        if action == "open" {
            let selected = request["root"].as_str().ok_or("请选择本机目录")?;
            if !Path::new(selected).is_absolute() { return Err("请选择绝对目录路径".into()); }
            let root = Path::new(selected).canonicalize().map_err(|_| "目录不存在或无权访问")?;
            if !root.is_dir() { return Err("请选择目录".into()); }
            let mut random = [0u8; 24]; getrandom::fill(&mut random).map_err(|_| "无法建立临时文件授权")?;
            let token: String = random.iter().map(|byte| format!("{byte:02x}")).collect();
            let mut result = listing(&root, "")?;
            result["token"] = json!(token); result["root"] = json!(root.to_string_lossy());
            let identity = same_file::Handle::from_path(&root).map_err(|_| "无法固定所选目录身份")?;
            *grant = Some((token, root, identity)); return Ok(result);
        }
        let (token, root, identity) = grant.as_ref().ok_or("请先选择本机目录")?;
        if request["token"].as_str() != Some(token) { return Err("文件浏览授权已变化，请重新选择目录".into()); }
        if action == "close" { *grant = None; return Ok(json!({})); }
        if &same_file::Handle::from_path(root).map_err(|_| "所选目录已变化，请重新选择")? != identity {
            return Err("所选目录身份已变化，请重新选择".into());
        }
        let relative = request["path"].as_str().unwrap_or("");
        match action {
            "list" => listing(root, relative), "read" => preview(root, relative),
            "readPage" => {
                let path = resolve(root, relative)?;
                let page = serde_json::from_value(request.clone()).map_err(|_| "文本分页参数无效")?;
                crate::text_file_page::read_page(&path, root, &page).map(|value| json!(value))
            }
            "reference" => { let path = resolve(root, relative)?; Ok(json!({"path":path.to_string_lossy()})) },
            "openExternal" => {
                let path = resolve(root, relative)?;
                if !external_document(&path) || !fs::metadata(&path).map_err(|_| "无法读取文档属性")?.is_file() {
                    return Err("仅可用本机应用打开Office或PDF文档".into());
                }
                Ok(json!({"openPath":path.to_string_lossy()}))
            }
            "openWeb" => {
                let path = resolve(root, relative)?;
                if !matches!(path.extension().and_then(|value| value.to_str()).unwrap_or("").to_ascii_lowercase().as_str(), "html" | "htm")
                    || !fs::metadata(&path).map_err(|_| "无法读取网页属性")?.is_file() {
                    return Err("仅可用浏览器打开所选目录内的HTML文件".into());
                }
                let url = url::Url::from_file_path(path).map_err(|_| "网页路径无效")?;
                Ok(json!({"openUrl":url.as_str(),"root":root.to_string_lossy()}))
            }
            "prepare" | "createFile" | "createFolder" | "copy" | "move" | "rename" | "delete" => operations::execute(root, request),
            _ => Err("不支持的文件浏览操作".into()),
        }
    }
}

#[tauri::command]
pub async fn local_file_browser(window: tauri::WebviewWindow, state: tauri::State<'_, LocalBrowserState>, request: Value) -> Result<Value, String> {
    if window.label() != "main" { return Err("仅主工作台可浏览本机文件".into()); }
    let browser = state.inner().clone();
    let task_request = request.clone();
    let result = tauri::async_runtime::spawn_blocking(move || browser.execute(&task_request)).await
        .map_err(|_| "文件浏览任务异常终止，请重试")??;
    if request["action"] == "openExternal" {
        let path = PathBuf::from(result["openPath"].as_str().ok_or("文档打开回执无效")?);
        crate::artifact_open::open_browser_document(path).await?;
        return Ok(json!({"opened":true}));
    }
    if request["action"] == "openWeb" {
        #[cfg(windows)]
        {
            let url = result["openUrl"].as_str().ok_or("网页打开回执无效")?;
            let root = PathBuf::from(result["root"].as_str().ok_or("网页授权回执无效")?);
            crate::browsers::open("default", url, None, &[root])?;
            return Ok(json!({"opened":true}));
        }
        #[cfg(not(windows))]
        return Err("请通过系统文件管理器用本机浏览器打开此网页".into());
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn listing_reports_file_bytes_without_reading_content_or_sizing_directories() {
        let directory = tempfile::tempdir().unwrap();
        fs::write(directory.path().join("empty-unknown"), "").unwrap();
        fs::write(directory.path().join("filled-unknown"), "中文").unwrap();
        fs::create_dir(directory.path().join("child")).unwrap();
        let root = directory.path().canonicalize().unwrap();
        let result = listing(&root, "").unwrap();
        let entries = result["entries"].as_array().unwrap();
        let find = |name: &str| entries.iter().find(|entry| entry["name"] == name).unwrap();
        assert_eq!(find("empty-unknown")["bytes"], 0);
        assert_eq!(find("filled-unknown")["bytes"], 6);
        assert!(find("child").get("bytes").is_none());
    }
    #[test]
    fn local_browser_grant_list_preview_and_boundaries() {
        let directory = tempfile::tempdir().unwrap(); fs::write(directory.path().join("demo.ts"),"const value = 1;\n").unwrap();
        fs::create_dir(directory.path().join("child")).unwrap();
        let browser = LocalBrowserState::default();
        assert!(browser.execute(&json!({"action":"list"})).is_err());
        let opened = browser.execute(&json!({"action":"open","root":directory.path()})).unwrap();
        let token = &opened["token"];
        assert_eq!(opened["entries"][0]["directory"],true);
        let read = |path: &str| browser.execute(&json!({"action":"readPage","token":token,"path":path}));
        assert_eq!(read("demo.ts").unwrap()["text"],"const value = 1;\n");
        let empty = browser.execute(&json!({"action":"list","token":token,"path":"child"})).unwrap();
        assert_eq!(empty["entries"], json!([])); assert_eq!(empty["omitted"], false);
        assert!(read("../secret").is_err()); assert!(read("missing").is_err());
        assert!(browser.execute(&json!({"action":"list","token":"stale"})).is_err());
        fs::write(directory.path().join("binary"),[0u8,1,2]).unwrap(); assert!(read("binary").is_err());
        fs::write(directory.path().join("large"), "a".repeat(2 * 1024 * 1024 + 1)).unwrap();
        let large = read("large").unwrap(); assert!(large["next"].as_u64().unwrap() > 0);
        assert_eq!(large["totalBytes"], 2 * 1024 * 1024 + 1);
        browser.execute(&json!({"action":"close","token":token})).unwrap(); assert!(read("demo.ts").is_err());
    }

    #[test]
    fn local_browser_limits_and_replaced_grant_are_explicit() {
        let directory = tempfile::tempdir().unwrap(); let second = tempfile::tempdir().unwrap();
        let browser = LocalBrowserState::default();
        assert!(browser.execute(&json!({"action":"open","root":"relative"})).is_err());
        assert!(browser.execute(&json!({"action":"open","root":directory.path().join("missing")})).is_err());
        fs::write(directory.path().join("image.png"),[137u8,80,78,71]).unwrap();
        fs::write(directory.path().join("invalid-utf8"),[255u8,254,255]).unwrap();
        fs::write(directory.path().join("lines.txt"),"line\n".repeat(crate::text_file_page::PAGE_LINES+1)).unwrap();
        assert!(browser.execute(&json!({"action":"open","root":directory.path().join("lines.txt")})).is_err());
        for index in 0..MAX_ENTRIES { fs::write(directory.path().join(format!("file-{index}")),"").unwrap(); }
        let grant = browser.execute(&json!({"action":"open","root":directory.path()})).unwrap(); let token = &grant["token"];
        assert_eq!(grant["omitted"],true); assert_eq!(grant["entries"].as_array().unwrap().len(),MAX_ENTRIES);
        let image = browser.execute(&json!({"action":"read","token":token,"path":"image.png"})).unwrap();
        assert!(image["content"].as_str().unwrap().starts_with("data:image/png;base64,"));
        let metadata = browser.execute(&json!({"action":"read","token":token,"path":"invalid-utf8"})).unwrap();
        assert_eq!(metadata["kind"], "text"); assert_eq!(metadata["content"], "");
        let text = browser.execute(&json!({"action":"readPage","token":token,"path":"lines.txt"})).unwrap();
        assert!(text["next"].is_u64()); assert_eq!(text["text"].as_str().unwrap().lines().count(),crate::text_file_page::PAGE_LINES);
        assert!(browser.execute(&json!({"action":"readPage","token":token,"path":"invalid-utf8"})).is_err());
        assert!(browser.execute(&json!({"action":"read","token":token,"path":"a\0b"})).is_err());
        assert!(browser.execute(&json!({"action":"write","token":token})).is_err());
        browser.execute(&json!({"action":"open","root":second.path()})).unwrap();
        assert!(browser.execute(&json!({"action":"read","token":token,"path":"image.png"})).is_err());
    }

    #[test]
    fn office_preview_is_metadata_only_and_external_open_stays_within_grant() {
        let root = tempfile::tempdir().unwrap();
        let browser = LocalBrowserState::default();
        for extension in ["docx", "xlsx", "pptx", "pdf", "doc", "rtf"] {
            fs::write(root.path().join(format!("sample.{extension}")), [0u8, 255, 1, 2]).unwrap();
        }
        fs::write(root.path().join("run.exe"), [0u8, 1]).unwrap();
        fs::create_dir(root.path().join("folder.docx")).unwrap();
        let grant = browser.execute(&json!({"action":"open","root":root.path()})).unwrap();
        let token = &grant["token"];
        for extension in ["docx", "xlsx", "pptx", "pdf", "doc", "rtf"] {
            let path = format!("sample.{extension}");
            let value = browser.execute(&json!({"action":"read","token":token,"path":path})).unwrap();
            assert_eq!(value["kind"], "document"); assert_eq!(value["content"], "");
            assert!(browser.execute(&json!({"action":"openExternal","token":token,"path":path})).unwrap()["openPath"].as_str().unwrap().ends_with(&path));
        }
        for path in ["run.exe", "folder.docx", "../sample.docx"] {
            assert!(browser.execute(&json!({"action":"openExternal","token":token,"path":path})).is_err());
        }
        assert!(browser.execute(&json!({"action":"openExternal","token":"stale","path":"sample.docx"})).is_err());
        assert!(browser.execute(&json!({"action":"read","token":token,"path":"folder.docx"})).is_err());
    }

    #[test]
    fn html_browser_open_requires_current_directory_grant_and_regular_html() {
        let root = tempfile::tempdir().unwrap();
        let browser = LocalBrowserState::default();
        fs::write(root.path().join("page 空格.HTML"), "<h1>本机</h1>").unwrap();
        fs::write(root.path().join("code.js"), "").unwrap();
        fs::create_dir(root.path().join("folder.html")).unwrap();
        let grant = browser.execute(&json!({"action":"open","root":root.path()})).unwrap();
        let token = &grant["token"];
        let value = browser.execute(&json!({"action":"openWeb","token":token,"path":"page 空格.HTML"})).unwrap();
        let url = url::Url::parse(value["openUrl"].as_str().unwrap()).unwrap();
        assert_eq!(url.scheme(), "file");
        assert!(url.to_file_path().unwrap().ends_with("page 空格.HTML"));
        for path in ["code.js", "folder.html", "../page 空格.HTML", "missing.html"] {
            assert!(browser.execute(&json!({"action":"openWeb","token":token,"path":path})).is_err());
        }
        assert!(browser.execute(&json!({"action":"openWeb","token":"old","path":"page 空格.HTML"})).is_err());
        browser.execute(&json!({"action":"close","token":token})).unwrap();
        assert!(browser.execute(&json!({"action":"openWeb","token":token,"path":"page 空格.HTML"})).is_err());
    }

    #[cfg(windows)]
    #[test]
    fn local_browser_mutations_require_current_grant_and_return_reference_paths() {
        let root = tempfile::tempdir().unwrap(); let browser = LocalBrowserState::default();
        let opened = browser.execute(&json!({"action":"open","root":root.path()})).unwrap();
        let token = &opened["token"];
        assert!(browser.execute(&json!({"action":"createFile","token":"old","target":"new.ts"})).is_err());
        browser.execute(&json!({"action":"createFile","token":token,"target":"new.ts"})).unwrap();
        let reference = browser.execute(&json!({"action":"reference","token":token,"path":"new.ts"})).unwrap();
        assert!(reference["path"].as_str().unwrap().ends_with("new.ts"));
        let before = browser.execute(&json!({"action":"prepare","token":token,"path":"new.ts"})).unwrap();
        browser.execute(&json!({"action":"delete","token":token,"path":"new.ts","fingerprint":before["fingerprint"]})).unwrap();
        assert!(!root.path().join("new.ts").exists());
        browser.execute(&json!({"action":"close","token":token})).unwrap();
        assert!(browser.execute(&json!({"action":"reference","token":token,"path":"new.ts"})).is_err());
    }
}
