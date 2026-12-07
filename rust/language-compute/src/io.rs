const CRC_TABLE: [u32; 256] = {
    let mut table = [0; 256];
    let mut index = 0;
    while index < table.len() {
        let mut value = index as u32;
        let mut bit = 0;
        while bit < 8 {
            value = (value >> 1) ^ (0xedb88320 & 0u32.wrapping_sub(value & 1));
            bit += 1;
        }
        table[index] = value;
        index += 1;
    }
    table
};

pub fn crc32(data: &[u8]) -> u32 {
    !data.iter().fold(u32::MAX, |crc, &byte| {
        (crc >> 8) ^ CRC_TABLE[(crc as u8 ^ byte) as usize]
    })
}

fn write_u16s(output: &mut Vec<u8>, values: &[u16]) {
    for value in values {
        output.extend_from_slice(&value.to_le_bytes());
    }
}

fn write_u32s(output: &mut Vec<u8>, values: &[u32]) {
    for value in values {
        output.extend_from_slice(&value.to_le_bytes());
    }
}

pub fn zip(data: &[u8], sizes: &[u32], output: &mut Vec<u8>) {
    output.clear();
    output.reserve(data.len() + 22 + sizes.len() * 42);
    let mut entries = Vec::with_capacity(sizes.len() / 2);
    let mut input = data;
    for &[name_size, size] in sizes.as_chunks::<2>().0 {
        let (name, remaining) = input.split_at(name_size as usize);
        let (file, remaining) = remaining.split_at(size as usize);
        input = remaining;
        let offset = output.len() as u32;
        let crc = crc32(file);
        entries.push((name, crc, size, offset));

        write_u32s(output, &[0x04034b50]);
        write_u16s(output, &[20, 0, 0, 0, 0]);
        write_u32s(output, &[crc, size, size]);
        write_u16s(output, &[name_size as u16, 0]);
        output.extend_from_slice(name);
        output.extend_from_slice(file);
    }
    let central = output.len() as u32;
    let entries_count = entries.len() as u16;
    for (name, crc, size, offset) in entries {
        write_u32s(output, &[0x02014b50]);
        write_u16s(output, &[20, 20, 0, 0, 0, 0]);
        write_u32s(output, &[crc, size, size]);
        write_u16s(output, &[name.len() as u16, 0, 0, 0, 0]);
        write_u32s(output, &[0, offset]);
        output.extend_from_slice(name);
    }
    let central_size = output.len() as u32 - central;
    write_u32s(output, &[0x06054b50]);
    write_u16s(output, &[0, 0, entries_count, entries_count]);
    write_u32s(output, &[central_size, central]);
    write_u16s(output, &[0]);
}

const BASE64: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

pub fn encode_base64(input: &[u8], output: &mut Vec<u8>) {
    output.clear();
    output.reserve(input.len().div_ceil(3) * 4);
    let (blocks, tail) = input.as_chunks::<3>();
    for &[a, b, c] in blocks {
        output.extend([
            BASE64[(a >> 2) as usize],
            BASE64[((a & 3) << 4 | b >> 4) as usize],
            BASE64[((b & 15) << 2 | c >> 6) as usize],
            BASE64[(c & 63) as usize],
        ]);
    }
    if let Some(&a) = tail.first() {
        let b = tail.get(1).copied().unwrap_or_default();
        output.extend([
            BASE64[(a >> 2) as usize],
            BASE64[((a & 3) << 4 | b >> 4) as usize],
            if tail.len() == 2 {
                BASE64[((b & 15) << 2) as usize]
            } else {
                b'='
            },
            b'=',
        ]);
    }
}

fn sextet(byte: u8) -> Option<u8> {
    match byte {
        b'A'..=b'Z' => Some(byte - b'A'),
        b'a'..=b'z' => Some(byte - b'a' + 26),
        b'0'..=b'9' => Some(byte - b'0' + 52),
        b'+' => Some(62),
        b'/' => Some(63),
        _ => None,
    }
}

pub fn decode_base64(input: &[u8], output: &mut Vec<u8>) -> Option<()> {
    output.clear();
    output.reserve(input.len() / 4 * 3 + 2);
    let mut bits = 0u32;
    let mut count = 0;
    let mut padding = 0;
    for &byte in input {
        match byte {
            b' ' | b'\t' | b'\r' | b'\n' | 0x0c => continue,
            b'=' => {
                padding += 1;
                continue;
            }
            _ => {}
        }
        if padding != 0 {
            return None;
        }
        bits = (bits << 6) | u32::from(sextet(byte)?);
        count += 1;
        match count % 4 {
            2 => output.push((bits >> 4) as u8),
            3 => output.push((bits >> 2) as u8),
            0 => output.push(bits as u8),
            _ => {}
        }
    }
    if count % 4 == 1 || padding > 2 || padding != 0 && (count + padding) % 4 != 0 {
        return None;
    }
    Some(())
}
