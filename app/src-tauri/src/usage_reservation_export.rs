use serde_json::Value;

fn fields(value: &Value, expected: &[&str]) -> bool {
    value.as_object().is_some_and(|object| object.len() == expected.len() && object.keys().all(|key| expected.contains(&key.as_str())))
}
fn amount(value: &Value) -> bool { value.as_f64().is_some_and(|number| number.is_finite() && (0.0..=9_007_199_254_740_991.0).contains(&number)) }
fn count(value: &Value) -> bool { value.as_u64().is_some_and(|number| number <= 9_007_199_254_740_991) }
fn identity(value: &Value) -> bool { value.as_u64().is_some_and(|number| (1..=16384).contains(&number)) }
fn array(value: &Value, limit: usize, validate: impl Fn(&Value) -> bool) -> bool { value.as_array().is_some_and(|rows| rows.len() <= limit && rows.iter().all(validate)) }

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
                    pricing.keys().all(|key| ["inputPerMillion", "outputPerMillion", "cacheWritePerMillion", "cacheReadPerMillion", "multiplier"].contains(&key.as_str()))
                        && amount(&row["pricing"]["inputPerMillion"]) && amount(&row["pricing"]["outputPerMillion"])
                        && pricing.values().all(amount) && pricing.get("multiplier").is_none_or(|value| value.as_f64().is_some_and(|number| number > 0.0))
                })
                && array(&row["audits"], 64, |audit| fields(audit, &["audit", "at", "cost"]) && identity(&audit["audit"]) && count(&audit["at"]) && amount(&audit["cost"]))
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
        super::super::write_report(&path, &report.to_string()).unwrap();
        assert!(super::super::write_report(&path, &report.to_string()).is_err());
    }
}
