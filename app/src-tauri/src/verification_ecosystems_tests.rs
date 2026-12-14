//! 任务 O2 真实行为专项测试：16 生态识别、monorepo 子包定向、能力过滤、watch 排除。
//!
//! 这些测试直接驱动 `discover_checks_full`（未经能力过滤，便于断言"识别到了什么"）
//! 与 `filter_checks_by_capability`（用假谓词隔离"能力过滤"逻辑，不依赖本机工具链）。
//! 不运行任何外部命令、不安装工具链。

use std::fs;
use tempfile::TempDir;

use super::project_ecosystems::detect_workspace;
use super::verification_ecosystems::{discover_checks_full, filter_checks_by_capability};

#[test]
fn check_contract_reports_omitted_commands_instead_of_silent_success() {
    let dir = fixture(&[("package.json", r#"{"name":"synthetic-monorepo","workspaces":["packages/*"]}"#)]);
    let mut changed = Vec::new();
    for index in 0..31 {
        let member = format!("packages/p{index:02}");
        std::fs::create_dir_all(dir.path().join(&member)).unwrap();
        std::fs::write(dir.path().join(&member).join("package.json"),
            format!(r#"{{"name":"p{index}","scripts":{{"test":"node --test"}}}}"#)).unwrap();
        changed.push(format!("{member}/src/index.js"));
    }
    let (checks, omitted) = super::verification_ecosystems::discover_check_contract(dir.path(), changed);
    assert_eq!(checks.len(), 28);
    assert_eq!(omitted, 3, "资源上限不能静默省略剩余必需检查");
    let (_, omitted) = super::verification_ecosystems::discover_check_contract(dir.path(), vec!["packages/p00/src/index.js".into()]);
    assert_eq!(omitted, 0);
}
use super::ProjectCheck;

#[test]
fn capability_report_preserves_missing_checks_and_recovery_keeps_order() {
    use super::verification_ecosystems::assess_checks_by_capability;
    let mk = |cmd: &str, args: &[&str]| ProjectCheck { label: cmd.into(), cmd: cmd.into(),
        args: args.iter().map(|s| s.to_string()).collect(), source: "fixture".into() };
    let candidates = vec![mk("go", &["test", "./..."]), mk("python", &["-m", "pytest"]),
        mk("dotnet", &["test"]), mk("node", &["--test"])];
    let report = assess_checks_by_capability(candidates.clone(), &|p| p != "go", &|_| false, &|| false);
    assert_eq!(report.checks, vec![candidates[3].clone()]);
    assert_eq!(report.unavailable.iter().map(|c| c.reason.as_str()).collect::<Vec<_>>(),
        vec!["program_missing", "python_module_missing", "dotnet_sdk_unavailable"]);
    assert_eq!(report.unavailable[1].requirement, "python -m pytest");
    assert_eq!(report.unavailable[0].check, candidates[0]);
    let recovered = assess_checks_by_capability(candidates.clone(), &|_| true, &|_| true, &|| true);
    assert_eq!(recovered.checks, candidates);
    assert!(recovered.unavailable.is_empty());
    let empty = assess_checks_by_capability(vec![], &|_| panic!("must not probe"), &|_| false, &|| false);
    assert!(empty.checks.is_empty() && empty.unavailable.is_empty());
}


fn fixture(files: &[(&str, &str)]) -> TempDir {
    let dir = tempfile::tempdir().unwrap();
    for (name, content) in files {
        let path = dir.path().join(name);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(path, content).unwrap();
    }
    dir
}

fn has(checks: &[ProjectCheck], cmd: &str) -> bool {
    checks.iter().any(|check| check.cmd == cmd)
}

fn has_args(checks: &[ProjectCheck], cmd: &str, args: &[&str]) -> bool {
    checks.iter().any(|check| {
        check.cmd == cmd
            && check.args.len() == args.len()
            && check.args.iter().zip(args).all(|(actual, expected)| actual == expected)
    })
}

// ---- 16 生态最小 fixture 识别 ----

#[test]
fn recognizes_node_package() {
    let dir = fixture(&[
        ("package.json", r#"{"scripts":{"test":"vitest run"}}"#),
        ("tests/a.test.ts", "test('a', () => {})"),
    ]);
    let checks = discover_checks_full(dir.path(), vec!["tests/a.test.ts".into()]);
    assert!(has(&checks, "npm"), "应识别 npm/pnpm 测试命令，实际：{checks:?}");
}

#[test]
fn recognizes_rust_project() {
    let dir = fixture(&[
        ("Cargo.toml", "[package]\nname='demo'\nversion='0.1.0'"),
        ("tests/auth.rs", "#[test] fn auth() {}"),
    ]);
    let checks = discover_checks_full(dir.path(), vec!["tests/auth.rs".into()]);
    assert!(has_args(&checks, "cargo", &["check"]));
}

#[test]
fn recognizes_python_project() {
    let dir = fixture(&[("pyproject.toml", "[project]\nname='demo'")]);
    let checks = discover_checks_full(dir.path(), vec![]);
    assert!(has_args(&checks, "python", &["-m", "pytest"]), "应识别 pytest，实际：{checks:?}");
}

#[test]
fn recognizes_go_project_with_changed_package() {
    let dir = fixture(&[
        ("go.mod", "module demo"),
        ("pkg/api/handler_test.go", "package api"),
    ]);
    let checks = discover_checks_full(dir.path(), vec!["pkg/api/handler_test.go".into()]);
    assert!(
        has_args(&checks, "go", &["test", "./pkg/api"]),
        "应定位到改动所属 Go 包，实际：{checks:?}"
    );
}

#[test]
fn recognizes_java_maven() {
    let dir = fixture(&[("pom.xml", "<project></project>")]);
    let checks = discover_checks_full(dir.path(), vec![]);
    assert!(has_args(&checks, "mvn", &["test"]));
}

#[test]
fn recognizes_dotnet_project() {
    let dir = fixture(&[("App.csproj", "<Project></Project>")]);
    let checks = discover_checks_full(dir.path(), vec![]);
    assert!(has_args(&checks, "dotnet", &["test"]));
}

#[test]
fn recognizes_c_cpp_project() {
    let dir = fixture(&[("CMakeLists.txt", "cmake_minimum_required(VERSION 3.0)")]);
    let checks = discover_checks_full(dir.path(), vec![]);
    assert!(has(&checks, "ctest"), "应识别 ctest，实际：{checks:?}");

    let make = fixture(&[("Makefile", "test:\n\techo ok")]);
    let checks = discover_checks_full(make.path(), vec![]);
    assert!(has(&checks, "make"), "应识别 make test，实际：{checks:?}");
}

#[test]
fn recognizes_php_project() {
    let dir = fixture(&[("composer.json", r#"{"scripts":{"test":"phpunit"}}"#)]);
    let checks = discover_checks_full(dir.path(), vec![]);
    assert!(has(&checks, "phpunit"), "应识别 phpunit，实际：{checks:?}");
}

#[test]
fn recognizes_ruby_project() {
    let dir = fixture(&[("Gemfile", "source 'https://rubygems.org'")]);
    let checks = discover_checks_full(dir.path(), vec![]);
    assert!(has(&checks, "bundle"), "应识别 bundle/rspec，实际：{checks:?}");
}

#[test]
fn recognizes_kotlin_without_gradle_wrapper() {
    let dir = fixture(&[("build.gradle.kts", "plugins { kotlin(\"jvm\") }")]);
    let checks = discover_checks_full(dir.path(), vec![]);
    assert!(has(&checks, "gradle"), "应识别 gradle test，实际：{checks:?}");
}

#[test]
fn recognizes_swift_package() {
    let dir = fixture(&[("Package.swift", "// swift-tools-version:5.0")]);
    let checks = discover_checks_full(dir.path(), vec![]);
    assert!(has(&checks, "swift"), "应识别 swift test，实际：{checks:?}");
}

#[test]
fn recognizes_dart_project() {
    let dir = fixture(&[("pubspec.yaml", "name: demo")]);
    let checks = discover_checks_full(dir.path(), vec![]);
    assert!(has(&checks, "flutter") || has(&checks, "dart"), "应识别 flutter/dart，实际：{checks:?}");
}

#[test]
fn recognizes_scala_project() {
    let dir = fixture(&[("build.sbt", "name := \"demo\"")]);
    let checks = discover_checks_full(dir.path(), vec![]);
    assert!(has(&checks, "sbt"), "应识别 sbt test，实际：{checks:?}");
}

#[test]
fn recognizes_elixir_project() {
    let dir = fixture(&[("mix.exs", "defmodule Demo.MixProject")]);
    let checks = discover_checks_full(dir.path(), vec![]);
    assert!(has(&checks, "mix"), "应识别 mix test，实际：{checks:?}");
}

#[test]
fn recognizes_mini_program_and_harmony() {
    let mini = fixture(&[
        ("project.config.json", "{}"),
        ("package.json", "{}"),
    ]);
    let checks = discover_checks_full(mini.path(), vec![]);
    assert!(has(&checks, "tsc"), "小程序应复用 tsc，实际：{checks:?}");

    let harmony = fixture(&[("oh-package.json5", "{}")]);
    let checks = discover_checks_full(harmony.path(), vec![]);
    assert!(has(&checks, "hvigor"), "应识别 hvigor test，实际：{checks:?}");
}

// ---- monorepo 子包定向（工作目录通过参数表达，不 shell 拼串） ----

fn dependency_fixture() -> TempDir {
    fixture(&[
        ("package.json", r#"{"workspaces":["packages/*"],"scripts":{"test":"node --test"}}"#),
        ("packages/lib/package.json", r#"{"name":"@demo/lib","scripts":{"test":"node --test"}}"#),
        ("packages/ui/package.json", r#"{"name":"ui","dependencies":{"@demo/lib":"workspace:*"},"scripts":{"test":"node --test"}}"#),
        ("packages/app/package.json", r#"{"name":"app","devDependencies":{"ui":"^1"},"scripts":{"test":"node --test"}}"#),
        ("packages/other/package.json", r#"{"name":"other","scripts":{"test":"node --test"}}"#),
    ])
}

#[test]
fn dependency_impact_visits_transitive_consumers_once_and_excludes_unrelated_members() {
    let dir = dependency_fixture();
    let (checks, omitted) = super::verification_ecosystems::discover_check_contract(
        dir.path(), vec!["packages/lib/src/main.ts".into()]);
    assert_eq!(omitted, 0);
    assert_eq!(checks.len(), 3, "{checks:?}");
    for member in ["lib", "ui", "app"] {
        assert!(has_args(&checks, "npm", &["--prefix", &format!("packages/{member}"), "run", "test"]));
    }
    assert!(checks.iter().any(|check| check.source.contains("packages/lib") && check.source.contains("packages/ui") && check.source.contains("packages/app")));
    let leaf = discover_checks_full(dir.path(), vec!["packages/app/main.ts".into()]);
    assert_eq!(leaf.len(), 1);
    assert!(has_args(&leaf, "npm", &["--prefix", "packages/app", "run", "test"]));
}

#[test]
fn dependency_impact_mixed_or_incomplete_input_never_drops_root_or_siblings() {
    let dir = dependency_fixture();
    for extra in ["package-lock.json", "packages/lib/package.json", "tests/shared.js", "../unknown", "packages/app/yarn.lock"] {
        let checks = discover_checks_full(dir.path(), vec!["packages/app/main.ts".into(), extra.into()]);
        assert!(has_args(&checks, "npm", &["run", "test"]), "{extra}: {checks:?}");
        assert!(has_args(&checks, "npm", &["--prefix", "packages/other", "run", "test"]));
    }
    assert_eq!(discover_checks_full(dir.path(), vec![]).len(), 5);
    let paths = (0..65).map(|i| format!("packages/app/{i}.ts")).collect();
    assert_eq!(discover_checks_full(dir.path(), paths).len(), 5);
}

#[test]
fn dependency_impact_broken_member_cannot_return_a_complete_contract() {
    let dir = dependency_fixture();
    fs::write(dir.path().join("packages/ui/package.json"), "{").unwrap();
    let (checks, omitted) = super::verification_ecosystems::discover_check_contract(dir.path(), vec!["packages/lib/index.js".into()]);
    assert!(omitted > 0);
    assert!(has_args(&checks,"npm",&["run","test"]));
}

#[test]
fn dependency_impact_cargo_renames_build_and_dev_dependencies() {
    let dir = fixture(&[
        ("Cargo.toml", "[workspace]\nmembers=['crates/*']"),
        ("crates/lib/Cargo.toml", "[package]\nname='lib'"),
        ("crates/gen/Cargo.toml", "[package]\nname='gen'\n[build-dependencies]\nrenamed={package='lib',path='../lib'}"),
        ("crates/app/Cargo.toml", "[package]\nname='app'\n[dev-dependencies]\ngen={path='../gen'}"),
        ("crates/other/Cargo.toml", "[package]\nname='other'"),
    ]);
    let checks = discover_checks_full(dir.path(), vec!["crates/lib/src/mod.rs".into()]);
    assert_eq!(checks.len(), 3, "{checks:?}");
    assert!(has_args(&checks, "cargo", &["test", "--manifest-path", "crates/app/Cargo.toml"]));
}

#[test]
fn dependency_impact_cycles_and_overlapping_patterns_do_not_duplicate_checks() {
    let dir = dependency_fixture();
    fs::write(dir.path().join("pnpm-workspace.yaml"), "packages:\n  - 'packages/*'\n  - \"packages/lib\"\nonlyBuiltDependencies:\n  - esbuild\n").unwrap();
    fs::write(dir.path().join("packages/lib/package.json"),
        r#"{"name":"@demo/lib","peerDependencies":{"app":"*"},"scripts":{"test":"node --test"}}"#).unwrap();
    let (checks, omitted) = super::verification_ecosystems::discover_check_contract(dir.path(), vec!["packages/app/index.js".into()]);
    assert_eq!(omitted, 0);
    assert_eq!(checks.len(), 3);
    assert!(has_args(&checks, "pnpm", &["-C", "packages/lib", "test"]));
    assert!(has_args(&checks, "pnpm", &["-C", "packages/ui", "test"]));
    fs::write(dir.path().join("package.json"), "{}").unwrap();
    assert_eq!(discover_checks_full(dir.path(), vec!["packages/ui/a.ts".into()]).len(), 3);
}

#[test]
fn dependency_impact_rejects_ambiguous_or_oversized_members_without_dropping_named_siblings() {
    let dir = dependency_fixture();
    fs::write(dir.path().join("packages/app/package.json"),
        r#"{"name":"other","scripts":{"test":"node --test"}}"#).unwrap();
    let discover = || super::verification_ecosystems::discover_with_scope(dir.path(), vec!["packages/app/a.ts".into()]);
    let (checks, omitted, incomplete) = discover();
    assert_eq!(omitted, 0);
    assert!(incomplete > 0);
    for path in ["packages/other", "packages/app"] {
        assert!(has_args(&checks, "npm", &["--prefix", path, "run", "test"]));
    }
    fs::write(dir.path().join("packages/app/package.json"), " ".repeat(1024 * 1024 + 1)).unwrap();
    assert!(discover().2 > 0);
    fs::write(dir.path().join("packages/app/package.json"), r#"{"name":"app"}"#).unwrap();
    for pattern in ["../outside/*", "packages/**", "!packages/other", "/absolute/*", "missing"] {
        fs::write(dir.path().join("package.json"), serde_json::json!({"workspaces":["packages/*", pattern]}).to_string()).unwrap();
        assert!(discover().2 > 0, "{pattern}");
    }
    fs::write(dir.path().join("package.json"), r#"{"workspaces":["packages/*"]}"#).unwrap();
    fs::write(dir.path().join("pnpm-workspace.yaml"), "packages: ['other/*']").unwrap();
    assert!(discover().2 > 0);
}

#[test]
fn dependency_impact_falls_back_for_alias_watch_root_consumer_and_other_ecosystems() {
    let dir = dependency_fixture();
    let discover = || discover_checks_full(dir.path(), vec!["packages/app/main.ts".into()]);
    fs::write(dir.path().join("packages/app/package.json"),
        r#"{"name":"app","optionalDependencies":{"alias":"workspace:@demo/lib@*"},"scripts":{"test":"node --test"}}"#).unwrap();
    assert_eq!(discover().len(), 5);
    for scripts in [r#"{"test":"node --watch"}"#, "{}"] {
        fs::write(dir.path().join("packages/app/package.json"), format!(r#"{{"name":"app","scripts":{scripts}}}"#)).unwrap();
        let checks = discover();
        assert!(has_args(&checks, "npm", &["run", "test"]));
        assert!(!has_args(&checks, "npm", &["--prefix", "packages/app", "run", "test"]));
    }
    fs::write(dir.path().join("packages/app/package.json"), r#"{"name":"app","scripts":{"test":"node --test"}}"#).unwrap();
    fs::write(dir.path().join("go.mod"), "module example").unwrap();
    assert!(has_args(&discover(), "go", &["test", "./..."]));
    fs::write(dir.path().join("package.json"),
        r#"{"workspaces":["packages/*"],"scripts":{"test":"node --test","typecheck":"tsc --noEmit"}}"#).unwrap();
    assert!(has_args(&discover(), "npm", &["run", "typecheck"]));
    assert!(!has_args(&discover(), "npm", &["run", "test"]));
    fs::write(dir.path().join("package.json"),
        r#"{"workspaces":["packages/*"],"scripts":{"test":"node --test"},"dependencies":{"app":"*"}}"#).unwrap();
    assert!(has_args(&discover(), "npm", &["run", "test"]));
}

#[test]
fn dependency_impact_cargo_workspace_and_target_tables_resolve_from_correct_roots() {
    let dir = fixture(&[
        ("Cargo.toml", "[workspace]\nmembers=['crates/*']\n[workspace.dependencies]\nrenamed={package='base',path='crates/base'}"),
        ("crates/base/Cargo.toml", "[package]\nname='base'"),
        ("crates/app/Cargo.toml", "[package]\nname='app'\n[target.'cfg(windows)'.dependencies]\nrenamed.workspace=true"),
        ("crates/other/Cargo.toml", "[package]\nname='other'"),
    ]);
    let checks = discover_checks_full(dir.path(), vec!["crates/base/src/lib.rs".into()]);
    assert_eq!(checks.len(), 2);
    assert!(has_args(&checks, "cargo", &["test", "--manifest-path", "crates/app/Cargo.toml"]));
    fs::write(dir.path().join("Cargo.toml"), "[workspace]\nmembers=['crates/*','../outside/*']").unwrap();
    let (checks, _, incomplete) = super::verification_ecosystems::discover_with_scope(dir.path(), vec!["crates/base/src/lib.rs".into()]);
    assert!(incomplete > 0);
    assert!(has_args(&checks, "cargo", &["test"]));
}

#[test]
fn pnpm_workspace_targets_changed_package_by_dir_flag() {
    let dir = fixture(&[
        ("package.json", r#"{"workspaces":["packages/*"],"scripts":{"test":"vitest run"}}"#),
        ("pnpm-lock.yaml", "lockfileVersion: 9"),
        ("packages/app/package.json", r#"{"name":"@app","scripts":{"test":"vitest run"}}"#),
        ("packages/app/src/index.ts", "export const x = 1;"),
        ("tests/a.test.ts", "test('a', () => {})"),
    ]);
    let checks = discover_checks_full(
        dir.path(),
        vec!["packages/app/src/index.ts".into(), "tests/a.test.ts".into()],
    );
    // 子包测试通过 `-C` 参数化工作目录，而非 `cd packages/app && pnpm test`。
    assert!(
        has_args(&checks, "pnpm", &["-C", "packages/app", "test"]),
        "应返回子包定向命令，实际：{checks:?}"
    );
    assert!(
        !has_args(&checks, "pnpm", &["run", "test", "--"]),
        "monorepo 已收敛到子包，不应返回整仓根级测试，实际：{checks:?}"
    );
    let _ = detect_workspace(dir.path());
}

#[test]
fn lerna_workspace_targets_only_the_changed_real_package_test() {
    let dir = fixture(&[
        (
            "package.json",
            r#"{"name":"mono","scripts":{"test":"vitest run"}}"#,
        ),
        (
            "lerna.json",
            r#"{"version":"independent","packages":["packages/*","tools/*"]}"#,
        ),
        ("pnpm-lock.yaml", "lockfileVersion: 9"),
        (
            "packages/app/package.json",
            r#"{"name":"@app","scripts":{"test":"vitest run"}}"#,
        ),
        ("packages/app/src/index.ts", "export const app = true;"),
        (
            "packages/core/package.json",
            r#"{"name":"@core","scripts":{"test":"jest --runInBand"}}"#,
        ),
        ("packages/core/src/index.ts", "export const core = true;"),
        ("tools/orphan/src/index.ts", "export const orphan = true;"),
    ]);
    let checks = discover_checks_full(dir.path(), vec!["packages/app/src/index.ts".into()]);

    assert_eq!(
        checks.len(),
        1,
        "只应返回受影响包的一个测试命令，实际：{checks:?}"
    );
    assert!(
        has_args(&checks, "pnpm", &["-C", "packages/app", "test"]),
        "Lerna成员应按本轮改动映射到真实子包测试，实际：{checks:?}"
    );

    let exact = fixture(&[
        ("package.json", r#"{"name":"mono"}"#),
        ("lerna.json", r#"{"packages":["modules/api"]}"#),
        (
            "modules/api/package.json",
            r#"{"name":"@api","scripts":{"test":"node --test"}}"#,
        ),
        ("modules/api/src/index.js", "export const api = true;"),
    ]);
    let exact_checks = discover_checks_full(exact.path(), vec!["modules/api/src/index.js".into()]);
    assert_eq!(
        exact_checks.len(),
        1,
        "精确路径声明也应只定位对应包：{exact_checks:?}"
    );
    assert!(
        has_args(
            &exact_checks,
            "npm",
            &["--prefix", "modules/api", "run", "test"]
        ),
        "Lerna精确路径应生成参数化子包测试命令，实际：{exact_checks:?}"
    );
}

#[test]
fn cargo_workspace_targets_member_by_manifest_path() {
    let dir = fixture(&[
        ("Cargo.toml", "[workspace]\nmembers = [\"crates/*\"]\n"),
        ("crates/app/Cargo.toml", "[package]\nname='app'\nversion='0.1.0'"),
        ("crates/app/src/lib.rs", "pub fn x() {}"),
    ]);
    let checks = discover_checks_full(dir.path(), vec!["crates/app/src/lib.rs".into()]);
    assert!(
        has_args(&checks, "cargo", &["test", "--manifest-path", "crates/app/Cargo.toml"]),
        "应返回成员定向命令（--manifest-path），实际：{checks:?}"
    );
    assert!(
        !has_args(&checks, "cargo", &["test"]),
        "monorepo 不应返回整仓 cargo test，实际：{checks:?}"
    );
}

#[test]
fn maven_multi_module_targets_module_by_manifest_path() {
    let dir = fixture(&[
        ("pom.xml", "<project><modules><module>service-a</module></modules></project>"),
        ("service-a/pom.xml", "<project><artifactId>service-a</artifactId></project>"),
        ("service-a/src/Main.java", "class Main {}"),
    ]);
    let checks = discover_checks_full(dir.path(), vec!["service-a/src/Main.java".into()]);
    assert!(
        has_args(&checks, "mvn", &["-f", "service-a/pom.xml", "test"]),
        "应返回子模块定向命令（-f），实际：{checks:?}"
    );
}

// ---- 不返回常驻 / watch / 递归 dev 命令 ----

#[test]
fn excludes_resident_watch_scripts() {
    let dir = fixture(&[
        ("package.json", r#"{"scripts":{"test":"vite","watch":"jest --watch","dev":"vite --watch"}}"#),
    ]);
    let checks = discover_checks_full(dir.path(), vec![]);
    // "vite" 是 dev server（默认常驻），不应作为验证命令。
    assert!(
        !checks.iter().any(|c| c.cmd == "npm" && c.args.iter().any(|a| a == "vite")),
        "不应把 vite 当测试命令，实际：{checks:?}"
    );
    // 含 --watch 的脚本必须被排除。
    assert!(
        !checks.iter().any(|c| c.args.iter().any(|a| a.contains("watch"))),
        "不应返回 watch 命令，实际：{checks:?}"
    );
}

#[test]
fn excludes_nested_forward_watch_like_concurrently() {
    let dir = fixture(&[
        ("package.json", r#"{"scripts":{"test":"concurrently \"vite\" \"jest\""}}"#),
    ]);
    let checks = discover_checks_full(dir.path(), vec![]);
    assert!(
        !checks.iter().any(|c| c.cmd == "npm"),
        "含 concurrently 转发的脚本不应作为验证命令，实际：{checks:?}"
    );
}

#[test]
fn child_package_missing_resident_and_recursive_tests_are_not_scheduled() {
    for package in [
        r#"{}"#, r#"{"scripts":{"test":"vite"}}"#,
        r#"{"scripts":{"test":"npm run dev","dev":"vite"}}"#,
        r#"{"scripts":{"test":"npm run check","check":"npm run test"}}"#,
        r#"{"scripts":{"test":"vitest run","pretest":"vite"}}"#,
    ] {
        let dir = fixture(&[("package.json", r#"{"workspaces":["packages/*"]}"#),
            ("packages/app/package.json", package), ("packages/app/src/index.ts", "export {}")]);
        let checks = discover_checks_full(dir.path(), vec!["packages/app/src/index.ts".into()]);
        assert!(!has(&checks, "npm"), "不应调度缺失/常驻/递归脚本：{checks:?}");
    }
}

#[test]
fn root_forwarded_resident_script_is_not_scheduled() {
    let dir = fixture(&[("package.json", r#"{"scripts":{"test":"npm run dev","dev":"vite","build":"vite build"}}"#)]);
    let checks = discover_checks_full(dir.path(), vec![]);
    assert!(!has_args(&checks, "npm", &["run", "test"]));
    assert!(has_args(&checks, "npm", &["run", "build"]));
}

// ---- 能力过滤：只返回本机可用程序，且 python 模块需确实可 import ----

#[test]
fn dotnet_requires_sdk_and_probes_once_per_filter() {
    use std::cell::Cell;
    let dir = fixture(&[("App.csproj", "<Project></Project>")]);
    let mut checks = discover_checks_full(dir.path(), vec![]);
    assert!(has_args(&checks, "dotnet", &["test"]));
    // 同一轮还可能含多个 solution 成员检查；必须共同复用一次 SDK 探测。
    checks.push(ProjectCheck {
        label: "成员测试".into(), cmd: "dotnet".into(),
        args: vec!["test".into(), "member/App.csproj".into()], source: "test fixture".into(),
    });
    for (exists, sdk, expected_calls, expected_kept) in [
        (false, false, 0, false),
        (false, true, 0, false),
        (true, false, 1, false),
        (true, true, 1, true),
    ] {
        let calls = Cell::new(0);
        let kept = filter_checks_by_capability(
            checks.clone(),
            &|cmd| cmd == "dotnet" && exists,
            &|_| false,
            &|| { calls.set(calls.get() + 1); sdk },
        );
        assert_eq!(calls.get(), expected_calls, "exists={exists}, sdk={sdk}");
        assert_eq!(has(&kept, "dotnet"), expected_kept);
        if expected_kept { assert_eq!(kept, checks, "顺序及命令应原样保留"); }
    }
}

#[test]
fn missing_dotnet_sdk_does_not_filter_other_ecosystems() {
    let dir = fixture(&[("App.csproj", "<Project></Project>"),
        ("package.json", r#"{"scripts":{"test":"node --test"}}"#)]);
    let checks = discover_checks_full(dir.path(), vec![]);
    let kept = filter_checks_by_capability(checks, &|_| true, &|_| true, &|| false);
    assert!(!has(&kept, "dotnet"));
    assert!(has(&kept, "npm"));
}


#[test]
fn capability_filter_keeps_only_available_programs() {
    let checks = vec![
        ProjectCheck { label: "a".into(), cmd: "cargo".into(), args: vec!["test".into()], source: "x".into() },
        ProjectCheck { label: "b".into(), cmd: "ghost_nonexistent_76294".into(), args: vec!["x".into()], source: "x".into() },
    ];
    let kept = filter_checks_by_capability(
        checks,
        &|cmd| cmd == "cargo",
        &|_module| true,
        &|| panic!("没有 .NET 检查时不应探测 SDK"),
    );
    assert_eq!(kept.len(), 1);
    assert_eq!(kept[0].cmd, "cargo");
}

#[test]
fn capability_filter_gates_python_module_availability() {
    let checks = vec![
        ProjectCheck { label: "pytest".into(), cmd: "python".into(), args: vec!["-m".into(), "pytest".into()], source: "x".into() },
        ProjectCheck { label: "mypy".into(), cmd: "python".into(), args: vec!["-m".into(), "mypy".into()], source: "x".into() },
    ];
    // 本机有 python，但 pytest 模块未安装、mypy 已安装。
    let kept = filter_checks_by_capability(
        checks,
        &|cmd| cmd == "python",
        &|module| module == "mypy",
        &|| panic!("Python 检查不应触发 SDK 探测"),
    );
    assert_eq!(kept.len(), 1, "未安装的 pytest 模块应被过滤，实际：{kept:?}");
    assert_eq!(kept[0].args, vec![String::from("-m"), String::from("mypy")]);
}

#[test]
fn gradle_wrapper_survives_capability_filter() {
    // wrapper 在工作区存在，但 command_exists 在 PATH 中找不到它。能力过滤应按
    // 工作区 wrapper 可执行性保留，不被 command_exists 误过滤。
    let checks = vec![
        ProjectCheck { label: "Gradle 测试".into(), cmd: "./gradlew".into(), args: vec!["test".into()], source: "Gradle Wrapper".into() },
        ProjectCheck { label: "Gradle 测试".into(), cmd: "gradlew.bat".into(), args: vec!["test".into()], source: "Gradle Wrapper".into() },
    ];
    let kept = filter_checks_by_capability(
        checks,
        &|_cmd| false, // 模拟 command_exists 找不到 wrapper
        &|_module| false,
        &|| panic!("Gradle wrapper 不应触发 SDK 探测"),
    );
    assert!(kept.iter().any(|c| c.cmd == "./gradlew"), "wrapper 应按工作区可执行性保留，不应被 command_exists 误过滤");
    assert!(kept.iter().any(|c| c.cmd == "gradlew.bat"), "wrapper 应按工作区可执行性保留，不应被 command_exists 误过滤");
}
