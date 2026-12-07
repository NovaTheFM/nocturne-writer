use std::cell::RefCell;

use crate::{
    TEXT,
    bridge::{FLOATS, NUMBERS, RANGES},
};

fn occurrences(haystack: &[u16], needle: &[u16], mut push: impl FnMut(usize) -> bool) -> bool {
    let Some(&first) = needle.first() else {
        return true;
    };
    let mut start = 0;
    while start + needle.len() <= haystack.len() {
        let end = haystack.len() - needle.len() + 1;
        let Some(offset) = haystack[start..end]
            .iter()
            .position(|&value| value == first)
        else {
            break;
        };
        start += offset;
        if haystack[start..].starts_with(needle) {
            if push(start) {
                return true;
            }
            start += needle.len();
        } else {
            start += 1;
        }
    }
    false
}

#[unsafe(no_mangle)]
pub extern "C" fn search_batch(rows: usize, all_terms: bool) -> usize {
    TEXT.with_borrow(|text| {
        NUMBERS.with_borrow(|lengths| {
            RANGES.with_borrow_mut(|out| {
                out.clear();
                let (row_lengths, term_lengths) = lengths.split_at(rows);
                let mut offset = row_lengths
                    .iter()
                    .map(|&length| length as usize)
                    .sum::<usize>();
                let terms: Vec<&[u16]> = term_lengths
                    .iter()
                    .map(|&length| {
                        let start = offset;
                        offset += length as usize;
                        &text[start..offset]
                    })
                    .collect();
                offset = 0;
                for (index, &row_length) in row_lengths.iter().enumerate() {
                    let row = &text[offset..offset + row_length as usize];
                    offset += row_length as usize;
                    if all_terms {
                        if terms
                            .iter()
                            .all(|needle| occurrences(row, needle, |_| true))
                        {
                            out.push(index as u32);
                        }
                    } else {
                        for (term, needle) in terms.iter().enumerate() {
                            if needle.is_empty() {
                                continue;
                            }
                            occurrences(row, needle, |start| {
                                out.extend([index as u32, term as u32, start as u32]);
                                false
                            });
                        }
                    }
                }
                out.len()
            })
        })
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn calculate_breaks(
    origin: f64,
    mut page: u32,
    stride: f64,
    page_height: f64,
    padding_top: f64,
    padding_bottom: f64,
    check_top: bool,
) -> u32 {
    FLOATS.with_borrow_mut(|lines| {
        let mut shift = 0.0;
        for line in lines.as_chunks_mut::<2>().0 {
            let [top, bottom] = *line;
            let page_top = f64::from(page) * stride;
            let spill = origin + bottom + shift > page_top + page_height - padding_bottom + 0.5;
            let mut height = 0.0;
            if spill || check_top && origin + top + shift < page_top + padding_top - 0.5 {
                if spill {
                    page += 1;
                }
                height = f64::from(page) * stride + padding_top - origin - top - shift;
                if height > 0.5 {
                    shift += height;
                }
            }
            line[0] = height;
        }
        page
    })
}

thread_local! {
    static CANVAS_RECTS: RefCell<Vec<f64>> = const { RefCell::new(Vec::new()) };
}

#[unsafe(no_mangle)]
pub extern "C" fn prepare_canvas(length: usize) -> *mut f64 {
    CANVAS_RECTS.with_borrow_mut(|rects| {
        rects.resize(length, 0.0);
        rects.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn canvas_cull(x: f64, y: f64, zoom: f64, width: f64, height: f64) -> usize {
    CANVAS_RECTS.with_borrow(|rectangles| {
        RANGES.with_borrow_mut(|visible| {
            visible.clear();
            for &[left, top, w, h] in rectangles.as_chunks::<4>().0 {
                let left = left * zoom + x;
                let top = top * zoom + y;
                visible.push(u32::from(
                    !(left > width + 260.0
                        || top > height + 260.0
                        || left + w * zoom < -260.0
                        || top + h * zoom < -260.0),
                ));
            }
            visible.len()
        })
    })
}
