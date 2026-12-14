use std::{fs::OpenOptions, io::Write, path::Path};
#[path = "usage_reservation_export.rs"]
mod reservations;

fn valid_day(day: &str) -> bool {
    let bytes = day.as_bytes();
    if bytes.len() != 10 || bytes[4] != b'-' || bytes[7] != b'-'
        || bytes.iter().enumerate().any(|(i, c)| i != 4 && i != 7 && !c.is_ascii_digit()) { return false; }
    let year = day[..4].parse::<u32>().unwrap();
    let month = day[5..7].parse::<usize>().unwrap();
    let date = day[8..].parse::<u32>().unwrap();
    if !(1..=12).contains(&month) { return false; }
    let leap = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
    let lengths = [31, if leap { 29 } else { 28 }, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    date >= 1 && date <= lengths[month - 1]
}

fn valid_report(report: &serde_json::Value) -> bool {
    let Some(object) = report.as_object() else { return false };
    let allowed = ["days", "expiredRequests", "omittedRequests", "identityMode", "rows"];
    let count = |value: &serde_json::Value| value.as_u64().is_some_and(|n| n <= 9_007_199_254_740_991);
    if object.len() != allowed.len() || object.keys().any(|key| !allowed.contains(&key.as_str()))
        || !report["days"].as_u64().is_some_and(|n| (1..=60).contains(&n))
        || !count(&report["expiredRequests"]) || !count(&report["omittedRequests"])
        || report["identityMode"] != "report-local-anonymous" { return false; }
    let Some(rows) = report["rows"].as_array() else { return false };
    let fields = ["day", "purpose", "provider", "model", "session", "requests", "failures", "cancelledRequests", "inputTokens", "outputTokens", "cost", "unpricedRequests", "estimatedRequests"];
    rows.len() <= 4096 && rows.iter().all(|row| {
        let Some(object) = row.as_object() else { return false };
        let optional=["modelType","usdCost","failureRetryCost","failureRetryUnknownRequests","retryRequests"];
        if !fields.iter().all(|key|object.contains_key(*key)) || object.keys().any(|key| !fields.contains(&key.as_str())&&!optional.contains(&key.as_str())) { return false; }
        if object.get("modelType").is_some_and(|v|!v.as_str().is_some_and(|s|["text","image","video","audio-speech","audio-sfx","audio-transcription"].contains(&s)))
            || ["usdCost","failureRetryCost"].iter().any(|k|object.get(*k).is_some_and(|v|!v.as_f64().is_some_and(|n|n.is_finite()&&n>=0.0)))
            || ["failureRetryUnknownRequests","retryRequests"].iter().any(|k|object.get(*k).is_some_and(|v|!count(v)||v.as_u64()>row["requests"].as_u64())) {return false;}
        let Some(day) = row["day"].as_str() else { return false };
        let date_ok = valid_day(day);
        let purpose_ok = row["purpose"].as_str().is_some_and(|p| ["development", "planning", "compaction", "memory", "subagent", "review", "generation", "probe", "chat", "enhancement"].contains(&p));
        let counters_ok = ["requests", "failures", "cancelledRequests", "inputTokens", "outputTokens", "unpricedRequests", "estimatedRequests"].iter().all(|key| count(&row[*key]));
        let identities_ok = ["provider", "model"].iter().all(|key| row[*key].as_u64().is_some_and(|n| (1..=4096).contains(&n)))
            && (row["session"].is_null() || row["session"].as_u64().is_some_and(|n| (1..=4096).contains(&n)));
        if !date_ok || !purpose_ok || !counters_ok || !identities_ok || !row["cost"].as_f64().is_some_and(|n| n.is_finite() && n >= 0.0) { return false; }
        let successes = row["requests"].as_u64().unwrap().checked_sub(row["failures"].as_u64().unwrap() + row["cancelledRequests"].as_u64().unwrap());
        successes.is_some_and(|successes| {
            // 媒体请求已发送后失败/取消仍可能计费，未知金额不能表示为已知免费。
            let limit = if row["purpose"]=="generation"||object.contains_key("failureRetryUnknownRequests") {
                row["requests"].as_u64().unwrap()
            } else {successes};
            row["unpricedRequests"].as_u64().unwrap() <= limit && row["estimatedRequests"].as_u64().unwrap() <= limit
        })
    })
}

const CSV_HEADER: &str = "recordType,day,purpose,provider,model,session,requests,failures,cancelledRequests,inputTokens,outputTokens,cost,unpricedRequests,estimatedRequests,days,expiredRequests,omittedRequests,identityMode";
const CURRENT_CSV_HEADER: &str = "recordType,day,purpose,provider,model,modelType,session,requests,failures,cancelledRequests,inputTokens,outputTokens,cost,usdCost,unpricedRequests,estimatedRequests,failureRetryCost,failureRetryUnknownRequests,retryRequests,days,expiredRequests,omittedRequests,identityMode";

fn valid_csv(content: &str) -> bool {
    let mut lines = content.lines();
    let Some(header)=lines.next() else{return false};
    if header!=CSV_HEADER&&header!=CURRENT_CSV_HEADER{return false;}
    let keys:Vec<&str>=header.split(',').collect();let meta=keys.len()-4;
    let Some(summary) = lines.next() else { return false };
    let metadata: Vec<&str> = summary.split(',').collect();
    if metadata.len() != keys.len() || metadata[0] != "summary" || metadata[1..meta].iter().any(|value| !value.is_empty()) { return false; }
    let number = |text: &str| serde_json::from_str::<serde_json::Value>(text).ok().filter(|value| value.is_number());
    let (Some(days), Some(expired), Some(omitted)) = (number(metadata[meta]), number(metadata[meta+1]), number(metadata[meta+2])) else { return false };
    let mut rows = Vec::new();
    for line in lines {
        if rows.len() >= 4096 { return false; }
        let cells: Vec<&str> = line.split(',').collect();
        if cells.len() != keys.len() || cells[0] != "usage" || cells[meta..] != metadata[meta..] { return false; }
        let mut row = serde_json::Map::new();
        for index in 1..meta {
            if cells[index].is_empty()&&["modelType","usdCost"].contains(&keys[index]){continue;}
            let value = if ["day","purpose","modelType"].contains(&keys[index]) { serde_json::Value::String(cells[index].into()) }
                else if keys[index]=="session" && cells[index].is_empty() { serde_json::Value::Null }
                else { let Some(value) = number(cells[index]) else { return false }; value };
            row.insert(keys[index].into(), value);
        }
        rows.push(serde_json::Value::Object(row));
    }
    valid_report(&serde_json::json!({"days": days, "expiredRequests": expired, "omittedRequests": omitted,
        "identityMode": metadata[meta+3], "rows": rows}))
}

fn write_report(path: &Path, content: &str) -> Result<(), String> {
    if !path.is_absolute() || content.len() > 8 * 1024 * 1024 || content.is_empty() {
        return Err("导出路径必须为绝对路径，内容须为 1 字节至 8 MiB".into());
    }
    let extension = path.extension().and_then(|value| value.to_str()).unwrap_or("");
    match extension.to_ascii_lowercase().as_str() {
        "json" => {
            let report: serde_json::Value = serde_json::from_str(content).map_err(|_| "用量报告 JSON 无效")?;
            if !valid_report(&report) && !reservations::valid_report(&report) {
                return Err("不是匿名用量报告".into());
            }
        }
        "csv" if valid_csv(content) => {}
        _ => return Err("仅允许 JSON 或 CSV 用量报告".into()),
    }
    // create_new 同时防止覆盖已有文件与跟随已有目标符号链接。
    let mut file = OpenOptions::new().write(true).create_new(true).open(path)
        .map_err(|_| "无法创建导出文件；文件已存在时请另选名称")?;
    file.write_all(content.as_bytes()).and_then(|_| file.sync_all())
        .map_err(|_| "导出写入失败，目标可能含不完整内容，请另选名称重试".into())
}

#[tauri::command]
pub fn export_usage_report(path: String, content: String) -> Result<(), String> {
    write_report(Path::new(&path), &content)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn current_failure_usage_fields_and_csv_export_keep_unknown_costs() {
        let row=serde_json::json!({"day":"2026-11-26","purpose":"chat","provider":1,"model":1,"modelType":"text","session":null,
            "requests":1,"failures":1,"cancelledRequests":0,"inputTokens":10,"outputTokens":2,"cost":0.01,"unpricedRequests":1,"estimatedRequests":0,
            "failureRetryCost":0.01,"failureRetryUnknownRequests":1,"retryRequests":1});
        assert!(valid_report(&serde_json::json!({"days":7,"expiredRequests":0,"omittedRequests":0,"identityMode":"report-local-anonymous","rows":[row]})));
        let summary=format!("summary,{},7,0,0,report-local-anonymous",vec!["";18].join(","));
        let csv=format!("{CURRENT_CSV_HEADER}\n{summary}\nusage,2026-11-26,chat,1,1,text,,1,1,0,10,2,0.01,,1,0,0.01,1,1,7,0,0,report-local-anonymous\n");
        assert!(valid_csv(&csv));assert!(!valid_csv(&csv.replace(",text,",",=injected,")));
    }
    #[test]
    fn csv_uses_report_validation_and_rejects_injected_cells() {
        let summary = format!("summary,{},7,0,0,report-local-anonymous", vec![""; 13].join(","));
        let row = "usage,2026-09-22,chat,1,1,,1,0,0,10,2,0,1,0,7,0,0,report-local-anonymous";
        let csv = format!("{CSV_HEADER}\r\n{summary}\r\n{row}\r\n");
        assert!(valid_csv(&csv));
        assert!(valid_csv(&format!("{CSV_HEADER}\n{summary}\n")));
        for bad in [csv.replace(",chat,", ",=HYPERLINK(secret),"), csv.replace("2026-09-22", "2026-02-30"),
            csv.replace(",10,2,", ",-10,2,"), format!("{csv}secret\n"), csv.replace(",1,0,0,10", ",1,2,0,10")] {
            assert!(!valid_csv(&bad));
        }
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("usage.csv");
        write_report(&path, &csv).unwrap();
        assert_eq!(std::fs::read_to_string(path).unwrap(), csv);
    }
    #[test]
    fn failed_media_requests_keep_unknown_pricing_without_relaxing_other_counts() {
        let mut report = serde_json::json!({"days":7,"expiredRequests":0,"omittedRequests":0,
            "identityMode":"report-local-anonymous","rows":[{"day":"2026-09-22","purpose":"generation",
            "provider":1,"model":1,"session":null,"requests":2,"failures":1,"cancelledRequests":1,
            "inputTokens":0,"outputTokens":0,"cost":0,"unpricedRequests":2,"estimatedRequests":2}]});
        assert!(valid_report(&report));
        report["rows"][0]["unpricedRequests"] = 3.into();
        assert!(!valid_report(&report));
        report["rows"][0]["unpricedRequests"] = 2.into();
        report["rows"][0]["purpose"] = "development".into();
        assert!(!valid_report(&report));
        report["rows"][0]["purpose"] = "generation".into();
        report["rows"][0]["failures"] = 2.into();
        assert!(!valid_report(&report));
    }

    #[test]
    fn usage_export_requires_new_bounded_report_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("usage.json");
        let report = r#"{"days":7,"expiredRequests":0,"omittedRequests":0,"identityMode":"report-local-anonymous","rows":[]}"#;
        write_report(&path, report).unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), report);
        assert!(write_report(&path, report).is_err());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), report);
        assert!(write_report(Path::new("relative.json"), report).is_err());
        assert!(write_report(&dir.path().join("usage.exe"), report).is_err());
        assert!(write_report(&dir.path().join("bad.json"), "{}").is_err());
        assert!(write_report(&dir.path().join("big.json"), &"x".repeat(8 * 1024 * 1024 + 1)).is_err());
        let mut invalid: serde_json::Value = serde_json::from_str(report).unwrap();
        invalid["prompt"] = "secret".into();
        assert!(!valid_report(&invalid));
        invalid.as_object_mut().unwrap().remove("prompt");
        invalid["rows"] = serde_json::json!([{"provider":"secret-key"}]);
        assert!(!valid_report(&invalid));
    }

    #[test]
    fn prompt_enhancement_is_a_separate_export_purpose() {
        let mut report = serde_json::json!({"days":7,"expiredRequests":0,"omittedRequests":0,
            "identityMode":"report-local-anonymous","rows":[{"day":"2026-12-07","purpose":"enhancement",
            "provider":1,"model":1,"session":null,"requests":1,"failures":0,"cancelledRequests":0,
            "inputTokens":120,"outputTokens":20,"cost":0,"unpricedRequests":1,"estimatedRequests":0}]});
        assert!(valid_report(&report));
        report["rows"][0]["purpose"] = "enhancement-invalid".into();
        assert!(!valid_report(&report));
    }
}
