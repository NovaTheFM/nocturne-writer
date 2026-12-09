use std::cell::RefCell;

const SKIP: f64 = 0.0;
const CARD: f64 = 1.0;
const DIVIDER: f64 = 2.0;
const GEOMETRY_STRIDE: usize = 5;
const MOTION_STRIDE: usize = 13;

// The stride is shared with the browser bridge. A slot equal to the row count means append.
fn insertion_slot(rows: &[[f64; GEOMETRY_STRIDE]], y: f64, dragged: usize) -> usize {
    let mut nearest = None;
    let mut distance = f64::INFINITY;
    for (index, &[kind, top, bottom, _, _]) in rows.iter().enumerate() {
        if kind != CARD && kind != DIVIDER {
            continue;
        }
        let gap = (top - y).max(y - bottom).max(0.0);
        if gap < distance {
            nearest = Some(index);
            distance = gap;
            if gap == 0.0 {
                break;
            }
        }
    }
    let Some(mut anchor) = nearest else {
        return dragged;
    };
    let [kind, top, _, height, row_top] = rows[anchor];
    let after = y >= top + height / 2.0;
    if kind == CARD {
        let mut next = anchor;
        loop {
            let sibling = if after {
                next + 1
            } else if let Some(index) = next.checked_sub(1) {
                index
            } else {
                break;
            };
            let Some(row) = rows.get(sibling) else {
                break;
            };
            next = sibling;
            if row[0] == SKIP {
                continue;
            }
            if row[0] != CARD || (row[4] - row_top).abs() > 2.0 {
                break;
            }
            anchor = sibling;
        }
    }
    anchor + usize::from(after)
}

fn moving_rows(inputs: &[[f64; MOTION_STRIDE]], output: &mut [u32]) -> (usize, bool) {
    let mut count = 0;
    let mut translations_only = true;
    for (index, row) in inputs.iter().enumerate() {
        let [
            _,
            _,
            width,
            height,
            _,
            _,
            _,
            _,
            new_width,
            new_height,
            _,
            _,
            active,
        ] = *row;
        if active != 0.0 || row[..4] != row[6..10] {
            translations_only &= active < 2.0 && width == new_width && height == new_height;
            output[count] = index as u32;
            count += 1;
        }
    }
    (count, translations_only)
}

fn same_translation(row: &[f64; MOTION_STRIDE]) -> bool {
    // FLIP's full matrix uses integer offsets. The fast path uses the viewport
    // rectangle, so its displacement must match the offset displacement exactly.
    let [
        left,
        top,
        _,
        _,
        offset_left,
        offset_top,
        new_left,
        new_top,
        _,
        _,
        new_offset_left,
        new_offset_top,
        _,
    ] = *row;
    new_left - left == new_offset_left - offset_left && new_top - top == new_offset_top - offset_top
}

#[derive(Default)]
struct Buffers {
    input: Vec<f64>,
    indices: Vec<u32>,
}

thread_local! {
    static BUFFERS: RefCell<Buffers> = RefCell::new(Buffers::default());
}

#[unsafe(no_mangle)]
pub extern "C" fn divider_input(count: usize) -> *mut f64 {
    BUFFERS.with_borrow_mut(|buffers| {
        buffers.input.resize(count * MOTION_STRIDE, 0.0);
        buffers.input.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn divider_insert(count: usize, dragged: usize, y: f64) -> usize {
    BUFFERS.with_borrow(|buffers| {
        let rows = &buffers.input[..count * GEOMETRY_STRIDE];
        insertion_slot(rows.as_chunks().0, y, dragged)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn divider_moving(count: usize) -> usize {
    BUFFERS.with_borrow_mut(|buffers| {
        buffers.indices.resize(count, 0);
        let rows = &buffers.input[..count * MOTION_STRIDE];
        let (count, translations_only) = moving_rows(rows.as_chunks().0, &mut buffers.indices);
        count * 2 + usize::from(translations_only)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn divider_indices() -> *const u32 {
    BUFFERS.with_borrow(|buffers| buffers.indices.as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn divider_same_translation(count: usize) -> bool {
    BUFFERS.with_borrow(|buffers| {
        let rows = buffers.input.as_chunks::<MOTION_STRIDE>().0;
        buffers.indices[..count]
            .iter()
            .all(|&index| same_translation(&rows[index as usize]))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prefers_the_first_visual_match_and_snaps_to_the_whole_layout_row() {
        let rows = [
            [CARD, 24.125, 124.125, 100.0, 24.0],
            [SKIP, 0.0, 0.0, 0.0, 0.0],
            [CARD, 28.0, 128.0, 100.0, 26.0],
            [SKIP, 0.0, 0.0, 0.0, 0.0],
            [DIVIDER, 145.0, 179.0, 34.0, 145.0],
            [-1.0, 0.0, 0.0, 0.0, 0.0],
        ];
        assert_eq!(insertion_slot(&rows, 74.124, 3), 0);
        assert_eq!(insertion_slot(&rows, 74.125, 3), 3);
        assert_eq!(insertion_slot(&rows, 162.0, 3), 5);
        assert_eq!(insertion_slot(&rows[1..2], 0.0, 0), 0);
    }

    #[test]
    fn includes_fractional_changes_and_in_flight_cards() {
        let rows = [
            [
                1.0, 2.0, 3.0, 4.0, 1.0, 2.0, 1.0, 2.0, 3.0, 4.0, 1.0, 2.0, 0.0,
            ],
            [
                1.0, 2.0, 3.0, 4.0, 1.0, 2.0, 1.0, 2.015625, 3.0, 4.0, 1.0, 2.0, 0.0,
            ],
            [
                1.0, 2.0, 3.0, 4.0, 1.0, 2.0, 1.0, 2.0, 3.0, 4.0, 1.0, 2.0, 2.0,
            ],
        ];
        let mut output = [0; 3];
        let (count, translations_only) = moving_rows(&rows, &mut output);
        assert_eq!(&output[..count], &[1, 2]);
        assert!(!translations_only);
        assert!(!same_translation(&rows[1]));
        let settled = [[
            1.125, 2.25, 3.0, 4.0, 1.0, 2.0, 1.125, 25.25, 3.0, 4.0, 1.0, 25.0, 0.0,
        ]];
        assert_eq!(moving_rows(&settled, &mut output), (1, true));
        assert!(same_translation(&settled[0]));
    }
}
