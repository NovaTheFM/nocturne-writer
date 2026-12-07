use crate::{
    KEY_BYTES,
    bridge::{NUMBERS, OUTPUT, RANGES},
};

const TAGS: [(&[u8], u8); 9] = [
    (b"b", 1),
    (b"strong", 1),
    (b"i", 2),
    (b"em", 2),
    (b"u", 4),
    (b"s", 8),
    (b"del", 8),
    (b"strike", 8),
    (b"br", 0),
];
const NO_TEXT: &[u8] = b"<w:r><w:t></w:t></w:r>";
const BREAK: &[u8] = b"<w:r><w:br/></w:r>";

fn append_text(mut text: &[u8], style: u8, output: &mut Vec<u8>) -> Option<()> {
    output.extend_from_slice(b"<w:r>");
    if style != 0 {
        output.extend_from_slice(b"<w:rPr>");
        for (name, bit) in [
            (b"<w:b/>".as_slice(), 1),
            (b"<w:i/>", 2),
            (b"<w:u w:val=\"single\"/>", 4),
            (b"<w:strike/>", 8),
        ] {
            if style & bit != 0 {
                output.extend_from_slice(name);
            }
        }
        output.extend_from_slice(b"</w:rPr>");
    }
    output.extend_from_slice(b"<w:t xml:space=\"preserve\">");
    while let Some(position) = text
        .iter()
        .position(|byte| matches!(byte, b'&' | b'>' | b'"'))
    {
        output.extend_from_slice(&text[..position]);
        text = &text[position..];
        let (consumed, escaped): (usize, &[u8]) = match text[0] {
            b'>' => (1, b"&gt;"),
            b'"' => (1, b"&quot;"),
            _ => [
                (b"&amp;".as_slice(), b"&amp;".as_slice()),
                (b"&lt;", b"&lt;"),
                (b"&gt;", b"&gt;"),
                (b"&quot;", b"&quot;"),
                (b"&nbsp;", b"\xc2\xa0"),
                (b"&apos;", b"'"),
            ]
            .into_iter()
            .find_map(|(entity, escaped)| {
                text.starts_with(entity).then_some((entity.len(), escaped))
            })?,
        };
        output.extend_from_slice(escaped);
        text = &text[consumed..];
    }
    output.extend_from_slice(text);
    output.extend_from_slice(b"</w:t></w:r>");
    Some(())
}

fn render_fragment(mut html: &[u8], output: &mut Vec<u8>) -> Option<()> {
    if html.iter().any(|byte| matches!(byte, 0 | b'\r')) {
        return None;
    }
    let start = output.len();
    if html.is_empty() {
        output.extend_from_slice(BREAK);
        return Some(());
    }
    let mut style = 0;
    let mut stack = Vec::new();
    while !html.is_empty() {
        if html[0] != b'<' {
            let length = html
                .iter()
                .position(|&byte| byte == b'<')
                .unwrap_or(html.len());
            append_text(&html[..length], style, output)?;
            html = &html[length..];
            continue;
        }
        let end = html.iter().position(|&byte| byte == b'>')?;
        let tag = &html[1..end];
        html = &html[end + 1..];
        if matches!(tag, b"br" | b"br/" | b"br /") {
            output.extend_from_slice(BREAK);
            continue;
        }
        let closing = tag.starts_with(b"/");
        let name = if closing { &tag[1..] } else { tag };
        let index = TAGS
            .iter()
            .position(|&(tag, flag)| tag == name && flag != 0)?;
        if closing {
            let (open, previous_style) = stack.pop()?;
            if index != open {
                return None;
            }
            style = previous_style;
        } else {
            stack.push((index, style));
            style |= TAGS[index].1;
        }
    }
    if !stack.is_empty() {
        return None;
    }
    if output.len() == start {
        output.extend_from_slice(NO_TEXT);
    }
    Some(())
}

#[unsafe(no_mangle)]
pub extern "C" fn docx_runs() -> usize {
    KEY_BYTES.with_borrow(|bytes| {
        NUMBERS.with_borrow(|sizes| {
            OUTPUT.with_borrow_mut(|output| {
                RANGES.with_borrow_mut(|lengths| {
                    output.clear();
                    lengths.clear();
                    let mut offset = 0;
                    for &size in sizes {
                        if size == u32::MAX {
                            lengths.push(u32::MAX);
                            continue;
                        }
                        let fragment = &bytes[offset..offset + size as usize];
                        offset += size as usize;
                        let start = output.len();
                        if render_fragment(fragment, output).is_some() {
                            lengths.push((output.len() - start) as u32);
                        } else {
                            output.truncate(start);
                            lengths.push(u32::MAX);
                        }
                    }
                    output.len()
                })
            })
        })
    })
}

#[cfg(test)]
mod tests {
    use super::render_fragment;

    #[test]
    fn formats_known_runs_and_defers_unknown_or_malformed_html() {
        let mut out = Vec::new();
        assert!(render_fragment(b"<b><i>&amp;</i></b><br>", &mut out).is_some());
        assert_eq!(out, b"<w:r><w:rPr><w:b/><w:i/></w:rPr><w:t xml:space=\"preserve\">&amp;</w:t></w:r><w:r><w:br/></w:r>");
        assert!(render_fragment(b"<b><i>incorrect</b></i>", &mut out).is_none());
        assert!(render_fragment(b"<b data-info=\"x\">a</b>", &mut out).is_none());
    }
}
