use std::cell::RefCell;

#[derive(Debug)]
struct Mapped {
    position: i64,
    deleted: u8,
    recovery: Option<(usize, i64)>,
}

struct StepMap<'a> {
    inverted: bool,
    ranges: &'a [f64],
}

impl StepMap<'_> {
    fn map(&self, position: i64, assoc: i32) -> Mapped {
        let mut diff = 0;
        for (index, &[raw, old, new]) in self.ranges.as_chunks::<3>().0.iter().enumerate() {
            let (old, new) = if self.inverted {
                (new as i64, old as i64)
            } else {
                (old as i64, new as i64)
            };
            let start = raw as i64 - if self.inverted { diff } else { 0 };
            if start > position {
                break;
            }
            let end = start + old;
            if position <= end {
                let side = if old == 0 {
                    assoc
                } else if position == start {
                    -1
                } else if position == end {
                    1
                } else {
                    assoc
                };
                let at_boundary = position == if assoc < 0 { start } else { end };
                let deleted = if position == start {
                    2
                } else if position == end {
                    1
                } else {
                    4
                };
                return Mapped {
                    position: start + diff + if side < 0 { 0 } else { new },
                    deleted: deleted | if at_boundary { 0 } else { 8 },
                    recovery: (!at_boundary).then_some((index, position - start)),
                };
            }
            diff += new - old;
        }
        Mapped {
            position: position + diff,
            deleted: 0,
            recovery: None,
        }
    }

    fn recover(&self, index: usize, offset: i64) -> i64 {
        let diff = if self.inverted {
            0
        } else {
            self.ranges.as_chunks::<3>().0[..index]
                .iter()
                .map(|range| range[2] as i64 - range[1] as i64)
                .sum()
        };
        self.ranges[index * 3] as i64 + offset + diff
    }
}

fn get_map<'a>(data: &'a [f64], index: usize) -> (StepMap<'a>, i64) {
    let start = data[index + 3] as usize;
    let length = data[start] as usize;
    (
        StepMap {
            inverted: data[start + 1] != 0.0,
            ranges: &data[start + 3..start + 3 + length],
        },
        data[start + 2] as i64,
    )
}

fn map_pipeline(data: &[f64], count: usize, mut position: i64, assoc: i32) -> Mapped {
    let mut deleted = 0;
    let mut index = 0;
    while index < count {
        let (map, mirror) = get_map(data, index);
        let result = map.map(position, assoc);
        if mirror > index as i64
            && (mirror as usize) < count
            && let Some((range, offset)) = result.recovery
        {
            let (inverse, _) = get_map(data, mirror as usize);
            position = inverse.recover(range, offset);
            index = mirror as usize + 1;
            continue;
        }
        position = result.position;
        deleted |= result.deleted;
        index += 1;
    }
    Mapped {
        position,
        deleted,
        recovery: None,
    }
}

thread_local! {
    static POSITIONS: RefCell<Vec<f64>> = const { RefCell::new(Vec::new()) };
}

#[unsafe(no_mangle)]
extern "C" fn prepare_mapping(length: usize) -> *mut f64 {
    POSITIONS.with_borrow_mut(|data| {
        data.resize(length, 0.0);
        data.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
extern "C" fn map_editor_span(
    start: f64,
    old: f64,
    new: f64,
    inverted: bool,
    position: f64,
    assoc: i32,
) -> f64 {
    let ranges = [start, old, new];
    StepMap {
        inverted,
        ranges: &ranges,
    }
    .map(position as i64, assoc)
    .position as f64
}

#[unsafe(no_mangle)]
extern "C" fn map_editor_position(count: usize, position: f64, assoc: i32, single: bool) -> f64 {
    POSITIONS.with_borrow_mut(|data| {
        let result = if single {
            get_map(data, 0).0.map(position as i64, assoc)
        } else {
            map_pipeline(data, count, position as i64, assoc)
        };
        data[0] = result.position as f64;
        data[1] = f64::from(result.deleted);
        data[2] = result.recovery.map_or(f64::NAN, |(index, offset)| {
            index as f64 + offset as f64 * 65536.0
        });
        data[0]
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recovers_mirrored_positions_beyond_wasm32_range() {
        let data = [
            0.0, 0.0, 0.0, 5.0, 11.0, 3.0, 0.0, 1.0, 10.0, 300000.0, 0.0, 3.0, 1.0, 0.0, 10.0,
            300000.0, 0.0,
        ];
        let result = map_pipeline(&data, 2, 250000, 1);
        assert_eq!(result.position, 250000);
        assert_eq!(result.deleted, 0);
    }
}
