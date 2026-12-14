use crate::model::{hash, Asset, Manifest, Payload, Source};
use std::io::{Cursor, Write};

pub fn fixture() -> (Vec<u8>, Manifest) {
    let entries = [
        ("CodeGhost.exe", b"MZfixture-only".as_slice()),
        ("portable-runtime.json", b"{}"),
        ("runtimes/node/node.exe", b"MZnode-fixture"),
        ("resources/app/使用说明.txt", b"example"),
    ];
    let mut archive = zip::ZipWriter::new(Cursor::new(Vec::new()));
    let mut files = Vec::new();
    for (path, content) in entries {
        archive
            .start_file(
                format!("CodeGhost/{path}"),
                zip::write::SimpleFileOptions::default()
                    .compression_method(zip::CompressionMethod::Deflated),
            )
            .unwrap();
        archive.write_all(content).unwrap();
        files.push(Asset {
            path: path.into(),
            bytes: content.len() as u64,
            sha256: hash(content),
        });
    }
    let bytes = archive.finish().unwrap().into_inner();
    let manifest = Manifest {
        schema_version: 1,
        platform: "windows-x64".into(),
        profile: "windows-system".into(),
        archive_sha256: hash(&bytes),
        archive_bytes: bytes.len() as u64,
        inner_executable_sha256: files[0].sha256.clone(),
        inner_source: Source {
            commit: "a".repeat(40),
            sha256: "b".repeat(64),
            files: 4,
        },
        release_accepted: false,
        runtime_info: None,
        files,
    };
    (bytes, manifest)
}

pub fn payload<'bytes>(bytes: &'bytes [u8], manifest: &Manifest) -> Payload<'bytes> {
    Payload::parse(bytes, &serde_json::to_vec(manifest).unwrap()).unwrap()
}
