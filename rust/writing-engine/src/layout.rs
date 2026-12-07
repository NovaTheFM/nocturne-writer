use crate::page_layout::{PageDimensions, page_breaks};
use std::cell::RefCell;

thread_local! {
    static GEOMETRY: RefCell<Vec<f64>> = const { RefCell::new(Vec::new()) };
}

#[unsafe(no_mangle)]
extern "C" fn prepare_geometry(length: usize) -> *mut f64 {
    GEOMETRY.with_borrow_mut(|data| {
        data.resize(length, 0.0);
        data.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
extern "C" fn plan_pages(
    origin: f64,
    page: u32,
    stride: f64,
    page_height: f64,
    padding_top: f64,
    padding_bottom: f64,
    check_top: bool,
) -> u32 {
    GEOMETRY.with_borrow_mut(|data| {
        let (result, lines) = data.split_at_mut(2);
        let (page, shift) = page_breaks(
            lines,
            origin,
            page,
            PageDimensions {
                stride,
                height: page_height,
                padding_top,
                padding_bottom,
            },
            check_top,
        );
        let mut count = 0;
        for index in 0..lines.len() / 2 {
            let height = lines[index * 2];
            if height > 0.5 {
                lines[count * 2] = index as f64;
                lines[count * 2 + 1] = height;
                count += 1;
            }
        }
        result[0] = shift;
        result[1] = count as f64;
        page
    })
}

#[unsafe(no_mangle)]
extern "C" fn merge_line_fragments() -> usize {
    GEOMETRY.with_borrow_mut(|data| {
        let mut output = 0;
        for input in (0..data.len()).step_by(3) {
            let top = data[input];
            let bottom = data[input + 1];
            if output >= 3 && top < data[output - 2] - 2.0 && bottom > data[output - 3] + 2.0 {
                data[output - 3] = data[output - 3].min(top);
                data[output - 2] = data[output - 2].max(bottom);
            } else {
                data.copy_within(input..input + 3, output);
                output += 3;
            }
        }
        output / 3
    })
}

#[cfg(target_arch = "wasm32")]
#[link(wasm_import_module = "nocturne_layout")]
unsafe extern "C" {
    fn glyph_bottom(index: u32) -> f64;
}

#[cfg(any(test, target_arch = "wasm32"))]
fn find_line_start(length: u32, top: f64, mut bottom_at: impl FnMut(u32) -> f64) -> u32 {
    let (mut left, mut right) = (0, length);
    while left < right {
        let middle = left + (right - left) / 2;
        if bottom_at(middle) <= top + 2.0 {
            left = middle + 1;
        } else {
            right = middle;
        }
    }
    left
}

#[cfg(target_arch = "wasm32")]
#[unsafe(no_mangle)]
extern "C" fn measured_line_start(length: u32, top: f64) -> u32 {
    find_line_start(length, top, |index| {
        // SAFETY: The host installs a synchronous DOM measurement callback for this call.
        unsafe { glyph_bottom(index) }
    })
}

#[unsafe(no_mangle)]
extern "C" fn viewport_window(
    paragraph: bool,
    viewport_top: f64,
    viewport_height: f64,
    origin: f64,
    stride: f64,
    previous_stride: f64,
) {
    GEOMETRY.with_borrow_mut(|data| {
        let (output, items) = data.split_at_mut(3);
        let (first, last, prefix) = if paragraph {
            let first_page = ((viewport_top / stride).floor() - 2.0).max(0.0) as usize;
            let last_page = (((viewport_top + viewport_height) / stride).ceil() + 2.0) as usize;
            let first = first_page.min(items.len() - 2);
            let last = (first + 1).max(last_page).min(items.len() - 1);
            (first, last, first as f64 * stride)
        } else {
            let scale = stride / previous_stride;
            let first = items
                .as_chunks::<2>()
                .0
                .iter()
                .position(|block| {
                    block[0] * scale + block[1] * scale >= viewport_top - origin - 2.0 * stride
                })
                .unwrap_or(items.len() / 2 - 1);
            let mut last = first + 1;
            while last < items.len() / 2
                && items[last * 2] * scale < viewport_top - origin + viewport_height + 2.0 * stride
            {
                last += 1;
            }
            (first, last, items[first * 2] * scale)
        };
        output.copy_from_slice(&[first as f64, last as f64, prefix]);
    });
}

#[unsafe(no_mangle)]
extern "C" fn visible_wraps(count: usize, top: f64, bottom: f64) {
    GEOMETRY.with_borrow_mut(|data| {
        let (output, values) = data.split_at_mut(2);
        let (wraps, breaks) = values.split_at(count * 4);
        let breaks = breaks.as_chunks::<2>().0;
        let mut current_break = 0;
        let mut shift = 0.0;
        let (mut first, mut last) = (count, count);
        for (index, &[from, to, start, end]) in wraps.as_chunks::<4>().0.iter().enumerate() {
            while current_break < breaks.len() && breaks[current_break][0] <= from {
                shift += breaks[current_break][1];
                current_break += 1;
            }
            let start = start + shift;
            if start > bottom {
                break;
            }
            while current_break < breaks.len() && breaks[current_break][0] < to {
                shift += breaks[current_break][1];
                current_break += 1;
            }
            if end + shift >= top {
                first = first.min(index);
                last = index + 1;
            }
        }
        output.copy_from_slice(&[first as f64, last as f64]);
    });
}

pub(super) fn reset() {
    GEOMETRY.with_borrow_mut(Vec::clear);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_first_measured_glyph_on_the_line() {
        let bottoms = [8.0, 8.0, 16.0, 16.0, 24.0];
        assert_eq!(find_line_start(5, 8.0, |i| bottoms[i as usize]), 2);
        assert_eq!(find_line_start(5, 25.0, |i| bottoms[i as usize]), 5);
    }
}
