import { languageCompute, loadLanguageCompute } from './language-data/language-compute.js';

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
void loadLanguageCompute();

const manuscriptWordFallback = /[^\u0000-\u007f\u00a0\u00ab\u00bb\u0300-\u036f\u0400-\u052f\u2000-\u206f\ufeff]/;

function writeManuscriptText(engine, value) {
  const capacity = value.length * 3;
  const address = engine.prepare_keys(capacity);
  return encoder.encodeInto(value, new Uint8Array(engine.memory.buffer, address, capacity)).written;
}

export function extractManuscriptText(html) {
  const engine = languageCompute();
  if (!engine?.manuscript_inline_text || typeof html !== 'string' || html.length > 1048576
      || !(html.isWellFormed?.() ?? !/[\uD800-\uDFFF]/u.test(html))) return null;
  const length = engine.manuscript_inline_text(writeManuscriptText(engine, html));
  if (length < 0) return null;
  return decoder.decode(new Uint8Array(engine.memory.buffer, engine.result_bytes(), length));
}

export function countManuscriptWords(text) {
  const engine = languageCompute();
  if (!engine?.manuscript_word_count || typeof text !== 'string' || text.length < 8192
      || text.length > 4194304 || manuscriptWordFallback.test(text)) return null;
  const count = engine.manuscript_word_count(writeManuscriptText(engine, text));
  return count < 0 ? null : count;
}

export function diffRanges(left, right, limit) {
  const engine = languageCompute();
  if (!engine?.text_diff || !Number.isInteger(limit) || limit < 0 || limit > 256 || left.length + right.length < 512) return null;
  const address = engine.prepare_text(left.length + right.length);
  const input = new Uint16Array(engine.memory.buffer, address, left.length + right.length);
  for (let index = 0; index < left.length; index++) input[index] = left.charCodeAt(index);
  for (let index = 0; index < right.length; index++) input[left.length + index] = right.charCodeAt(index);
  const length = engine.text_diff(left.length, limit);
  return length < 0 ? [] : new Uint32Array(engine.memory.buffer, engine.result_ranges(), length);
}

export function buildStoredZip(files) {
  const engine = languageCompute();
  if (!engine?.make_zip) return null;
  const entries = Object.entries(files).map(([name, content]) => [name, content === undefined ? '' : String(content)]);
  const capacity = entries.reduce((size, [name, content]) => size + (name.length + content.length) * 3, 0);
  const address = engine.prepare_keys(capacity);
  const sizesAddress = engine.prepare_numbers(entries.length * 2);
  const memory = engine.memory.buffer, input = new Uint8Array(memory, address, capacity);
  const sizes = new Uint32Array(memory, sizesAddress, entries.length * 2);
  let cursor = 0, part = 0;
  for (const entry of entries) for (const value of entry) {
    const { written } = encoder.encodeInto(value, input.subarray(cursor));
    sizes[part++] = written;
    cursor += written;
  }
  const length = engine.make_zip(cursor);
  return new Blob([new Uint8Array(engine.memory.buffer, engine.result_bytes(), length)]);
}

export function buildDocxRuns(fragments) {
  const engine = languageCompute();
  if (!engine?.docx_runs || fragments.length < 16) return null;
  const capacity = fragments.reduce((size, value) => size + value.length * 3, 0);
  const address = engine.prepare_keys(capacity), sizesAddress = engine.prepare_numbers(fragments.length);
  const memory = engine.memory.buffer;
  const bytes = new Uint8Array(memory, address, capacity), sizes = new Uint32Array(memory, sizesAddress, fragments.length);
  let cursor = 0;
  for (let index = 0; index < fragments.length; index++) {
    const fragment = fragments[index];
    if (!(fragment.isWellFormed?.() ?? !/[\uD800-\uDFFF]/u.test(fragment))) {
      sizes[index] = 0xffffffff;
      continue;
    }
    const { written } = encoder.encodeInto(fragment, bytes.subarray(cursor));
    sizes[index] = written;
    cursor += written;
  }
  const length = engine.docx_runs();
  const output = new Uint8Array(engine.memory.buffer, engine.result_bytes(), length);
  const lengths = new Uint32Array(engine.memory.buffer, engine.result_ranges(), fragments.length);
  cursor = 0;
  return Array.from(lengths, size => {
    if (size === 0xffffffff) return null;
    const xml = decoder.decode(output.subarray(cursor, cursor + size));
    cursor += size;
    return xml;
  });
}

