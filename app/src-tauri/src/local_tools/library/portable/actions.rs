use super::{export, format, import, native, quarantine::Quarantine, review, view, Action, Data};
use super::super::catalog::Catalog;
use crate::local_tools::{contract::{hash, MAX_FILE_BYTES}, files, session::Operation};
use std::path::Path;
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::DialogExt;

pub(super) fn execute(app: &AppHandle, catalog: &Catalog<'_>, data: &mut Data, action: Action, operation: &mut Operation) -> Result<(), String> {
    match action {
        Action::Snapshot => operation.finish(),
        Action::Discard => { data.imported = None; data.view = super::View { mode: data.view.mode.clone(), ..Default::default() }; operation.finish() }
        Action::Destination => destination(app, data, operation),
        Action::PreviewExport { license, case_ids, confirmed } => {
            if !confirmed { return Err("请确认审阅规则/标签/原因及逐项样本保存范围，不等于自动脱敏".into()); }
            let entry = data.export_entry.as_ref().ok_or("不是导出窗口")?;
            if data.export_revision.as_deref() != Some(&catalog.current_revision()?) { return Err("导出来源索引已变化，请重新打开".into()); }
            let package = export::prepare(catalog, entry, &license, &case_ids, &|| operation.check())?;
            operation.finish()?; data.view.review = Some(review(package)?); Ok(())
        }
        Action::Export { review_id, confirmed } => {
            let current = view(catalog, data)?; let review = current.review.as_ref().ok_or("缺少导出审阅")?;
            if !confirmed || review.id != review_id || data.export_revision.as_deref() != Some(&catalog.current_revision()?) { return Err("导出内容/目录未确认或已变化".into()); }
            let entry = data.export_entry.as_ref().ok_or("不是导出窗口")?;
            let included: Vec<_> = review.package.cases.iter().filter(|case| format::references(case).iter().all(|source|
                review.package.blobs.iter().any(|blob| blob.sha256 == source.sha256 && blob.content.is_some()))).map(|case| case.id.clone()).collect();
            if export::prepare(catalog, entry, &review.package.license, &included, &|| operation.check())? != review.package { return Err("导出来源或获准内容已变化".into()); }
            let destination = data.view.destination.as_ref().ok_or("先选择新空导出目录")?;
            let _lease = crate::local_tools::NativeLease::acquire(app, &destination.path)?;
            let root = files::output_root(destination)?; files::select_output(Path::new(&destination.path))?;
            data.view.artifacts = export::write(&root, &review.package, operation)?; data.view.completed = true;
            data.view.notice = Some("开放包与已知静态源码已保存；未上传、未执行、未请求模型。".into()); Ok(())
        }
        Action::Pick { confirmed } => pick(app, catalog, data, confirmed, operation),
        Action::Bind { sha256, confirmed } => bind(app, data, &sha256, confirmed, operation),
        Action::CopyIdentity { tool_id, name } => {
            let imported = data.imported.as_mut().ok_or("先隔离选择开放包")?; imported.invalidate();
            let contract = native::local_contract(&imported.package, &tool_id, &name)?;
            operation.finish()?; imported.contract = contract;
            data.view.notice = Some(format!("已保存新副本标识 {}；仅重命名，不改变规则/期望。", tool_id)); Ok(())
        }
        Action::Verify => {
            if data.trials >= 3 { return Err("本窗口已完成 3 次回归；请审阅原因后重新打开，不自动重试".into()); }
            let imported = data.imported.as_mut().ok_or("先隔离选择开放包")?;
            if imported.catalog_revision != catalog.current_revision()? { imported.invalidate(); return Err("索引已变化，请丢弃并重新导入".into()); }
            if !catalog.versions(&imported.contract.tool_id)?.is_empty() { imported.invalidate(); return Err("标识已存在，请明确选择新副本标识，不自动合并".into()); }
            data.trials += 1; imported.verify(data.view.destination.as_ref().ok_or("先选择新空资产目录")?, operation)
        }
        Action::Activate { verification_id, confirmed } => {
            let imported = data.imported.as_ref().ok_or("先完成本机绑定与回归")?;
            let destination = data.view.destination.as_ref().ok_or("缺少本机目录授权")?;
            let _lease = crate::local_tools::NativeLease::acquire(app, &destination.path)?;
            let (entry, artifacts) = import::commit(catalog, import::Commit { import: imported, destination, verification_id: &verification_id, confirmed }, operation)?;
            data.view.artifacts = artifacts; data.view.completed = true;
            data.view.notice = Some(format!("新副本 {} v{} 已本机重验并登记；原包、原工具和历史成果未修改。", entry.tool_id, entry.version));
            data.imported = None; Ok(())
        }
    }
}
fn destination(app: &AppHandle, data: &mut Data, operation: &mut Operation) -> Result<(), String> {
    if let Some(imported) = &mut data.imported { imported.invalidate(); }
    let selected = app.dialog().file().set_title("选择本次新的空目录：只创建文件，不覆盖旧工具").blocking_pick_folder(); operation.restart_clock();
    if let Some(selected) = selected { data.view.destination = Some(files::select_output(&selected.into_path().map_err(|_| "请选择本机固定盘目录")?)?); }
    operation.finish()
}
fn pick(app: &AppHandle, catalog: &Catalog<'_>, data: &mut Data, confirmed: bool, operation: &mut Operation) -> Result<(), String> {
    if data.view.mode != "import" || !confirmed { return Err("请先确认只读取/隔离开放包，不执行、不联网，样本保存在本机".into()); }
    data.imported = None; data.view.review = None; data.view.proofs.clear(); data.view.verification_id = None;
    let selected = app.dialog().file().set_title("选择公开 .cgtool.json：先隔离核验，不导入任何可执行代码").add_filter("开放工具 JSON", &["json"]).blocking_pick_file(); operation.restart_clock();
    let Some(selected) = selected else { return operation.finish(); };
    let loaded = files::load(&selected.into_path().map_err(|_| "请选择本机文件")?, super::types::MAX_PACKAGE)?;
    let quarantine = Quarantine::create(&app.path().app_local_data_dir().map_err(|_| "隔离存储不可用")?, &loaded.bytes)?;
    let package = format::parse(&loaded.bytes)?; let contract = native::local_contract(&package, &format!("{}-copy", package.contract.tool_id.chars().take(43).collect::<String>()), &package.contract.name)?;
    let revision = catalog.current_revision()?; operation.finish()?;
    data.view.review = Some(review(package.clone())?);
    data.view.notice = Some(format!("已隔离核验；建议新副本标识 {}。未使用旧机授权或通过状态。", contract.tool_id));
    data.imported = Some(import::Import { package, package_sha256: hash(&loaded.bytes), quarantine, bindings: Default::default(), contract,
        catalog_revision: revision, proofs: vec![], verification_id: None }); data.trials = 0; Ok(())
}
fn bind(app: &AppHandle, data: &mut Data, sha256: &str, confirmed: bool, operation: &mut Operation) -> Result<(), String> {
    let imported = data.imported.as_mut().ok_or("先隔离选择开放包")?; imported.invalidate();
    let blob = imported.package.blobs.iter().find(|blob| blob.sha256 == sha256 && blob.content.is_none()).ok_or("未找到待重绑内容")?;
    if !confirmed { return Err("重绑需单独确认本机文件的只读访问与保存新副本".into()); }
    let selected = app.dialog().file().set_title("本机重绑：须与所列独立内容散列/大小完全一致，不改期望").add_filter("CSV", &["csv"]).blocking_pick_file(); operation.restart_clock();
    if let Some(selected) = selected {
        let loaded = files::load(&selected.into_path().map_err(|_| "请选择本机文件")?, MAX_FILE_BYTES)?;
        if loaded.source.sha256 != blob.sha256 || loaded.source.bytes != blob.bytes { return Err("所选内容不匹配；不会改写旧独立预期".into()); }
        operation.finish()?; imported.bindings.insert(sha256.into(), loaded.source.clone()); return Ok(());
    }
    operation.finish()
}
