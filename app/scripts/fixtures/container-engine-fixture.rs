//! 合成的本机CLI合同夹具。不会创建容器，也不会执行收到的项目命令。
use std::{env, fs, path::PathBuf, process, thread, time::Duration};
fn main() {
    let args: Vec<String> = env::args().skip(1).collect();
    let config = args.iter().position(|a| a == "--config").and_then(|i| args.get(i+1)).expect("fixed independent config");
    let root = PathBuf::from(config).parent().unwrap().to_path_buf();
    let state = root.join("fixture-state"); let calls = root.join("fixture-calls");
    let mut log = fs::read_to_string(&calls).unwrap_or_default(); log.push_str(&format!("{args:?}\n")); fs::write(calls, log).unwrap();
    assert!(env::var_os("CODEGHOST_API_KEY").is_none()); assert!(env::var_os("HTTP_PROXY").is_none());
    assert!(env::var_os("DOCKER_HOST").is_none()); assert!(env::var_os("DOCKER_CONTEXT").is_none());
    let command = args.get(4).map(String::as_str).unwrap_or("");
    let id = "c".repeat(64);
    match command {
        "image" => println!("[{{\"Id\":\"sha256:{}\",\"Os\":\"linux\",\"Config\":{{\"Env\":[],\"Volumes\":null}}}}]", "a".repeat(64)),
        "create" => {
            let name = args.iter().position(|a| a == "--name").and_then(|i| args.get(i+1)).unwrap();
            let mode = fs::read_to_string(root.join("fixture-mode")).unwrap_or_default();
            let status = if mode == "unexpected-start" { "running" } else { "created" };
            fs::write(&state, format!("{name}\n{status}\n0")).unwrap(); println!("{id}");
        },
        "start" => {
            assert_eq!(args.len(), 7, "docker start只接受--attach和准确ID；不支持run/attach的--sig-proxy选项");
            assert_eq!(args[5], "--attach");
            let old = fs::read_to_string(&state).unwrap(); let name = old.lines().next().unwrap();
            let mode = fs::read_to_string(root.join("fixture-mode")).unwrap_or_default();
            if mode.starts_with("nostart") { process::exit(1); }
            fs::write(&state, format!("{name}\nrunning\n0")).unwrap();
            if mode == "unknown" { process::exit(1); }
            if mode == "cancel" { thread::sleep(Duration::from_secs(15)); }
            let code = if mode == "exit7" { 7 } else { 0 };
            fs::write(&state, format!("{name}\nexited\n{code}")).unwrap();
            println!("container-fixture-output"); process::exit(if mode == "attach-failed" { 1 } else { code });
        },
        "container" if args.get(5).map(String::as_str) == Some("inspect") => {
            let Ok(raw) = fs::read_to_string(&state) else { process::exit(1) }; let parts: Vec<_> = raw.lines().collect();
            let running = parts[1] == "running"; let started = if parts[1] == "created" { "0001-01-01T00:00:00Z" } else { "2026-12-12T00:00:00Z" };
            println!("[{{\"Id\":\"{id}\",\"Name\":\"/{}\",\"Config\":{{\"Labels\":{{\"io.codeghost.owner\":\"container-shell-v1\"}}}},\"State\":{{\"Running\":{running},\"StartedAt\":\"{started}\",\"ExitCode\":{}{}]", parts[0], parts[2], "}}");
        },
        "container" if args.get(5).map(String::as_str) == Some("ls") => { if state.exists() { println!("{id}"); } },
        "kill" => { let raw = fs::read_to_string(&state).unwrap(); fs::write(&state, format!("{}\nexited\n137", raw.lines().next().unwrap())).unwrap(); },
        "rm" => { if fs::read_to_string(root.join("fixture-mode")).unwrap_or_default() == "nostart-rm-fail" { process::exit(1); }
            fs::remove_file(&state).unwrap(); println!("{id}"); },
        _ => process::exit(2),
    }
}
