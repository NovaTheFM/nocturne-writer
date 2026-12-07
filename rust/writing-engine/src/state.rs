#[link(wasm_import_module = "nocturne_state")]
unsafe extern "C" {
    fn host(action: u32, index: u32, seen: u32) -> u32;
}

fn call(action: u32, index: u32, seen: u32) -> u32 {
    // SAFETY: The host supplies one synchronous callback scoped to this transaction.
    unsafe { host(action, index, seen) }
}

#[unsafe(no_mangle)]
extern "C" fn apply_editor_transaction(hooks: u32) -> u32 {
    if call(0, 0, 0) == 0 {
        return 0;
    }
    call(1, 0, 0);
    let mut total = 1;
    let mut seen = vec![0; hooks as usize];
    loop {
        let before = total;
        for (index, last) in seen.iter_mut().enumerate() {
            if *last < total && call(2, index as u32, *last) != 0 {
                total += 1;
            }
            *last = total;
        }
        if total == before {
            return total;
        }
    }
}