export function bytesToBase64(bytes) {
  if (typeof bytes.toBase64 === 'function') return bytes.toBase64();
  const engine = languageCompute();
  if (engine?.base64_encode) {
    const address = engine.prepare_keys(bytes.length);
    new Uint8Array(engine.memory.buffer, address, bytes.length).set(bytes);
    const length = engine.base64_encode(bytes.length);
    return decoder.decode(new Uint8Array(engine.memory.buffer, engine.result_bytes(), length));
  }
  let binary = '';
  for (let index = 0; index < bytes.length; index += 32768) binary += String.fromCharCode(...bytes.subarray(index, index + 32768));
  return btoa(binary);
}

export function bytesFromBase64(value) {
  if (typeof Uint8Array.fromBase64 === 'function') {
    try { return Uint8Array.fromBase64(value); } catch { /* Use the original decoder for its error. */ }
  } else {
    const engine = languageCompute();
    if (engine?.base64_decode) {
      const capacity = value.length;
      const address = engine.prepare_keys(capacity);
      const input = new Uint8Array(engine.memory.buffer, address, capacity);
      const { written, read } = encoder.encodeInto(value, input);
      const length = read === value.length ? engine.base64_decode(written) : -1;
      if (length >= 0) return new Uint8Array(engine.memory.buffer, engine.result_bytes(), length).slice();
    }
  }
  const binary = atob(value), bytes = new Uint8Array(binary.length);
  for (let index = 0; index < bytes.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}


export function sameBackupRecords(left, right, project) {
  const engine = languageCompute();
  if (!engine?.backup_equal) return null;
  const a = JSON.stringify(project(left)), b = JSON.stringify(project(right));
  const capacity = (a.length + b.length) * 3, address = engine.prepare_keys(capacity);
  const input = new Uint8Array(engine.memory.buffer, address, capacity);
  const first = encoder.encodeInto(a, input).written;
  const total = first + encoder.encodeInto(b, input.subarray(first)).written;
  const result = engine.backup_equal(first, total);
  return result < 0 ? null : Boolean(result);
}

export function searchBatch(rows, terms, allTerms = false) {
  const engine = languageCompute();
  if (!engine?.search_batch || !rows.length || !terms.length) return null;
  const length = rows.reduce((total, value) => total + value.length, 0) + terms.reduce((total, value) => total + value.length, 0);
  const address = engine.prepare_text(length), lengthsAddress = engine.prepare_numbers(rows.length + terms.length);
  const memory = engine.memory.buffer;
  const text = new Uint16Array(memory, address, length);
  const lengths = new Uint32Array(memory, lengthsAddress, rows.length + terms.length);
  let offset = 0, index = 0;
  for (const values of [rows, terms]) for (const value of values) {
    lengths[index++] = value.length;
    for (let unit = 0; unit < value.length; unit++) text[offset++] = value.charCodeAt(unit);
  }
  const count = engine.search_batch(rows.length, allTerms);
  return new Uint32Array(engine.memory.buffer, engine.result_ranges(), count);
}

export function pageBreakHeights(lines, origin, initialPage, options, checkTop) {
  const engine = languageCompute();
  if (!engine?.calculate_breaks || lines.length < 32) return null;
  const { stride, pageHeight, paddingTop, paddingBottom } = options;
  const address = engine.prepare_floats(lines.length * 2);
  const sizes = new Float64Array(engine.memory.buffer, address, lines.length * 2);
  let offset = 0;
  for (const { top, bottom } of lines) { sizes[offset++] = top; sizes[offset++] = bottom; }
  const page = engine.calculate_breaks(origin, initialPage, stride, pageHeight, paddingTop, paddingBottom, checkTop);
  return { page, sizes: sizes.slice() };
}

let preparedCanvas = new WeakSet();

export function canvasVisibility(rectangles, { x, y, zoom }, width, height) {
  const engine = languageCompute();
  if (!engine?.canvas_cull || rectangles.size < 1024) return null;
  if (!preparedCanvas.has(rectangles)) {
    const address = engine.prepare_canvas(rectangles.size * 4);
    const input = new Float64Array(engine.memory.buffer, address, rectangles.size * 4);
    let offset = 0;
    for (const rect of rectangles.values()) {
      input[offset++] = rect.worldX;
      input[offset++] = rect.worldY;
      input[offset++] = rect.width;
      input[offset++] = rect.height;
    }
    preparedCanvas = new WeakSet([rectangles]);
  }
  const length = engine.canvas_cull(x, y, zoom, width, height);
  return new Uint32Array(engine.memory.buffer, engine.result_ranges(), length).slice();
}

export function textToBase64(value) {
  // encodeURIComponent throws for an unmatched UTF-16 surrogate.
  if (!(value.isWellFormed?.() ?? !/[\uD800-\uDFFF]/u.test(value))) return btoa(unescape(encodeURIComponent(value)));
  return bytesToBase64(encoder.encode(value));
}
