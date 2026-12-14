pub fn trusted_document(document: &url::Url, dev_url: Option<&url::Url>) -> bool {
    if !document.username().is_empty() || document.password().is_some()
        || !matches!(document.path(), "" | "/" | "/index.html") {
        return false;
    }
    let bundled = document.port().is_none() && match document.scheme() {
        "tauri" => document.host_str() == Some("localhost"),
        "http" | "https" => document.host_str() == Some("tauri.localhost"),
        _ => false,
    };
    bundled || dev_url.is_some_and(|development| {
        matches!(development.scheme(), "http" | "https")
            && document.origin() == development.origin()
    })
}

pub fn allowed(label: &str, command: &str) -> bool {
    match label {
        "main" => true,
        "companion" => matches!(command, "desktop_companion_action" | "persistent_kv_get" | "persistent_kv_set" | "persistent_kv_remove" | "persistent_kv_list"),
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bundled_workbench_and_companion_documents_are_trusted() {
        for value in ["tauri://localhost/index.html", "http://tauri.localhost/", "https://tauri.localhost/index.html?companion=desktop"] {
            assert!(trusted_document(&value.parse().unwrap(), None), "{value}");
        }
    }

    #[test]
    fn remote_lookalikes_files_and_other_assets_have_no_native_access() {
        for value in ["https://modelghost.cn/", "https://tauri.localhost.evil.example/", "https://tauri.localhost@evil.example/", "http://tauri.localhost:8080/", "http://127.0.0.1:1420/", "file:///index.html", "data:text/html,test", "about:blank", "tauri://localhost/uploads/evil.html", "http://user:password@tauri.localhost/", "https://tauri.localhost/index.html/evil"] {
            assert!(!trusted_document(&value.parse().unwrap(), None), "{value}");
        }
    }

    #[test]
    fn development_requires_explicit_matching_origin_and_port() {
        let development = "http://127.0.0.1:1420/".parse().unwrap();
        assert!(trusted_document(&"http://127.0.0.1:1420/index.html".parse().unwrap(), Some(&development)));
        for value in ["https://127.0.0.1:1420/", "http://127.0.0.1:1421/", "http://localhost:1420/", "http://127.0.0.1:1420/evil.html"] {
            assert!(!trusted_document(&value.parse().unwrap(), Some(&development)), "{value}");
        }
    }

    #[test]
    fn main_preserves_existing_development_capabilities() {
        for command in ["exec_command", "get_api_key", "write_file", "download_codeghost_update", "desktop_companion_action"] {
            assert!(allowed("main", command));
        }
    }

    #[test]
    fn unknown_and_embedded_webviews_have_no_native_access() {
        for label in ["", "browser", "embedded-browser", "main-2", "MAIN"] {
            for command in ["exec_command", "get_api_key", "write_file", "persistent_kv_get", "codeghost_desktop_startup_ready"] {
                assert!(!allowed(label, command));
            }
        }
    }

    #[test]
    fn companion_has_only_its_existing_window_and_guarded_storage_access() {
        for command in ["desktop_companion_action", "persistent_kv_get", "persistent_kv_set", "persistent_kv_remove", "persistent_kv_list"] {
            assert!(allowed("companion", command));
        }
        for command in ["exec_command", "get_api_key", "write_file", "persistent_kv_compare_exchange", "get_mcp_headers", "download_codeghost_update"] {
            assert!(!allowed("companion", command));
        }
    }
}
