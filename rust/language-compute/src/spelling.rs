use crate::{KEY_BYTES, bridge::OUTPUT};
use std::cell::RefCell;

thread_local! {
    static DICTIONARIES: RefCell<[Option<Dictionary>; 3]> = const { RefCell::new([None, None, None]) };
}

struct Dictionary {
    bytes: Vec<u8>,
    arcs_start: usize,
    root: usize,
}

impl Dictionary {
    fn new(bytes: Vec<u8>) -> Option<Self> {
        if !bytes.starts_with(b"\x5cfsa\xc6") {
            return None;
        }
        let arcs_start = 8 + usize::from(*bytes.get(7)?);
        if arcs_start >= bytes.len() {
            return None;
        }
        let mut dictionary = Self {
            bytes,
            arcs_start,
            root: 0,
        };
        dictionary.root = dictionary.destination(0)?;
        Some(dictionary)
    }

    fn arcs(&self) -> &[u8] {
        &self.bytes[self.arcs_start..]
    }

    fn after_arc(&self, mut arc: usize) -> Option<usize> {
        let arcs = self.arcs();
        let flag = *arcs.get(arc)?;
        arc += if flag & 31 == 0 { 2 } else { 1 };
        if flag & 128 == 0 {
            while *arcs.get(arc)? & 128 != 0 {
                arc += 1;
            }
            arc += 1;
        }
        Some(arc)
    }

    fn destination(&self, mut arc: usize) -> Option<usize> {
        let arcs = self.arcs();
        let flag = *arcs.get(arc)?;
        if flag & 128 != 0 {
            while arcs.get(arc)? & 64 == 0 {
                arc = self.after_arc(arc)?;
            }
            return self.after_arc(arc);
        }
        arc += if flag & 31 == 0 { 2 } else { 1 };
        let mut result = 0u32;
        for shift in (0..35).step_by(7) {
            let byte = *arcs.get(arc)?;
            result |= u32::from(byte & 127) << shift;
            if byte & 128 == 0 {
                break;
            }
            arc += 1;
        }
        Some(result as usize)
    }

    fn contains(&self, input: &[u8]) -> bool {
        if input.is_empty() {
            return false;
        }
        let arcs = self.arcs();
        let mut node = self.root;
        for (index, byte) in input.iter().enumerate() {
            let mut arc = node;
            while arc != 0 {
                let Some(&flag) = arcs.get(arc) else {
                    return false;
                };
                let code = (flag & 31) as usize;
                let label = if code != 0 {
                    self.bytes.get(8 + code)
                } else {
                    arcs.get(arc + 1)
                };
                if label == Some(byte) {
                    break;
                }
                arc = if flag & 64 != 0 {
                    0
                } else {
                    self.after_arc(arc).unwrap_or(0)
                };
            }
            if arc == 0 {
                return false;
            }
            if index + 1 == input.len() {
                return arcs[arc] & 32 != 0;
            }
            node = self.destination(arc).unwrap_or(0);
        }
        false
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn register_spelling_dictionary(index: usize, length: usize) -> bool {
    KEY_BYTES.with_borrow(|buffer| {
        DICTIONARIES.with_borrow_mut(|dictionaries| {
            dictionaries[index] = Dictionary::new(buffer[..length].to_vec());
            dictionaries[index].is_some()
        })
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn spelling_edits(index: usize, length: usize) -> i32 {
    KEY_BYTES.with_borrow(|buffer| {
        DICTIONARIES.with_borrow(|dictionaries| {
            let (Ok(word), Some(dictionary)) =
                (std::str::from_utf8(&buffer[..length]), &dictionaries[index])
            else {
                return -1;
            };
            OUTPUT.with_borrow_mut(|output| {
                output.clear();
                let alphabet = match index {
                    0 => "абвгдежзийклмнопрстуфхцчшщъыьэюя'-",
                    1 => "абвгґдеєжзиіїйклмнопрстуфхцчшщьюя'-",
                    _ => "abcdefghijklmnopqrstuvwxyz'-",
                };
                let original: Vec<char> = word.chars().collect();
                let length = original.len();
                if length < 3 {
                    return 0;
                }
                let mut candidate = original.clone();
                let mut utf8 = String::with_capacity(word.len() + 4);
                let mut apostrophes = String::new();
                let mut emit = |candidate: &[char]| {
                    utf8.clear();
                    utf8.extend(candidate);
                    let found = dictionary.contains(utf8.as_bytes())
                        || utf8.contains('\'') && {
                            apostrophes.clear();
                            apostrophes.extend(
                                candidate
                                    .iter()
                                    .map(|&ch| if ch == '\'' { '’' } else { ch }),
                            );
                            dictionary.contains(apostrophes.as_bytes())
                        };
                    output.push(u8::from(found) + b'0');
                    output.extend_from_slice(utf8.as_bytes());
                    output.push(0);
                };
                if length == 3 {
                    for position in 0..2 {
                        candidate.swap(position, position + 1);
                        emit(&candidate);
                        candidate.swap(position, position + 1);
                    }
                    return output.len() as i32;
                }
                for position in 0..=length {
                    if position < length {
                        let removed = candidate.remove(position);
                        emit(&candidate);
                        candidate.insert(position, removed);
                    } else {
                        emit(&candidate);
                    }
                    if position + 1 < length {
                        candidate.swap(position, position + 1);
                        emit(&candidate);
                        candidate.swap(position, position + 1);
                    }
                    for letter in alphabet.chars() {
                        candidate.insert(position, letter);
                        emit(&candidate);
                        candidate.remove(position);
                        if position < length {
                            candidate[position] = letter;
                            emit(&candidate);
                            candidate[position] = original[position];
                        }
                    }
                }
                output.len() as i32
            })
        })
    })
}
