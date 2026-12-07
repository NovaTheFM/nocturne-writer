fn quote_opens(previous: u32) -> bool {
    matches!(previous, 0x09..=0x0d | 0x20 | 0x28 | 0x2d | 0x5b | 0x7b | 0xa0 | 0x1680
        | 0x2000..=0x200a | 0x2013 | 0x2014 | 0x2028 | 0x2029 | 0x202f | 0x205f | 0x3000 | 0xfeff)
}

#[unsafe(no_mangle)]
extern "C" fn smart_input(typed: u32, previous: u32, penultimate: u32, flags: u32) -> u32 {
    let smart = flags & 1 != 0;
    match typed {
        0x2d if (smart || flags & 2 != 0) && previous == 0x2d => 1,
        0x2e if smart && previous == 0x2e && penultimate == 0x2e => 2,
        0x22 if smart && (previous == u32::MAX || quote_opens(previous)) => 3,
        0x22 if smart => 4,
        0x20 if flags & 4 != 0 && previous == 0x2d && penultimate == 0x20 => 5,
        _ => 0,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn picks_legacy_punctuation_and_javascript_whitespace_boundaries() {
        assert_eq!(smart_input(0x2d, 0x2d, 0x20, 2), 1);
        assert_eq!(smart_input(0x2e, 0x2e, 0x2e, 1), 2);
        assert_eq!(smart_input(0x22, u32::MAX, u32::MAX, 1), 3);
        assert_eq!(smart_input(0x22, 0xfeff, 0x22, 1), 3);
        assert_eq!(smart_input(0x22, 0x85, 0x20, 1), 4);
        assert_eq!(smart_input(0x20, 0x2d, 0x20, 4), 5);
        assert_eq!(smart_input(0x20, 0x2d, 0x20, 1), 0);
    }
}
