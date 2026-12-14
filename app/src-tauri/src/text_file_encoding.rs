//! 有界只读解码；字节游标始终指向源文件，不以转码后 UTF-8 长度推进。
use encoding_rs::{DecoderResult, Encoding, GB18030, UTF_8};
use super::{PAGE_BYTES, PAGE_LINES};

pub(super) fn detect(head: &[u8], requested: Option<&str>) -> Result<(&'static Encoding, usize, bool), String> {
    let bom = Encoding::for_bom(head);
    if head.starts_with(&[0xff, 0xfe, 0, 0]) || head.starts_with(&[0, 0, 0xfe, 0xff]) {
        return Err("UTF-32 暂不支持内置预览，请使用本机应用打开".into());
    }
    if let Some(label) = requested.filter(|value| !value.is_empty() && *value != "auto") {
        let encoding = Encoding::for_label(label.as_bytes()).ok_or("不支持此文本编码")?;
        if !matches!(encoding.name(), "UTF-8" | "UTF-16LE" | "UTF-16BE" | "GBK" | "gb18030" | "Big5" | "Shift_JIS" | "windows-1252") {
            return Err("此编码不支持安全分页".into());
        }
        return Ok((encoding, bom.filter(|(value, _)| *value == encoding).map_or(0, |(_, size)| size), false));
    }
    if let Some((encoding, size)) = bom { return Ok((encoding, size, false)); }
    if head.contains(&0) { return Err("此文件含二进制数据或无 BOM 的 UTF-16；可选择编码后重试".into()); }
    match std::str::from_utf8(head) {
        Ok(_) => Ok((UTF_8, 0, false)),
        Err(error) if error.error_len().is_none() => Ok((UTF_8, 0, false)),
        Err(_) => Ok((GB18030, 0, true)),
    }
}

pub(super) fn decode(bytes: &[u8], encoding: &'static Encoding, eof: bool) -> Result<(String, usize), String> {
    decode_window(bytes,encoding,eof,PAGE_BYTES,PAGE_LINES)
}

pub(super) fn decode_window(bytes: &[u8], encoding: &'static Encoding, eof: bool, max_units: usize, max_lines: usize) -> Result<(String, usize), String> {
    if encoding == UTF_8 {
        let valid = match std::str::from_utf8(bytes) {
            Ok(text) => text.len(),
            Err(error) if !eof && error.error_len().is_none() => error.valid_up_to(),
            Err(_) => return Err("无法按 UTF-8 无损解码，请切换文本编码".into()),
        };
        let full=std::str::from_utf8(&bytes[..valid]).unwrap_or("");
        let (mut end,mut units,mut lines)=(0,0,0);
        for (index,character) in full.char_indices() {
            if units+character.len_utf16()>max_units { break; }
            units+=character.len_utf16();end=index+character.len_utf8();
            lines+=usize::from(character=='\n');
            if lines>=max_lines { break; }
        }
        let text=&full[..end];
        check_text(text)?;
        return Ok((text.to_owned(), text.len()));
    }
    let mut decoder = encoding.new_decoder_without_bom_handling();
    let mut text = String::with_capacity(PAGE_BYTES + 8);
    let (mut consumed, mut complete, mut lines, mut units) = (0, 0, 0, 0);
    for index in 0..bytes.len() {
        let previous = text.len();
        let (result, read) = decoder.decode_to_string_without_replacement(&bytes[index..index + 1], &mut text, eof && index + 1 == bytes.len());
        if matches!(result, DecoderResult::Malformed(_, _) | DecoderResult::OutputFull) {
            return Err("无法按所选编码无损解码；此文件可能是二进制或编码不同，请切换编码或使用本机应用".into());
        }
        consumed += read;
        if text.len() > PAGE_BYTES { text.truncate(previous); break; }
        if text.len() != previous {
            let added=text[previous..].encode_utf16().count();
            if units+added>max_units { text.truncate(previous);break; }
            units+=added;
            complete = consumed; lines += text[previous..].bytes().filter(|value| *value == b'\n').count();
            if lines >= max_lines { break; }
        }
    }
    check_text(&text)?;
    Ok((text, complete))
}

fn check_text(text: &str) -> Result<(), String> {
    if text.chars().any(|value| value == '\0' || value.is_control() && !matches!(value, '\n' | '\r' | '\t' | '\u{c}')) {
        return Err("此文件包含二进制控制字符，请使用对应本机应用预览".into());
    }
    Ok(())
}
