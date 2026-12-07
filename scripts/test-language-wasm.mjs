import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeTypoToken } from '../src/core/typos.js';
import { forEachDictionaryKey, loadLanguageCompute, tokenContext } from '../src/core/language-data/language-compute.js';

const engine = await loadLanguageCompute();
assert.ok(engine, 'The bundled Rust WebAssembly module must load');
const normalize = word => normalizeTypoToken(word.normalize('NFC')).replaceAll('’', "'");

function keys(words, compute = engine) {
  const result = [];
  forEachDictionaryKey(words, normalize, compute, (key, index) => {
    assert.equal(index, result.length);
    result.push(key);
  });
  return result;
}

test('dictionary batches match the JavaScript normalizer, including unsupported Unicode', () => {
  const words = Array.from({ length: 0xffff }, (_, index) => 'A' + String.fromCharCode(index + 1) + 'Ё');
  words.push('', 'ЁЛКА-ЇЄІҐ', 'Е\u0308лка', 'ΟΣ', 'İ', '𝔘😀', 'CAN’T', '\ufeffABC');
  assert.deepEqual(keys(words), words.map(normalize));

  const withNulls = ['Ё', 'Б\0Я', '\0', 'I'];
  assert.deepEqual(keys(withNulls), withNulls.map(normalize));
  assert.deepEqual(keys(words.slice(-10), null), words.slice(-10).map(normalize));
});

test('Rust sentence and clause indexes match the original backwards scans', () => {
  const separators = ['', ' ', '; ', '. ', ': ', '!\r\n', '??', '\u2028', '… «', '...\r', '😀'];
  const text = separators.slice().reverse().join('') + separators.map((gap, index) => 'École' + gap + (index % 2 ? 'Місто' : 'ёлка')).join('\n😀') + ' конец';
  const tokens = [...text.matchAll(/\p{L}[\p{L}\p{M}]*/gu)].map(match => ({ start: match.index, end: match.index + match[0].length }));
  const firstAfter = (start, marks) => {
    const boundary = Math.max(...marks.map(mark => text.lastIndexOf(mark, start - 1))) + 1;
    return tokens.findIndex(token => token.start >= boundary);
  };
  const expected = tokens.flatMap(({ start }) => [
    firstAfter(start, ['.', '!', '?', '\n']),
    firstAfter(start, ['.', '!', '?', '\n', ';', ':']),
  ]);
  assert.deepEqual([...tokenContext(text, tokens, engine)], expected);
  assert.equal(tokenContext(text, tokens, null), null);
});
