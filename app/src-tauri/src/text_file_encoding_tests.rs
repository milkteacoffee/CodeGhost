use super::*;

fn restore(bytes: &[u8], encoding: Option<&str>, expected: &str) {
    let fixture = tempfile::tempdir().unwrap(); let root = fixture.path().canonicalize().unwrap();
    let path = root.join("synthetic-text"); std::fs::write(&path, bytes).unwrap();
    let mut request = PageRequest { encoding: encoding.map(str::to_owned), ..Default::default() };
    let mut restored = String::new(); let mut raw_end = 0;
    loop {
        let page = read_page(&path, &root, &request).unwrap();
        assert_eq!(page.offset, raw_end); assert!(page.text.len() <= PAGE_BYTES);
        assert!(page.end <= bytes.len() as u64); assert!(page.text.lines().count() <= PAGE_LINES);
        restored.push_str(&page.text); raw_end = page.end;
        if let Some(offset) = page.next {
            assert!(offset > request.offset);
            request = PageRequest { offset, revision: Some(page.revision), encoding: Some(page.encoding), ..Default::default() };
        } else { break; }
    }
    assert_eq!(restored, expected); assert_eq!(raw_end, bytes.len() as u64);
    assert_eq!(std::fs::read(path).unwrap(), bytes, "预览不能改写源文件");
}

#[test]
fn unicode_bom_and_legacy_pages_are_lossless_with_raw_byte_offsets() {
    let text = "配置=中文🙂\r\n".repeat(1800);
    let mut utf8 = vec![0xef, 0xbb, 0xbf]; utf8.extend(text.as_bytes()); restore(&utf8, None, &text);
    for little in [true, false] {
        let mut bytes = if little { vec![0xff, 0xfe] } else { vec![0xfe, 0xff] };
        for unit in text.encode_utf16() { bytes.extend(if little { unit.to_le_bytes() } else { unit.to_be_bytes() }); }
        restore(&bytes, None, &text);
        restore(&bytes[2..], Some(if little { "UTF-16LE" } else { "UTF-16BE" }), &text);
    }
    for (charset, original) in [(encoding_rs::GB18030, "配置=中文🙂\n"), (encoding_rs::BIG5, "配置=中文\n"),
        (encoding_rs::SHIFT_JIS, "設定=日本語\n"), (encoding_rs::WINDOWS_1252, "name=café\n")] {
        let original = original.repeat(2200); let (bytes, _, errors) = charset.encode(&original); assert!(!errors);
        restore(&bytes, Some(charset.name()), &original);
        if charset == encoding_rs::GB18030 { restore(&bytes, None, &original); }
    }
}

#[test]
fn empty_bom_files_invalid_labels_and_binary_data_are_distinguished() {
    for bytes in [&[][..], &[0xef, 0xbb, 0xbf], &[0xff, 0xfe], &[0xfe, 0xff]] { restore(bytes, None, ""); }
    let fixture = tempfile::tempdir().unwrap(); let root = fixture.path().canonicalize().unwrap(); let path = root.join("file");
    for bytes in [&[0, 1, 2][..], &[0xff, 0xfe, 0xff], &[0xff, 0xfe, 0, 0]] {
        std::fs::write(&path, bytes).unwrap(); assert!(read_page(&path, &root, &Default::default()).is_err());
    }
    std::fs::write(&path, "safe").unwrap();
    for label in ["unknown", "iso-2022-jp"] {
        assert!(read_page(&path, &root, &PageRequest { encoding: Some(label.into()), ..Default::default() }).is_err());
    }
}

#[test]
fn agent_windows_resume_using_original_bytes_at_multibyte_and_surrogate_boundaries() {
    for (encoding,text) in [("UTF-8","中文🙂\r\n"),("UTF-16LE","中文🙂\r\n"),("UTF-16BE","中文🙂\r\n"),("gb18030","中文🙂\r\n"),("Shift_JIS","日本語\r\n")] {
        let fixture=tempfile::tempdir().unwrap();let root=fixture.path().canonicalize().unwrap();let path=root.join("large.txt");
        let expected=text.repeat(2700);let bytes=crate::encoded_text::write_bytes(None,&expected,Some(encoding),None,512*1024).unwrap();std::fs::write(&path,&bytes).unwrap();
        let mut request=PageRequest{encoding:Some(encoding.into()),max_characters:Some(17),max_lines:Some(3),..Default::default()};
        let mut restored=String::new();
        loop {
            let page=read_page(&path,&root,&request).unwrap();assert!(page.window_applied);assert!(page.text.encode_utf16().count()<=17);assert!(page.text.matches('\n').count()<=3);
            assert_eq!(page.offset,request.offset);restored.push_str(&page.text);
            match page.next {Some(offset)=>{assert!(offset>request.offset);request.offset=offset;request.revision=Some(page.revision);},None=>{assert_eq!(page.end,bytes.len() as u64);break;}}
        }
        assert_eq!(restored,expected);assert_eq!(std::fs::read(&path).unwrap(),bytes);
    }
}
