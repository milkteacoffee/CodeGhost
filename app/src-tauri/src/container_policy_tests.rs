use super::*;

fn config() -> ShellBackend { ShellBackend::Container { engine: Engine::Docker,
    executable: if cfg!(windows) { "C:\\Program Files\\Docker\\docker.exe".into() } else { "/usr/bin/docker".into() },
    endpoint: if cfg!(windows) { "npipe:////./pipe/docker_engine".into() } else { "unix:///var/run/docker.sock".into() },
    image: format!("sha256:{}", "a".repeat(64)), uid: 65534, gid: 65534, sha256: "b".repeat(64) } }

#[test]
fn rejects_remote_context_mutable_image_root_and_command_injection() {
    let mut value = config(); assert!(value.validate().is_ok());
    if let ShellBackend::Container { endpoint, .. } = &mut value { *endpoint = "tcp://127.0.0.1:2375".into(); } assert!(value.validate().is_err());
    value = config(); if let ShellBackend::Container { image, .. } = &mut value { *image = "alpine:latest".into(); } assert!(value.validate().is_err());
    value = config(); if let ShellBackend::Container { uid, .. } = &mut value { *uid = 0; } assert!(value.validate().is_err());
    assert!(serde_json::from_value::<ShellBackend>(serde_json::json!({"backend":"local","network":"host"})).is_err());
}

#[test]
fn immutable_policy_has_independent_root_supervisor_and_unprivileged_command() {
    let dir = tempfile::tempdir().unwrap(); let root = dir.path().canonicalize().unwrap();
    let name = format!("codeghost-{}", "a".repeat(32)); let input = vec!["-c".into(), "echo '$HOME'; exit 7".into()];
    let call = ContainerCall { name: &name, root: &root, cwd: &root, cmd: "/bin/sh", args: &input, env: None, seconds: 5000 };
    let args = create_arguments(&config(), &call).unwrap();
    for value in ["--network=none", "--pull=never", "--read-only", "--pids-limit=128", "--cap-drop=ALL", "--no-healthcheck",
        "--cap-add=SETPCAP", "--security-opt=no-new-privileges", "--user=0:0", "--entrypoint=/usr/bin/timeout", "600s",
        "/usr/bin/setpriv", "--reuid=65534", "--bounding-set=-all", "--inh-caps=-all", "--ambient-caps=-all", "--no-new-privs"] {
        assert!(args.iter().any(|arg| arg == value), "缺少真实容器限制：{value}");
    }
    assert_eq!(&args[args.len()-3..], &["/bin/sh", "-c", "echo '$HOME'; exit 7"]);
    assert_eq!(args.iter().filter(|arg| arg.as_str() == "--mount").count(), 1);
    assert!(!args.iter().any(|arg| arg.contains("docker.sock") || arg == "--privileged" || arg == "--pid=host"));
}

#[test]
fn rejects_outside_cwd_mount_parser_escape_and_host_secrets() {
    let root = tempfile::tempdir().unwrap(); let outside = tempfile::tempdir().unwrap();
    let name = format!("codeghost-{}", "a".repeat(32)); let config = config();
    let mut call = ContainerCall { name: &name, root: root.path(), cwd: outside.path(), cmd: "node", args: &[], env: None, seconds: 1 };
    assert!(create_arguments(&config, &call).is_err()); call.cwd = root.path();
    let env = HashMap::from([("API_KEY".into(), "synthetic-secret".into())]); call.env = Some(&env);
    assert!(create_arguments(&config, &call).is_err());
    let env = HashMap::from([("CODEGHOST_OPERATION_ID".into(), "fixture-op".into()), ("CODEGHOST_ARGUMENTS_DIGEST".into(), "b".repeat(64))]);
    call.env = Some(&env); let args = create_arguments(&config, &call).unwrap(); assert!(args.contains(&"CODEGHOST_OPERATION_ID=fixture-op".into()));
    let invalid = root.path().join("source,type=bind"); assert!(mount_root(&invalid).is_err());
}
