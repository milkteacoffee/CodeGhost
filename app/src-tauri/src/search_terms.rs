#[derive(Default)]
pub struct Terms {
    pub words: Vec<String>,
    pub omitted: usize,
}

fn push(result: &mut Terms, word: &str) {
    if word.is_empty() { return; }
    if word.chars().count() > 256 { result.omitted += 1; }
    else { result.words.push(word.to_lowercase()); }
}

fn word(result: &mut Terms, raw: &str) {
    push(result, raw);
    let chars: Vec<_> = raw.char_indices().collect();
    let mut start = 0;
    for (position, &(offset, character)) in chars.iter().enumerate().skip(1) {
        let previous = chars[position - 1].1;
        let next_lower = chars.get(position + 1).is_some_and(|(_, next)| next.is_lowercase());
        if character.is_uppercase() && (previous.is_lowercase() || (previous.is_uppercase() && next_lower)) {
            push(result, &raw[start..offset]);
            start = offset;
        }
    }
    if start > 0 { push(result, &raw[start..]); }
}

pub fn tokenize(source: &str) -> Terms {
    let mut result = Terms::default();
    let mut buffer = String::new();
    let mut previous_han = None;
    for character in source.chars() {
        if ('\u{3400}'..='\u{9fff}').contains(&character) {
            word(&mut result, &buffer);
            buffer.clear();
            push(&mut result, &character.to_string());
            if let Some(previous) = previous_han { push(&mut result, &format!("{previous}{character}")); }
            previous_han = Some(character);
        } else if character.is_alphanumeric() {
            previous_han = None;
            buffer.push(character);
        } else {
            previous_han = None;
            word(&mut result, &buffer);
            buffer.clear();
        }
    }
    word(&mut result, &buffer);
    result
}

#[cfg(test)]
mod tests {
    #[test]
    fn tokenizes_identifiers_chinese_and_reports_oversized_terms() {
        let terms = super::tokenize("validateUser HTTPResponse user_login 用户登录校验在哪");
        for expected in ["validateuser", "validate", "user", "http", "response", "login", "用户", "登录", "校验"] {
            assert!(terms.words.iter().any(|word| word == expected), "{expected}");
        }
        assert_eq!(super::tokenize(&"x".repeat(257)).omitted, 1);
        assert!(super::tokenize(" ").words.is_empty());
    }
}
