use std::borrow::Cow;

pub const MAX_EDIT_BYTES: usize = 8 * 1024 * 1024;

fn normalized(text: &str) -> Cow<'_, str> {
    if text.contains("\r\n") { Cow::Owned(text.replace("\r\n", "\n")) } else { Cow::Borrowed(text) }
}

fn newline(text: &str) -> Option<&'static str> {
    text.find('\n').map(|index| if index > 0 && text.as_bytes()[index - 1] == b'\r' { "\r\n" } else { "\n" })
}

pub fn replace_exact(content: &str, old: &str, new: &str, replace_all: bool, limit: usize) -> Result<(String, usize), String> {
    if old.is_empty() { return Err("old_text 不能为空".into()); }
    let source = normalized(content);
    let old = normalized(old);
    let count = source.matches(old.as_ref()).count();
    if count == 0 { return Err("未找到完全匹配的 old_text（已兼容 LF/CRLF），文件未改动".into()); }
    if !replace_all && count != 1 {
        return Err(format!("old_text 出现 {count} 次；请提供更精确的上下文，或明确设置 replace_all=true"));
    }
    if new.len() > limit { return Err(format!("替换内容超过 {limit} 字节，文件未改动")); }
    let replacement = normalized(new);
    let windows_replacement = replacement.replace('\n', "\r\n");
    let mut updated = String::with_capacity(content.len().min(limit));
    let mut append = |text: &str| -> Result<(), String> {
        if updated.len().checked_add(text.len()).is_none_or(|size| size > limit) {
            return Err(format!("替换结果超过 {limit} 字节，文件未改动"));
        }
        updated.push_str(text);
        Ok(())
    };
    // Map increasing normalized boundaries back to original bytes without rewriting untouched lines.
    let mut crlf = content.match_indices("\r\n").peekable();
    let mut removed = 0;
    let mut original_offset = |offset: usize| {
        while crlf.peek().is_some_and(|(index, _)| index - removed < offset) {
            crlf.next();
            removed += 1;
        }
        offset + removed
    };
    let mut previous = 0;
    let default_ending = newline(content);
    let mut next_line = content.match_indices('\n').peekable();
    for (start, matched) in source.match_indices(old.as_ref()) {
        let original_start = original_offset(start);
        let end = original_offset(start + matched.len());
        append(&content[previous..original_start])?;
        let original = &content[original_start..end];
        if replacement == old {
            append(original)?;
        } else {
            while next_line.peek().is_some_and(|(index, _)| *index < end) { next_line.next(); }
            let following = next_line.peek().map(|(index, _)| if *index > 0 && content.as_bytes()[index - 1] == b'\r' { "\r\n" } else { "\n" });
            let ending = newline(original).or(following).or(default_ending);
            append(match ending {
                Some("\r\n") => &windows_replacement,
                Some(_) => &replacement,
                None => new,
            })?;
        }
        previous = end;
    }
    append(&content[previous..])?;
    Ok((updated, count))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_multiline_unicode_and_bom() {
        let source = "\u{feff}标题\r\nfn main() {\r\n  old();\r\n}\r\n尾部\r\n";
        let (output, count) = replace_exact(source, "fn main() {\n  old();\n}", "fn main() {\n  new();\n  done();\n}", false, 1024).unwrap();
        assert_eq!(count, 1);
        assert_eq!(output, "\u{feff}标题\r\nfn main() {\r\n  new();\r\n  done();\r\n}\r\n尾部\r\n");
        assert_eq!(replace_exact("a\nb\nc\n", "a\r\nb", "x\r\ny", false, 100).unwrap().0, "x\ny\nc\n");
    }

    #[test]
    fn mixed_endings_remain_local_and_ambiguous_context_is_rejected() {
        let source = "prefix\r\na\r\nb\r\nmiddle\na\nb\nsuffix\r\n";
        assert!(replace_exact(source, "a\nb", "x\ny", false, 100).is_err());
        assert_eq!(replace_exact(source, "a\nb", "x\ny", true, 100).unwrap(),
            ("prefix\r\nx\r\ny\r\nmiddle\nx\ny\nsuffix\r\n".into(), 2));
        assert_eq!(replace_exact(source, "a\nb", "a\r\nb", true, 100).unwrap().0, source);
        assert!(replace_exact("a\r\n  b", "a\nb", "x", false, 100).is_err());
        assert_eq!(replace_exact("a\rb\n", "a\rb", "x", false, 100).unwrap().0, "x\n");
    }

    #[test]
    fn newline_boundaries_deletion_and_size_limit() {
        assert_eq!(replace_exact("a\r\nb\r\nc", "\nb\n", "\nx\n", false, 100).unwrap().0, "a\r\nx\r\nc");
        assert_eq!(replace_exact("a\r\nb", "a\nb", "", false, 100).unwrap().0, "");
        assert_eq!(replace_exact("a\r\nb", "b", "b\nc", false, 7).unwrap().0, "a\r\nb\r\nc");
        assert!(replace_exact("a\r\nb", "b", "b\nc", false, 6).is_err());
        assert!(replace_exact("a", "", "b", false, 100).is_err());
        assert!(replace_exact("a", "b", "c", false, 100).is_err());
    }
}
