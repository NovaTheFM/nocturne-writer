mod backup;
mod batch;
mod bridge;
mod diff;
mod docx;
mod io;
mod manuscript;
#[path = "../../page-layout.rs"]
mod page_layout;
mod spelling;

use std::cell::RefCell;

thread_local! {
    static KEY_BYTES: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
    static TEXT: RefCell<Vec<u16>> = const { RefCell::new(Vec::new()) };
    static CONTEXT: RefCell<Vec<u32>> = const { RefCell::new(Vec::new()) };
}

#[unsafe(no_mangle)]
pub extern "C" fn prepare_keys(size: usize) -> *mut u8 {
    KEY_BYTES.with_borrow_mut(|buffer| {
        buffer.resize(size, 0);
        buffer.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn normalize_keys(length: usize) {
    KEY_BYTES.with_borrow_mut(|buffer| {
        for key in buffer[..length].split_mut(|byte| *byte == 0) {
            if !normalize_key(key) {
                key[0] = 1;
            }
        }
    });
}

fn normalize_key(key: &mut [u8]) -> bool {
    let mut index = 0;
    while index < key.len() {
        let first = key[index];
        if first.is_ascii() {
            if first == 1 {
                return false;
            }
            key[index] = first.to_ascii_lowercase();
            index += 1;
            continue;
        }

        let Some(&second @ 0x80..=0xbf) = key.get(index + 1) else {
            return false;
        };
        let lower = match (first, second) {
            (0xd0, 0x81) | (0xd1, 0x91) => 0x435, // Ё/ё → е
            (0xd0, 0x84) => 0x454,                // Є → є
            (0xd0, 0x86) => 0x456,                // І → і
            (0xd0, 0x87) => 0x457,                // Ї → ї
            (0xd0, 0x90..=0xaf) => (u16::from(first & 31) << 6 | u16::from(second & 63)) + 32,
            (0xd0, 0xb0..=0xbf) | (0xd1, 0x80..=0x8f | 0x94 | 0x96 | 0x97) | (0xd2, 0x91) => {
                index += 2;
                continue;
            }
            (0xd2, 0x90) => 0x491, // Ґ → ґ
            _ => return false,
        };
        key[index] = 0xc0 | (lower >> 6) as u8;
        key[index + 1] = 0x80 | (lower & 63) as u8;
        index += 2;
    }
    true
}

#[unsafe(no_mangle)]
pub extern "C" fn prepare_text(length: usize) -> *mut u16 {
    TEXT.with_borrow_mut(|buffer| {
        buffer.resize(length, 0);
        buffer.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn prepare_context(token_count: usize) -> *mut u32 {
    CONTEXT.with_borrow_mut(|buffer| {
        buffer.resize(2 * token_count, 0);
        buffer.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn index_context() {
    TEXT.with_borrow(|text| CONTEXT.with_borrow_mut(|context| scan_context(text, context)));
}

fn scan_context(text: &[u16], context: &mut [u32]) {
    let mut previous_end = 0;
    let mut sentence_first = 0;
    let mut clause_first = 0;
    for (index, token) in context.as_chunks_mut::<2>().0.iter_mut().enumerate() {
        let start = token[0] as usize;
        for &unit in &text[previous_end..start] {
            match unit {
                0x2e | 0x21 | 0x3f | 0x0a => {
                    sentence_first = index as u32;
                    clause_first = sentence_first;
                }
                0x3b | 0x3a => clause_first = index as u32,
                _ => {}
            }
        }
        previous_end = token[1] as usize;
        token[0] = sentence_first;
        token[1] = clause_first;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_russian_ukrainian_and_ascii_keys() {
        let mut key = "ЁЛКА-ЇЄІҐ'ABC".as_bytes().to_vec();
        assert!(normalize_key(&mut key));
        assert_eq!(key, "елка-їєіґ'abc".as_bytes());
    }

    #[test]
    fn requests_fallback_for_keys_requiring_unicode_normalization() {
        for input in ["Е\u{308}лка", "İ", "can’t", "ΟΣ", "Ａ"] {
            assert!(!normalize_key(&mut input.as_bytes().to_vec()), "{input}");
        }
    }

    #[test]
    fn keeps_sentence_and_clause_boundaries_in_utf16() {
        let text = "😀one:два!три\nfour".encode_utf16().collect::<Vec<_>>();
        let mut tokens = [2, 5, 6, 9, 10, 13, 14, 18];
        scan_context(&text, &mut tokens);
        assert_eq!(tokens, [0, 0, 0, 1, 2, 2, 3, 3]);
    }
}
