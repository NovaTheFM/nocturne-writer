use crate::{KEY_BYTES, TEXT, diff, io, manuscript};
use std::cell::RefCell;

thread_local! {
    pub static NUMBERS: RefCell<Vec<u32>> = const { RefCell::new(Vec::new()) };
    pub static RANGES: RefCell<Vec<u32>> = const { RefCell::new(Vec::new()) };
    pub static FLOATS: RefCell<Vec<f64>> = const { RefCell::new(Vec::new()) };
    pub static OUTPUT: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}

#[unsafe(no_mangle)]
pub extern "C" fn prepare_numbers(length: usize) -> *mut u32 {
    NUMBERS.with_borrow_mut(|buffer| {
        buffer.resize(length, 0);
        buffer.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn prepare_floats(length: usize) -> *mut f64 {
    FLOATS.with_borrow_mut(|buffer| {
        buffer.resize(length, 0.0);
        buffer.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn result_ranges() -> *const u32 {
    RANGES.with_borrow(|buffer| buffer.as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn result_bytes() -> *const u8 {
    OUTPUT.with_borrow(|buffer| buffer.as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn manuscript_inline_text(length: usize) -> i32 {
    KEY_BYTES.with_borrow(|input| {
        OUTPUT.with_borrow_mut(|output| {
            output.clear();
            input
                .get(..length)
                .and_then(|html| manuscript::inline_text(html, output))
                .map_or(-1, |()| output.len() as i32)
        })
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn manuscript_word_count(length: usize) -> i32 {
    KEY_BYTES.with_borrow(|input| {
        input
            .get(..length)
            .and_then(|bytes| std::str::from_utf8(bytes).ok())
            .and_then(manuscript::word_count)
            .unwrap_or(-1)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn text_diff(left_length: usize, limit: usize) -> i32 {
    TEXT.with_borrow(|text| {
        RANGES.with_borrow_mut(|ranges| {
            let (left, right) = text.split_at(left_length);
            if diff::ranges(left, right, limit, ranges) {
                ranges.len() as i32
            } else {
                -1
            }
        })
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn make_zip(length: usize) -> usize {
    KEY_BYTES.with_borrow(|input| {
        NUMBERS.with_borrow(|sizes| {
            OUTPUT.with_borrow_mut(|output| {
                io::zip(&input[..length], sizes, output);
                output.len()
            })
        })
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn base64_encode(length: usize) -> usize {
    KEY_BYTES.with_borrow(|input| {
        OUTPUT.with_borrow_mut(|output| {
            io::encode_base64(&input[..length], output);
            output.len()
        })
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn base64_decode(length: usize) -> i32 {
    KEY_BYTES.with_borrow(|input| {
        OUTPUT.with_borrow_mut(|output| {
            io::decode_base64(&input[..length], output).map_or(-1, |_| output.len() as i32)
        })
    })
}
