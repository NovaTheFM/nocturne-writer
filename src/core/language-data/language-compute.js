const BATCH_SIZE = 8192;
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
let loading;

export function loadLanguageCompute() {
  loading ??= (async () => {
    try {
      // Embedded bytes also load in packaged Electron, where file: fetch is unavailable.
      const { default: encoded } = await import('./language-compute.wasm.mjs');
      const bytes = Uint8Array.from(atob(encoded), char => char.charCodeAt(0));
      const { instance } = await WebAssembly.instantiate(bytes);
      return instance.exports;
    } catch {
      return null;
    }
  })();
  return loading;
}

export function forEachDictionaryKey(records, normalize, engine, visit, wordOf = value => value) {
  if (!engine) {
    records.forEach((record, index) => visit(normalize(wordOf(record)), index));
    return;
  }
  for (let offset = 0; offset < records.length; offset += BATCH_SIZE) {
    const batch = records.slice(offset, offset + BATCH_SIZE).map(wordOf);
    const joined = batch.join('\0'), capacity = joined.length * 3;
    const address = engine.prepare_keys(capacity);
    const output = new Uint8Array(engine.memory.buffer, address, capacity);
    const { written } = encoder.encodeInto(joined, output);
    engine.normalize_keys(written);
    const keys = decoder.decode(output.subarray(0, written)).split('\0');
    for (let index = 0; index < batch.length; index++) {
      const key = keys[index];
      const normalized = keys.length !== batch.length || key.startsWith('\x01') ? normalize(batch[index]) : key;
      visit(normalized, offset + index);
    }
  }
}

export function tokenContext(text, tokens, engine) {
  if (!engine || !tokens.length) return null;
  const textAddress = engine.prepare_text(text.length);
  const contextAddress = engine.prepare_context(tokens.length);
  const units = new Uint16Array(engine.memory.buffer, textAddress, text.length);
  for (let index = 0; index < text.length; index++) units[index] = text.charCodeAt(index);
  const context = new Uint32Array(engine.memory.buffer, contextAddress, tokens.length * 2);
  for (let index = 0; index < tokens.length; index++) {
    context[index * 2] = tokens[index].start;
    context[index * 2 + 1] = tokens[index].end;
  }
  engine.index_context();
  return context.slice();
}
