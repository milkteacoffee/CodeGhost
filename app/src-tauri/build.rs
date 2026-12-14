mod runtime_build;

fn main() {
    let history = std::env::var_os("CODEGHOST_VERSION_HISTORY_PATH").map(std::path::PathBuf::from)
        .unwrap_or_else(|| std::path::PathBuf::from("../src/data/versionHistory.generated.ts"));
    if let Ok(content) = std::fs::read_to_string(&history) {
        if let Some(version) = content.lines().find(|line| line.trim_start().starts_with("\"version\":"))
            .and_then(|line| line.split('"').nth(3)) {
            println!("cargo:rustc-env=CODEGHOST_PRODUCT_VERSION={version}");
        }
    }
    println!("cargo:rerun-if-env-changed=CODEGHOST_VERSION_HISTORY_PATH");
    println!("cargo:rerun-if-changed={}", history.display());
    runtime_build::configure();
    if std::env::var("PROFILE").as_deref() == Ok("release") {
        let frontend = std::env::var_os("CODEGHOST_PORTABLE_FRONTEND_DIST")
            .expect("release 构建必须使用通过凭据扫描的隔离前端候选");
        let frontend = std::fs::canonicalize(frontend).expect("隔离前端候选路径无效");
        let manifest_dir = std::path::PathBuf::from(std::env::var_os("CARGO_MANIFEST_DIR").expect("缺少 Cargo manifest 目录"));
        let repository = std::env::var_os("CODEGHOST_PORTABLE_REPOSITORY_ROOT")
            .map(std::path::PathBuf::from)
            .or_else(|| manifest_dir.parent().and_then(std::path::Path::parent).map(std::path::Path::to_path_buf))
            .expect("CodeGhost Cargo manifest 必须位于 app/src-tauri");
        let candidates = repository.join(".dgb-local").join("frontend-candidates");
        let candidates = std::fs::canonicalize(candidates).expect("隔离前端候选根目录无效");
        assert!(frontend.starts_with(&candidates), "release 前端必须位于仓库隔离候选目录");
        assert!(frontend.file_name().is_some_and(|name| name == "frontend"), "release 前端候选目录无效");
        let marker = frontend.join("..").join("portable-build-verified");
        assert!(marker.is_file(), "release 构建缺少隔离前端凭据扫描凭证");
        println!("cargo:rerun-if-env-changed=CODEGHOST_PORTABLE_FRONTEND_DIST");
        println!("cargo:rerun-if-env-changed=CODEGHOST_PORTABLE_REPOSITORY_ROOT");
        println!("cargo:rerun-if-changed={}", marker.display());
    }
    if std::env::var_os("CARGO_FEATURE_NATIVE_CLI_RUNTIME").is_some() {
        for path in ["../src", "../skills", "../scripts/builtin-skills.mjs", "../scripts/build-native-runtime.mjs", "../scripts/native-runtime-host.mjs", "../scripts/native-abort.mjs", "../scripts/native-fetch.mjs", "../scripts/native-environment.mjs", "../package.json", "../package-lock.json"] {
            println!("cargo:rerun-if-changed={path}");
        }
        let output = std::env::var_os("OUT_DIR").expect("缺少 Cargo OUT_DIR");
        let mut command = std::process::Command::new("node");
        command.arg("../scripts/build-native-runtime.mjs").arg(output);
        #[cfg(windows)] {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000);
        }
        let status = command.status().expect("原生核心构建需要 Node 和已安装的 app 构建依赖；不会自动安装工具链");
        assert!(status.success(), "原生核心打包失败，停止构建而不是使用旧 bundle");
    }
    tauri_build::build();
    if std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc") {
        let output = std::env::var("OUT_DIR").expect("Cargo必须提供构建输出目录");
        println!("cargo:rustc-link-search=native={output}");
    }
}
