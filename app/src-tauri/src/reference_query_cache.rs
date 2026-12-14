use crate::code_index_types::ReferenceInfo;

const MAX_ENTRIES: usize = 32;
const MAX_BYTES: usize = 2 * 1024 * 1024;
const MAX_ENTRY_BYTES: usize = 256 * 1024;

struct Entry {
    key: String,
    items: Vec<ReferenceInfo>,
    total: usize,
    bytes: usize,
}

#[derive(Default)]
pub(super) struct ReferenceQueryCache {
    entries: Vec<Entry>,
    bytes: usize,
}

impl ReferenceQueryCache {
    pub(super) fn clear(&mut self) {
        self.entries.clear();
        self.bytes = 0;
    }

    pub(super) fn get(&mut self, key: &str) -> Option<(Vec<ReferenceInfo>, usize)> {
        let position = self.entries.iter().position(|entry| entry.key == key)?;
        let entry = self.entries.remove(position);
        let result = (entry.items.clone(), entry.total);
        self.entries.push(entry);
        Some(result)
    }

    pub(super) fn insert(&mut self, key: String, items: Vec<ReferenceInfo>, total: usize) {
        if let Some(position) = self.entries.iter().position(|entry| entry.key == key) {
            let previous = self.entries.remove(position);
            self.bytes -= previous.bytes;
        }
        let Ok(bytes) = serde_json::to_vec(&(key.as_str(), total, &items)).map(|value| value.len())
        else {
            return;
        };
        if bytes > MAX_ENTRY_BYTES {
            return;
        }
        while self.entries.len() >= MAX_ENTRIES || self.bytes + bytes > MAX_BYTES {
            let oldest = self.entries.remove(0);
            self.bytes -= oldest.bytes;
        }
        self.entries.push(Entry {
            key,
            items,
            total,
            bytes,
        });
        self.bytes += bytes;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn item(preview: String) -> ReferenceInfo {
        ReferenceInfo {
            relative_path: "source.ts".into(),
            line: 1,
            column: 1,
            preview,
            preview_omitted_chars: 0,
            is_definition: false,
            confidence: "syntactic".into(),
        }
    }

    #[test]
    fn cached_pages_are_owned_and_replacements_do_not_double_count() {
        let mut cache = ReferenceQueryCache::default();
        cache.insert("key".into(), vec![item("alpha".into())], 12);
        let original_bytes = cache.bytes;
        let (mut first, total) = cache.get("key").unwrap();
        assert_eq!(total, 12);
        first[0].preview = "mutated".into();
        assert_eq!(cache.get("key").unwrap().0[0].preview, "alpha");
        cache.insert("key".into(), vec![item("omega".into())], 12);
        assert_eq!((cache.entries.len(), cache.bytes), (1, original_bytes));
        assert_eq!(cache.get("key").unwrap().0[0].preview, "omega");
        cache.clear();
        assert_eq!((cache.entries.len(), cache.bytes), (0, 0));
        assert!(cache.get("key").is_none());
    }

    #[test]
    fn entry_limit_uses_lru_and_keeps_empty_pages() {
        let mut cache = ReferenceQueryCache::default();
        for number in 0..MAX_ENTRIES {
            cache.insert(number.to_string(), Vec::new(), 0);
        }
        assert_eq!(cache.get("0").unwrap().1, 0);
        cache.insert("next".into(), Vec::new(), 0);
        assert!(cache.get("1").is_none());
        assert!(cache.get("0").is_some());
        assert_eq!(cache.entries.len(), MAX_ENTRIES);
    }

    #[test]
    fn byte_budget_and_oversized_replacements_evict_without_retaining_old_data() {
        let mut cache = ReferenceQueryCache::default();
        for number in 0..32 {
            cache.insert(number.to_string(), vec![item("x".repeat(220_000))], 1000);
        }
        assert!(cache.bytes <= MAX_BYTES);
        assert!(cache.entries.len() < MAX_ENTRIES);
        assert!(cache.get("0").is_none());
        assert!(cache.get("31").is_some());
        cache.insert("31".into(), vec![item("x".repeat(MAX_ENTRY_BYTES))], 1000);
        assert!(cache.get("31").is_none());
        assert_eq!(
            cache.bytes,
            cache.entries.iter().map(|entry| entry.bytes).sum::<usize>()
        );
    }
}
