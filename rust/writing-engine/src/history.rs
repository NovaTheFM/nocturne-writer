const HISTORY: u32 = 1;
const HAS_STEPS: u32 = 2;
const APPENDED: u32 = 4;
const APPENDED_HISTORY: u32 = 8;
const REDO: u32 = 16;
const RECORD: u32 = 32;
const REBASED: u32 = 64;
const SAME_COMPOSITION: u32 = 128;

#[cfg(target_arch = "wasm32")]
#[link(wasm_import_module = "nocturne_history")]
unsafe extern "C" {
    fn host(action: u32, index: u32, extra: u32) -> u32;
}

#[cfg(target_arch = "wasm32")]
fn call(action: u32, index: u32, extra: u32) -> u32 {
    // SAFETY: Each call runs synchronously against the history objects supplied by the host.
    unsafe { host(action, index, extra) }
}

#[cfg(target_arch = "wasm32")]
#[unsafe(no_mangle)]
extern "C" fn history_route(flags: u32, previous: f64, time: f64, delay: f64) -> u32 {
    if flags & HISTORY != 0 {
        0
    } else if flags & HAS_STEPS == 0 {
        1
    } else if flags & APPENDED_HISTORY != 0 {
        if flags & REDO != 0 { 2 } else { 3 }
    } else if flags & RECORD != 0 {
        let new_group = previous == 0.0
            || flags & (APPENDED | SAME_COMPOSITION) == 0
                && (previous < time - delay || call(0, 0, 0) == 0);
        if new_group { 5 } else { 4 }
    } else if flags & REBASED != 0 {
        6
    } else {
        7
    }
}

#[cfg(target_arch = "wasm32")]
#[unsafe(no_mangle)]
extern "C" fn history_pop(length: u32, preserve: bool) -> u32 {
    // The host stores persistent steps and selection bookmarks. Rust controls the
    // order in which the inverse edits and their position maps are replayed.
    let Some(end) = (0..length).rev().find(|&index| call(0, index, 0) != 0) else {
        return 0;
    };
    let mut remap = preserve;
    if remap {
        call(2, end, length);
    }
    for index in (end..length).rev() {
        if call(1, index, 0) == 0 {
            if !remap {
                call(2, end, index + 1);
                remap = true;
            }
            call(3, index, 0);
            continue;
        }
        call(if remap { 4 } else { 5 }, index, 0);
    }
    call(6, end, u32::from(remap));
    1
}

#[cfg(target_arch = "wasm32")]
#[unsafe(no_mangle)]
extern "C" fn history_add(length: u32, events: u32, depth: u32, selection: bool) -> u32 {
    for index in 0..length {
        call(0, index, u32::from(selection && index == 0));
    }
    let mut count = events + u32::from(selection && length > 0);
    let overflow = count.saturating_sub(depth);
    if overflow > 20 {
        call(1, overflow, 0);
        count -= overflow;
    }
    count
}
