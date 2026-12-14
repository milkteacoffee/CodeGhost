#[path = "src/runtime_manifest.rs"]
#[allow(dead_code)]
mod runtime_manifest;

pub fn configure() {
    println!("cargo:rerun-if-env-changed=CODEGHOST_COMPLETE_RUNTIME_MANIFEST");
    println!("cargo:rerun-if-env-changed=CARGO_CFG_TARGET_OS");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        assert!(std::env::var_os("CODEGHOST_COMPLETE_RUNTIME_MANIFEST").is_none(), "Mac系统运行时不得绑定Windows组件清单");
        println!("cargo:rustc-env=CODEGHOST_RUNTIME_PROFILE=macos-system");
        return;
    }
    let Some(value) = std::env::var_os("CODEGHOST_COMPLETE_RUNTIME_MANIFEST") else {
        if std::env::var("PROFILE").as_deref() == Ok("release") { panic!("release 必须绑定完整便携运行时清单，禁止生成缺组件裸 EXE"); }
        return;
    };
    let path = std::path::PathBuf::from(value);
    assert!(path.is_absolute(), "运行时清单必须使用绝对路径");
    for ancestor in path.ancestors() {
        let metadata = std::fs::symlink_metadata(ancestor).expect("运行时清单路径不可读");
        assert!(!metadata.file_type().is_symlink(), "运行时清单路径不得经过链接");
        #[cfg(windows)] {
            use std::os::windows::fs::MetadataExt;
            assert_eq!(metadata.file_attributes() & 0x400, 0, "运行时清单路径不得经过重解析点");
        }
    }
    let bytes = std::fs::read(&path).expect("运行时清单不可读");
    assert!(bytes.len() as u64 <= runtime_manifest::MAX_MANIFEST_BYTES, "运行时清单过大");
    let manifest: runtime_manifest::RuntimeManifest = serde_json::from_slice(&bytes).expect("运行时清单格式无效");
    runtime_manifest::validate(&manifest).expect("运行时清单合同无效");
    let profile = if manifest.schema_version == 1 { "offline" } else { "windows-system" };
    println!("cargo:rustc-env=CODEGHOST_RUNTIME_PROFILE={profile}");
    use sha2::{Digest, Sha256};
    println!("cargo:rustc-env=CODEGHOST_RUNTIME_MANIFEST_SHA256={:x}", Sha256::digest(&bytes));
    println!("cargo:rerun-if-changed={}", path.display());
    println!("cargo:rerun-if-changed=runtime_build.rs");
    println!("cargo:rerun-if-changed=src/runtime_manifest.rs");
}

#[cfg(test)]
#[path = "runtime_build_tests.rs"]
mod tests;
