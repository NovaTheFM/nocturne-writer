use unicode_linebreak::{BreakOpportunity, linebreaks};
use unicode_segmentation::UnicodeSegmentation;

#[cfg(target_arch = "wasm32")]
#[link(wasm_import_module = "nocturne_layout")]
unsafe extern "C" {
    fn text_width(from: u32, to: u32) -> f64;
}

#[derive(Clone, Copy)]
struct Boundary {
    end: u32,
    ink: u32,
    mandatory: bool,
}

fn positions(text: &str) -> Vec<Boundary> {
    let mut previous_byte = 0;
    let mut units = 0;
    linebreaks(text)
        .map(|(byte, kind)| {
            let part = &text[previous_byte..byte];
            let count = part.encode_utf16().count() as u32;
            let visible = part
                .trim_end_matches([' ', '\t', '\r', '\n'])
                .encode_utf16()
                .count() as u32;
            let boundary = Boundary {
                end: units + count,
                ink: units + visible,
                mandatory: kind == BreakOpportunity::Mandatory,
            };
            previous_byte = byte;
            units += count;
            boundary
        })
        .collect()
}

fn last_fit(length: usize, mut fits: impl FnMut(usize) -> bool) -> Option<usize> {
    if length == 0 || !fits(0) {
        return None;
    }
    let mut left = 0;
    let mut right = 1;
    while right < length && fits(right) {
        left = right;
        right = right * 2 + 1;
    }
    right = right.min(length);
    while left + 1 < right {
        let middle = left + (right - left) / 2;
        if fits(middle) {
            left = middle;
        } else {
            right = middle;
        }
    }
    Some(left)
}

fn wrap_boundaries(
    text: &str,
    boundaries: &[Boundary],
    width: f64,
    indent: f64,
    emergency: bool,
    mut measure: impl FnMut(u32, u32) -> f64,
) -> Vec<u32> {
    let Some(total) = boundaries.last().map(|boundary| boundary.end) else {
        return Vec::new();
    };
    let mut graphemes = Vec::new();
    let mut breaks = Vec::new();
    let mut next = 0;
    let mut from = 0;
    let mut cap = 0;
    while from < total {
        while next < boundaries.len() && boundaries[next].end <= from {
            next += 1;
        }
        cap = cap.max(next);
        while !boundaries[cap].mandatory {
            cap += 1;
        }
        let space = if from == 0 { width - indent } else { width };
        let segment = &boundaries[next..=cap];
        let end = if let Some(index) = last_fit(segment.len(), |index| {
            let ink = segment[index].ink.max(from);
            measure(from, ink) <= space
        }) {
            segment[index].end
        } else if emergency {
            if graphemes.is_empty() {
                graphemes.extend(text.graphemes(true).scan(0, |units, cluster| {
                    *units += cluster.encode_utf16().count() as u32;
                    Some(*units)
                }));
            }
            let first = graphemes.partition_point(|&end| end <= from);
            let last = graphemes.partition_point(|&end| end <= segment[0].end);
            let allowed = &graphemes[first..last];
            last_fit(allowed.len(), |i| measure(from, allowed[i]) <= space)
                .map_or(graphemes[first], |index| allowed[index])
        } else {
            segment[0].end
        };
        if end < total {
            breaks.push(end);
        }
        from = end;
    }
    breaks
}

#[cfg(target_arch = "wasm32")]
mod wasm {
    use super::*;
    use std::cell::RefCell;
    use std::collections::HashMap;

    thread_local! {
        static TEXT: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
        static BREAKS: RefCell<Vec<u32>> = const { RefCell::new(Vec::new()) };
        static BOUNDARIES: RefCell<HashMap<String, Vec<Boundary>>> = RefCell::new(HashMap::new());
    }

    #[unsafe(no_mangle)]
    extern "C" fn prepare_wrap_text(length: usize) -> *mut u8 {
        TEXT.with_borrow_mut(|text| {
            text.resize(length, 0);
            text.as_mut_ptr()
        })
    }

    #[unsafe(no_mangle)]
    extern "C" fn wrap_lines(width: f64, indent: f64, emergency: bool) -> usize {
        let breaks = TEXT.with_borrow(|bytes| {
            let Ok(text) = std::str::from_utf8(bytes) else {
                return Vec::new();
            };
            let measure = |from, to| {
                // SAFETY: The host measures a substring of the UTF-16 input synchronously.
                unsafe { text_width(from, to) }
            };
            if text.len() > 8192 {
                return wrap_boundaries(text, &positions(text), width, indent, emergency, measure);
            }
            BOUNDARIES.with_borrow_mut(|cache| {
                if !cache.contains_key(text) {
                    if cache.len() >= 256 {
                        cache.clear();
                    }
                    cache.insert(text.to_owned(), positions(text));
                }
                wrap_boundaries(text, &cache[text], width, indent, emergency, measure)
            })
        });
        let length = breaks.len();
        BREAKS.with_borrow_mut(|out| *out = breaks);
        length
    }

    #[unsafe(no_mangle)]
    extern "C" fn wrapped_offsets() -> *const u32 {
        BREAKS.with_borrow(|breaks| breaks.as_ptr())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wraps_at_legal_boundaries_and_preserves_graphemes() {
        let measure = |from, to| f64::from(to - from);
        let wrap = |text, width, indent, emergency| {
            wrap_boundaries(text, &positions(text), width, indent, emergency, measure)
        };
        assert_eq!(wrap("abc def ghij", 6.0, 2.0, false), [4, 8]);
        assert_eq!(wrap("ab cd\nef gh", 7.0, 0.0, false), [6]);
        assert_eq!(wrap("🌙🌕", 1.0, 0.0, true), [2]);
        assert!(wrap("abc", 1.0, 0.0, false).is_empty());
    }
}
