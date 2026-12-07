use std::cell::RefCell;
use std::ptr;

#[derive(Default)]
struct InlineText {
    text: TextBuffer,
    insert: Vec<u16>,
}

#[derive(Default)]
struct TextBuffer {
    units: Vec<u16>,
    gap_start: usize,
    gap_end: usize,
}

impl TextBuffer {
    fn prepare(&mut self, length: usize) -> *mut u16 {
        self.units.resize(length, 0);
        self.gap_start = length;
        self.gap_end = length;
        self.units.as_mut_ptr()
    }

    fn move_gap(&mut self, position: usize) {
        let gap = self.gap_end - self.gap_start;
        if gap > 0 {
            if position < self.gap_start {
                self.units
                    .copy_within(position..self.gap_start, position + gap);
            } else if position > self.gap_start {
                self.units
                    .copy_within(self.gap_end..position + gap, self.gap_start);
            }
        }
        self.gap_start = position;
        self.gap_end = position + gap;
    }

    fn replace(&mut self, from: usize, to: usize, insert: &[u16]) -> *const u16 {
        let length = self.units.len() - (self.gap_end - self.gap_start);
        if from > to || to > length {
            return ptr::null();
        }
        self.move_gap(from);
        self.gap_end += to - from;

        let gap = self.gap_end - self.gap_start;
        if insert.len() > gap {
            let extra = (insert.len() - gap).max(64).max(self.units.len() / 2);
            let end = self.units.len();
            self.units.resize(end + extra, 0);
            self.units
                .copy_within(self.gap_end..end, self.gap_end + extra);
            self.gap_end += extra;
        }
        self.gap_start += insert.len();
        self.units[from..self.gap_start].copy_from_slice(insert);
        self.units.as_ptr().wrapping_add(from)
    }
}

thread_local! {
    static INLINE: RefCell<InlineText> = RefCell::new(InlineText::default());
}

#[unsafe(no_mangle)]
extern "C" fn prepare_inline_text(length: usize) -> *mut u16 {
    INLINE.with_borrow_mut(|inline| inline.text.prepare(length))
}

#[unsafe(no_mangle)]
extern "C" fn prepare_inline_insert(length: usize) -> *mut u16 {
    INLINE.with_borrow_mut(|inline| {
        inline.insert.resize(length, 0);
        inline.insert.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
extern "C" fn replace_inline(from: usize, to: usize) -> *const u16 {
    INLINE.with_borrow_mut(|inline| inline.text.replace(from, to, &inline.insert))
}

#[unsafe(no_mangle)]
extern "C" fn replace_inline_unit(from: usize, to: usize, unit: i32) -> i32 {
    INLINE.with_borrow_mut(|inline| {
        let units = [unit as u16];
        let insert = if unit < 0 { &[][..] } else { &units[..] };
        if inline.text.replace(from, to, insert).is_null() {
            -1
        } else if unit < 0 {
            0
        } else {
            i32::from(inline.text.units[from])
        }
    })
}

pub(super) fn reset() {
    INLINE.with_borrow_mut(|inline| *inline = InlineText::default());
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preserves_units_when_replacing_inside_surrogate_pairs() {
        let mut text = TextBuffer::default();
        let mut reference = vec![0x42, 0xd83c, 0xdf19, 0x76];
        text.prepare(reference.len());
        text.units.copy_from_slice(&reference);

        for (from, to, insert) in [
            (2, 2, vec![0xe000, 0xfeff]),
            (0, 3, vec![]),
            (2, 3, vec![0x41]),
            (3, 3, vec![0x7b; 200]),
            (1, 2, vec![0xd800]),
        ] {
            let patch = text.replace(from, to, &insert);
            reference.splice(from..to, insert.iter().copied());
            assert_eq!(patch, text.units.as_ptr().wrapping_add(from));
            assert_eq!(&text.units[from..text.gap_start], insert.as_slice());
            assert_eq!(
                [&text.units[..text.gap_start], &text.units[text.gap_end..]].concat(),
                reference
            );
        }
        assert!(text.replace(500, 501, &[]).is_null());
    }
}
