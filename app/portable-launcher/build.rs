use sha2::{Digest, Sha256};
use std::{env, fs, path::PathBuf};

fn main() {
    println!("cargo:rerun-if-changed=launcher.manifest");
    for variable in [
        "CODEGHOST_SFX_ARCHIVE",
        "CODEGHOST_SFX_MANIFEST",
        "CODEGHOST_SFX_ICON",
    ] {
        println!("cargo:rerun-if-env-changed={variable}");
    }
    let output = PathBuf::from(env::var_os("OUT_DIR").expect("OUT_DIR"));
    let Some(archive_path) = env::var_os("CODEGHOST_SFX_ARCHIVE") else {
        assert_ne!(
            env::var("PROFILE").unwrap(),
            "release",
            "正式单文件构建必须绑定载荷"
        );
        fs::write(output.join("payload.zip"), []).unwrap();
        fs::write(output.join("payload.json"), "{}").unwrap();
        return;
    };
    let manifest_path = env::var_os("CODEGHOST_SFX_MANIFEST").expect("缺少载荷清单");
    let archive = fs::read(&archive_path).expect("无法读取载荷");
    let manifest = fs::read(&manifest_path).expect("无法读取载荷清单");
    let parsed: serde_json::Value = serde_json::from_slice(&manifest).expect("载荷清单无效");
    assert!(
        archive.len() <= 80_000_000 && manifest.len() <= 8_000_000,
        "载荷超限"
    );
    assert_eq!(parsed["archiveBytes"].as_u64(), Some(archive.len() as u64));
    assert_eq!(
        parsed["archiveSha256"].as_str(),
        Some(format!("{:x}", Sha256::digest(&archive)).as_str())
    );
    assert_eq!(parsed["profile"], "windows-system");
    assert_eq!(parsed["releaseAccepted"], false);
    fs::write(output.join("payload.zip"), archive).unwrap();
    fs::write(output.join("payload.json"), manifest).unwrap();
    println!(
        "cargo:rerun-if-changed={}",
        PathBuf::from(archive_path).display()
    );
    println!(
        "cargo:rerun-if-changed={}",
        PathBuf::from(manifest_path).display()
    );
    if env::var("CARGO_CFG_TARGET_OS").unwrap() == "windows" {
        let icon = env::var("CODEGHOST_SFX_ICON").expect("缺少已生成的产品图标");
        println!("cargo:rerun-if-changed={icon}");
        let mut resource = tauri_winres::WindowsResource::new();
        resource
            .set_icon_with_id(&icon, "1")
            .set("ProductName", "CodeGhost")
            .set("FileDescription", "CodeGhost 单文件免安装版")
            .set("OriginalFilename", "CodeGhost.exe")
            .set_manifest_file("launcher.manifest");
        resource
            .compile()
            .expect("无法编译便携启动器图标与权限清单");
    }
}
