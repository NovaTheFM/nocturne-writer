pub fn ranges(left: &[u16], right: &[u16], limit: usize, output: &mut Vec<u32>) -> bool {
    let limit = limit.min(left.len() + right.len()) as i32;
    let center = limit + 1;
    let slot = |k| (center + k) as usize;
    let mut vector = vec![-(1 << 30); (2 * limit + 3) as usize];
    vector[slot(1)] = 0;
    let mut trace = Vec::with_capacity(limit as usize + 1);
    let mut distance = None;
    for d in 0..=limit {
        trace.push(vector.clone());
        for k in (-d..=d).step_by(2) {
            let mut x = if down(&vector, center, k, d) {
                vector[slot(k + 1)]
            } else {
                vector[slot(k - 1)] + 1
            };
            let mut y = x - k;
            while (x as usize) < left.len()
                && (y as usize) < right.len()
                && left[x as usize] == right[y as usize]
            {
                x += 1;
                y += 1;
            }
            vector[slot(k)] = x;
            if x as usize >= left.len() && y as usize >= right.len() {
                distance = Some(d);
                break;
            }
        }
        if distance.is_some() {
            break;
        }
    }

    output.clear();
    let Some(distance) = distance else {
        return false;
    };
    let (mut x, mut y) = (left.len() as i32, right.len() as i32);
    let mut runs = Vec::with_capacity(2 * distance as usize + 1);
    for d in (0..=distance).rev() {
        let previous = &trace[d as usize];
        let k = x - y;
        let previous_k = if down(previous, center, k, d) {
            k + 1
        } else {
            k - 1
        };
        let previous_x = previous[slot(previous_k)].max(0);
        let previous_y = previous_x - previous_k;
        let equal = (x - previous_x).min(y - previous_y).max(0);
        if equal > 0 {
            x -= equal;
            y -= equal;
            runs.push([0, x as u32, equal as u32]);
        }
        if d == 0 {
            break;
        }
        if x == previous_x {
            y -= 1;
            runs.push([2, y as u32, 1]);
        } else {
            x -= 1;
            runs.push([1, x as u32, 1]);
        }
    }
    for run in runs.into_iter().rev() {
        output.extend(run);
    }
    true
}

fn down(vector: &[i32], center: i32, k: i32, distance: i32) -> bool {
    k == -distance
        || (k != distance && vector[(center + k - 1) as usize] < vector[(center + k + 1) as usize])
}

#[cfg(test)]
mod tests {
    use super::ranges;

    #[test]
    fn keeps_long_equal_spans_in_one_range() {
        let mut left = vec![b'x' as u16];
        left.extend(std::iter::repeat_n(0xd800, 5000));
        left.push(b'a' as u16);
        let mut right = left.clone();
        right[0] = b'y' as u16;
        right[5001] = b'b' as u16;
        let mut ranges_out = Vec::new();
        assert!(ranges(&left, &right, 4, &mut ranges_out));
        assert!(
            ranges_out
                .chunks_exact(3)
                .any(|range| range == [0, 1, 5000])
        );
        assert!(!ranges(&left, &right, 3, &mut ranges_out));
    }
}
