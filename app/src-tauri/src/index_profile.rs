use std::{collections::BTreeMap, time::Instant};

pub struct IndexProfile {
    last: Instant,
    stages: BTreeMap<&'static str, f64>,
}

impl Default for IndexProfile {
    fn default() -> Self {
        Self { last: Instant::now(), stages: BTreeMap::new() }
    }
}

impl IndexProfile {
    pub fn record(&mut self, stage: &'static str) {
        let now = Instant::now();
        *self.stages.entry(stage).or_default() += now.duration_since(self.last).as_secs_f64() * 1000.0;
        self.last = now;
    }

    pub fn report(&self, files: usize, changed: usize, watch: (u64, u64, bool)) {
        if std::env::var_os("CODEGHOST_INDEX_PROFILE").is_some() {
            eprintln!("INDEX_PROFILE {}", serde_json::json!({"stagesMs": self.stages,
                "files": files, "changed": changed, "watchStart": watch.0,
                "watchEnd": watch.1, "watchFailed": watch.2}));
        }
    }
}
