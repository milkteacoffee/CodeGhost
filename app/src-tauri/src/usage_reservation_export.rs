use serde_json::Value;

fn fields(value: &Value, expected: &[&str]) -> bool {
    value.as_object().is_some_and(|object| object.len() == expected.len() && object.keys().all(|key| expected.contains(&key.as_str())))
}
fn amount(value: &Value) -> bool { value.as_f64().is_some_and(|number| number.is_finite() && (0.0..=9_007_199_254_740_991.0).contains(&number)) }
fn count(value: &Value) -> bool { value.as_u64().is_some_and(|number| number <= 9_007_199_254_740_991) }
fn identity(value: &Value) -> bool { value.as_u64().is_some_and(|number| (1..=16384).contains(&number)) }
fn array(value: &Value, limit: usize, validate: impl Fn(&Value) -> bool) -> bool { value.as_array().is_some_and(|rows| rows.len() <= limit && rows.iter().all(validate)) }

fn valid_audits(row: &Value) -> bool {
    let Some(audits) = row["audits"].as_array() else { return false };
    if audits.len() > 64 { return false; }
    let mut last = 0;
    for (index, audit) in audits.iter().enumerate() {
        if audit["audit"].as_u64() != Some(index as u64 + 1) || !count(&audit["at"]) || !amount(&audit["cost"]) {
            return false;
        }
        if last == 0 && fields(audit, &["audit", "at", "cost"]) { continue; }
        if !fields(audit, &["audit", "at", "cost", "kind", "sequence", "previousCost", "recordedCost"])
            || !count(&audit["sequence"]) || !amount(&audit["previousCost"]) || !amount(&audit["recordedCost"]) {
            return false;
        }
        let sequence = audit["sequence"].as_u64().unwrap_or(0);
        if sequence <= last { return false; }
        match audit["kind"].as_str() {
            Some("bill") if audit["cost"].as_f64() >= audit["recordedCost"].as_f64() => {}
            Some("refund") if audit["cost"].as_f64() < audit["previousCost"].as_f64() => {}
            _ => return false,
        }
        last = sequence;
    }
    last == 0 || row["status"] != "reconciled"
        || audits.last().is_some_and(|audit| audit["cost"].as_f64() == row["cost"].as_f64())
}

pub(super) fn valid_report(report: &Value) -> bool {
    fields(report, &["version", "identityMode", "budgetBasis", "requests", "tasks", "history"])
        && report["version"] == 1 && report["identityMode"] == "report-local-anonymous"
        && report["budgetBasis"] == "local-estimated-reservation-not-provider-billing-cap"
        && array(&report["requests"], 16384, |row| {
            fields(row, &["request", "task", "provider", "model", "day", "createdAt", "updatedAt", "reserved", "cost", "status", "maxOutputTokens", "pricing", "audits"])
                && ["request", "provider", "model"].iter().all(|key| identity(&row[*key])) && (row["task"].is_null() || identity(&row["task"]))
                && row["day"].as_str().is_some_and(super::valid_day)
                && count(&row["createdAt"]) && count(&row["updatedAt"]) && row["updatedAt"].as_u64() >= row["createdAt"].as_u64()
                && amount(&row["reserved"]) && amount(&row["cost"])
                && row["status"].as_str().is_some_and(|status| ["reserved", "sent", "settled", "uncertain", "reconciled", "released"].contains(&status))
                && row["maxOutputTokens"].as_u64().is_some_and(|number| (1..=1000000).contains(&number))
                && row["pricing"].as_object().is_some_and(|pricing| {
                    let request = row["pricing"]["billingMode"] == "request";
                    pricing.iter().all(|(key, value)| match key.as_str() {
                        "billingMode" => request || value == "tokens",
                        "requestPrice" => request && amount(value),
                        "inputPerMillion" | "outputPerMillion" | "cacheWritePerMillion" | "cacheReadPerMillion" => amount(value),
                        "multiplier" => amount(value) && value.as_f64() > Some(0.0),
                        _ => false,
                    }) && if request { pricing.contains_key("requestPrice") }
                    else { pricing.contains_key("inputPerMillion") && pricing.contains_key("outputPerMillion") }
                })
                && valid_audits(row)
        })
        && array(&report["tasks"], 16384, |task| fields(task, &["task", "limit"]) && identity(&task["task"]) && amount(&task["limit"]))
        && array(&report["history"], 16384, |audit| fields(audit, &["audit", "day", "units", "addedCost", "at"])
            && identity(&audit["audit"]) && audit["day"].as_str().is_some_and(super::valid_day) && count(&audit["units"]) && amount(&audit["addedCost"]) && count(&audit["at"]))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn anonymous_reservations_export_without_relaxing_free_text_guard() {
        let report = serde_json::json!({"version":1,"identityMode":"report-local-anonymous",
            "budgetBasis":"local-estimated-reservation-not-provider-billing-cap","tasks":[{"task":1,"limit":2}],"history":[],
            "requests":[{"request":1,"task":1,"provider":1,"model":1,"day":"2026-10-29","createdAt":1,"updatedAt":2,"reserved":0.5,"cost":0.2,
                "status":"reconciled","maxOutputTokens":4096,"pricing":{"inputPerMillion":2,"outputPerMillion":3},"audits":[{"audit":1,"at":2,"cost":0.2}]}]});
        assert!(valid_report(&report));
        for field in ["prompt", "reference", "providerId", "apiKey"] {
            let mut injected = report.clone();
            injected["requests"][0][field] = "sensitive-fixture".into();
            assert!(!valid_report(&injected));
        }
        let mut injected = report.clone();
        injected["requests"][0]["provider"] = "sensitive-fixture".into();
        assert!(!valid_report(&injected));
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("reservations.json");
        let mut revised = report.clone();
        revised["requests"][0]["pricing"] = serde_json::json!({"billingMode":"request","requestPrice":1});
        revised["requests"][0]["audits"] = serde_json::json!([
            {"audit":1,"at":1,"cost":1},
            {"audit":2,"at":2,"cost":1,"kind":"bill","sequence":2,"previousCost":1,"recordedCost":1},
            {"audit":3,"at":2,"cost":0.2,"kind":"refund","sequence":3,"previousCost":1,"recordedCost":1}
        ]);
        super::super::write_report(&directory.path().join("refund.json"), &revised.to_string()).unwrap();
        for (key, value) in [("reference", Value::from("private")), ("kind", Value::from("other")),
            ("sequence", 2.into()), ("previousCost", 0.into()), ("cost", 0.1.into())] {
            let mut bad = revised.clone();
            bad["requests"][0]["audits"][2][key] = value;
            assert!(!valid_report(&bad));
        }
        revised["requests"][0]["pricing"]["billingMode"] = "private".into();
        assert!(!valid_report(&revised));
        super::super::write_report(&path, &report.to_string()).unwrap();
        assert!(super::super::write_report(&path, &report.to_string()).is_err());
    }
}
