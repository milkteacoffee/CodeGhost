use super::{bundle, candidate, types::*};
use super::super::{assets, catalog::Catalog};
use crate::local_tools::{contract::*, files, session::Operation};
use std::path::Path;

pub fn review(catalog: &Catalog<'_>, data: &mut Data, id: &str, operation: &mut Operation) -> Result<(), String> {
    data.purge_review = None;
    candidate::current(catalog, data)?;
    let target = catalog.assert_inactive(id)?;
    if target.version < 2 || !target.manifest.name.ends_with(".version.json") || target.tool_id != data.baseline.tool_id { return Err("仅可删除同工具的非活动 W 版本自产样本，不删除首版、导入版本或原始文件".into()); }
    let validated = bundle::registered(&target, &|| operation.check())?;
    let mut sources = Vec::new();
    for artifact in validated.version.artifacts.iter().filter(|item| item.path.ends_with(".csv")) {
        let loaded = files::load(Path::new(&artifact.path), MAX_OUTPUT_BYTES)?;
        if loaded.source.sha256 != artifact.sha256 || loaded.source.bytes != artifact.bytes { return Err("样本副本身份变化".into()); }
        sources.push(loaded.source);
    }
    if sources.is_empty() { return Err("没有可删除的自产样本".into()); }
    let warning = "只删除下列自产 CSV 样本、历史预期和回归输出副本，不删除用户原文件。该历史版本将无法重验、切换或运行；登记、规则、修改说明和散列仍保留，不等于抹除所有业务痕迹。部分删除不会假称成功。".to_string();
    let id = hash(&json_bytes(&(&target, &data.catalog_revision, &sources, &warning))?);
    operation.finish()?;
    data.purge_review = Some(PurgeReview { id, target_id: target.id, catalog_revision: data.catalog_revision.clone(), sources, warning }); Ok(())
}
pub fn purge(catalog: &Catalog<'_>, data: &mut Data, id: &str, confirmed: bool, operation: &mut Operation) -> Result<(), String> {
    if !confirmed { return Err("物理删除需单独确认精确文件清单及失去重验能力的后果".into()); }
    candidate::current(catalog, data)?;
    let review = data.purge_review.clone().filter(|review| review.id == id).ok_or("删除审阅不存在或已失效")?;
    let target = catalog.assert_inactive(&review.target_id)?;
    {
        let validated = assets::registered(&target, &|| operation.check())?;
        let _pins = &validated;
        for source in &review.sources {
            if files::load(Path::new(&source.path), MAX_OUTPUT_BYTES)?.source != *source { return Err("删除副本身份已变化".into()); }
        }
    }
    let notice = operation.commit(|| {
        catalog.audit(&target, &review.catalog_revision, "purgeStarted", &format!("授权 {}；{} 个自产 CSV 副本；删除开始记录不代表完成", review.id, review.sources.len()))?;
        let mut deleted = 0; let mut failure = None;
        for source in &review.sources {
            match files::delete_verified(source) { Ok(()) => deleted += 1, Err(error) => { failure = Some(error); break; } }
        }
        let notice = format!("已删除 {deleted}/{} 个副本。{} 原始文件未删除；该历史版本不可重验。", review.sources.len(), failure.as_deref().unwrap_or("本次清单删除完成。"));
        if let Err(error) = catalog.audit(&target, &catalog.current_revision()?, if failure.is_some() { "purgePartial" } else { "purgeFinished" }, &notice) {
            return Ok(format!("{notice} 最终审计写入失败：{error}；请按删除开始审计检查实际文件，不要重放。"));
        }
        Ok(notice)
    })?;
    data.catalog_revision = catalog.current_revision()?; data.invalidate(); data.notice = Some(notice); Ok(())
}
