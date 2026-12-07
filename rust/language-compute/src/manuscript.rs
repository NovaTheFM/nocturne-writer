const INLINE_TAGS: [&[u8]; 8] = [b"b", b"strong", b"i", b"em", b"u", b"s", b"span", b"code"];
const ENTITIES: [(&[u8], &[u8]); 8] = [
    (b"&amp;", b"&"),
    (b"&lt;", b"<"),
    (b"&gt;", b">"),
    (b"&quot;", b"\""),
    (b"&apos;", b"'"),
    (b"&#39;", b"'"),
    (b"&#039;", b"'"),
    (b"&nbsp;", "\u{a0}".as_bytes()),
];

pub fn inline_text(mut input: &[u8], output: &mut Vec<u8>) -> Option<()> {
    // The DOM still handles markup that needs HTML parsing or recovery rules.
    let mut stack = [0; 32];
    let mut depth: usize = 0;
    loop {
        let Some(start) = input
            .iter()
            .position(|byte| matches!(byte, b'<' | b'&' | b'\r' | 0))
        else {
            output.extend_from_slice(input);
            return (depth == 0).then_some(());
        };
        output.extend_from_slice(&input[..start]);
        input = &input[start..];
        match input[0] {
            b'<' => {
                let end = input.iter().position(|&byte| byte == b'>')?;
                let tag = &input[1..end];
                input = &input[end + 1..];
                if matches!(tag, b"br" | b"br/" | b"br /" | b"hr" | b"hr/" | b"hr /") {
                    continue;
                }
                if let Some(name) = tag.strip_prefix(b"/") {
                    depth = depth.checked_sub(1)?;
                    if INLINE_TAGS[stack[depth]] != name {
                        return None;
                    }
                } else {
                    *stack.get_mut(depth)? = INLINE_TAGS.iter().position(|name| *name == tag)?;
                    depth += 1;
                }
            }
            b'&' => {
                let (entity, text) = ENTITIES.iter().find(|(key, _)| input.starts_with(key))?;
                output.extend_from_slice(text);
                input = &input[entity.len()..];
            }
            _ => return None,
        }
    }
}

#[derive(PartialEq)]
enum WordState {
    Outside,
    First,
    Joiner,
    Second,
}

pub fn word_count(text: &str) -> Option<i32> {
    use WordState::*;
    let mut words = 0;
    let mut state = Outside;
    for ch in text.chars() {
        state = match ch {
            'a'..='z' | 'A'..='Z' | '0'..='9' | '\u{400}'..='\u{481}' | '\u{48a}'..='\u{52f}' => {
                match state {
                    Outside => {
                        words += 1;
                        First
                    }
                    Joiner => Second,
                    _ => state,
                }
            }
            '\'' | '\u{2019}' | '-' if state == First => Joiner,
            '\u{0}'..='\u{7f}'
            | '\u{a0}'
            | '\u{ab}'
            | '\u{bb}'
            | '\u{300}'..='\u{36f}'
            | '\u{482}'..='\u{489}'
            | '\u{2000}'..='\u{206f}'
            | '\u{feff}' => Outside,
            // Unicode Letter membership outside these ranges comes from the caller's JS engine.
            _ => return None,
        };
    }
    Some(words)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn inline_text_decodes_only_known_balanced_markup() {
        let mut text = Vec::new();
        assert_eq!(
            inline_text(
                "<strong>Ёж &amp; ґанок</strong><br />&#039;😀".as_bytes(),
                &mut text
            ),
            Some(())
        );
        assert_eq!(text, "Ёж & ґанок'😀".as_bytes());
        for html in [
            "<b>one</i>",
            "<span class='x'>text</span>",
            "a&amp text",
            "x\0y",
            "x\r\ny",
        ] {
            assert_eq!(inline_text(html.as_bytes(), &mut Vec::new()), None);
        }
    }

    #[test]
    fn counts_one_joiner_per_word_and_defers_other_alphabets() {
        assert_eq!(
            word_count("-19-й rock'n'roll хто-небудь — x--y ёж’ик"),
            Some(7)
        );
        assert_eq!(word_count("и\u{301}мя п’ять"), Some(3));
        assert_eq!(word_count("one — 日本語"), None);
    }
}
