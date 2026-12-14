//! Process incarnation and bounded toolchain metadata, never secret environment values over IPC.
use sha2::{Digest, Sha256};
use std::{path::Path, sync::OnceLock};

pub fn runtime_id() -> &'static str {
    static ID: OnceLock<String> = OnceLock::new();
    ID.get_or_init(|| {
        let mut random = [0_u8; 32];
        // A fresh process must never inherit an earlier process's passing evidence.
        getrandom::fill(&mut random).expect("verification runtime entropy unavailable");
        random.iter().map(|byte| format!("{byte:02x}")).collect()
    })
}

pub fn fingerprint() -> String {
    let mut hash = Sha256::new();
    let mut inherited = crate::child_environment::inherited(); inherited.sort();
    for (name, value) in inherited {
        hash.update(name.as_bytes()); hash.update([0]); hash.update(value.as_bytes()); hash.update([0]);
    }
    if let Some(paths) = std::env::var_os("PATH") {
        for directory in std::env::split_paths(&paths).take(128) {
            for executable in ["node.exe", "python.exe", "git.exe", "java.exe", "cargo.exe", "node", "python3", "git", "java", "cargo"] {
                let path = directory.join(executable);
                metadata(&mut hash, &path);
            }
        }
    }
    format!("{:x}", hash.finalize())
}

fn metadata(hash: &mut Sha256, path: &Path) {
    if let Ok(metadata) = path.metadata() {
        hash.update(path.to_string_lossy().as_bytes());
        hash.update(metadata.len().to_le_bytes());
        hash.update(metadata.modified().ok().and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|time| time.as_nanos()).unwrap_or_default().to_le_bytes());
    }
}
