import assert from 'node:assert/strict';
import { test } from 'node:test';
import JSZip from 'jszip';
import { bytesFromBase64, bytesToBase64, buildDocxRuns, buildStoredZip, countManuscriptWords, extractManuscriptText, searchBatch } from '../src/core/compute.js';
import { loadLanguageCompute } from '../src/core/language-data/language-compute.js';
import { countWords } from '../src/core/utils.js';
import { diffText } from '../src/features/manuscript-search.js';
import { compareBackup } from '../src/features/backup-comparison.js';
import { planPageBreaks } from '../src/editor/page-break-compute.js';

const engine = await loadLanguageCompute();
assert.ok(engine?.make_zip && engine.text_diff && engine.backup_equal && engine.search_batch);

test('manuscript text keeps the HTML textContent semantics of supported fragments', () => {
  assert.equal(extractManuscriptText('<b>Ёж &amp; ґанок</b><br />&#039;😀&nbsp;<span>Місто</span>'), "Ёж & ґанок'😀\u00a0Місто");
  assert.equal(extractManuscriptText('<br><hr />'), '');
  assert.equal(extractManuscriptText('&amp;lt;&lt;i&gt;'), '&lt;<i>');
  for (const html of ['<em>unclosed', '<span class="search-hit">x</span>', 'a\r\nb', 'a\0b', '&copy;', 'a\ud800b']) {
    assert.equal(extractManuscriptText(html), null);
  }
});

test('word counts keep hyphens, apostrophes, combining marks and Unicode fallback', () => {
  const legacy = text => (text.trim().match(/[\p{L}0-9]+(?:[’'\-][\p{L}0-9]+)?/gu) || []).length;
  const chapter = "\uFEFFХто-небудь, 19-й рок. Rock'n'roll, can’t, x--y, и\u0301мя, п’ять.\u00a0".repeat(430);
  assert.equal(countManuscriptWords(chapter), legacy(chapter));
  assert.equal(countWords(chapter), legacy(chapter));
  for (const suffix of [' 𐐀 日本語', '\ud800', ' ß é', ' ١ ²']) {
    const text = chapter + suffix;
    assert.equal(countManuscriptWords(text), null);
    assert.equal(countWords(text), legacy(text));
  }
});

test('history comparison preserves UTF-16 and exact edit order for distant changes', () => {
  let seed = 23898;
  const next = limit => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) >>> 16) % limit;
  const units = ['а', ' ', 'ж', 'B', '→', '\ud83d', '\ude00'];
  for (let index = 0; index < 180; index++) {
    const middle = Array.from({ length: 600 + next(100) }, () => units[next(units.length)]);
    const left = ['Л', ...middle, 'R'], right = ['M', ...middle, 'Т'];
    for (let edit = 0; edit < next(20); edit++) right.splice(1 + next(right.length - 2), next(3), units[next(units.length)]);
    const before = left.join(''), after = right.join('');
    const limit = [0, 3, 15, 256][index % 4];
    assert.deepEqual(diffText(before, after, limit), diffText(before, after, limit + 0.5));
  }
});

test('stored archive keeps entry order and passes independent CRC validation', async () => {
  const files = { 'types.xml': '<root/>', 'word/document.xml': '<text>Їжак 😀</text>', 'empty': '' };
  const blob = buildStoredZip(files);
  assert.ok(blob instanceof Blob);
  const archive = await JSZip.loadAsync(await blob.arrayBuffer(), { checkCRC32: true });
  assert.deepEqual(Object.keys(archive.files), Object.keys(files));
  for (const [name, content] of Object.entries(files)) assert.equal(await archive.files[name].async('string'), content);
});

test('DOCX runs keep nested formatting and defer malformed or unsupported markup', () => {
  const fragments = ['<strong>Їжак <em><u>&amp;</u></em></strong><br>', '<a href="/x">link</a>', '<strong><em>x</strong></em>', '', '<b></b>', '\ud800'];
  const [format, link, malformed, empty, emptyTag, loneSurrogate] = buildDocxRuns(fragments.concat(fragments, fragments));
  assert.equal(format, '<w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">Їжак </w:t></w:r><w:r><w:rPr><w:b/><w:i/><w:u w:val="single"/></w:rPr><w:t xml:space="preserve">&amp;</w:t></w:r><w:r><w:br/></w:r>');
  assert.deepEqual([link, malformed, loneSurrogate], [null, null, null]);
  assert.equal(empty, '<w:r><w:br/></w:r>');
  assert.equal(emptyTag, '<w:r><w:t></w:t></w:r>');
});

test('Rust base64 preserves binary values and the original whitespace and padding rules', () => {
  const bytes = Uint8Array.from({ length: 1003 }, (_, index) => index % 256);
  const expected = Buffer.from(bytes).toString('base64');
  const inputAddress = engine.prepare_keys(bytes.length);
  new Uint8Array(engine.memory.buffer, inputAddress, bytes.length).set(bytes);
  const length = engine.base64_encode(bytes.length);
  assert.equal(new TextDecoder().decode(new Uint8Array(engine.memory.buffer, engine.result_bytes(), length)), expected);
  assert.equal(bytesToBase64(bytes), expected);
  assert.deepEqual(bytesFromBase64(expected.slice(0, 12) + '\n ' + expected.slice(12)), bytes);
  assert.throws(() => bytesFromBase64('x==='), { name: 'InvalidCharacterError' });
});

test('Rust backup comparisons match key ordering, dynamic exclusions and lone-surrogate fallback', () => {
  const old = { id: 'doc', updatedAt: 1, pmJson: { kind: 'paragraph', content: ['😀', '\ud800'] }, ast: { blocks: [] } };
  const reordered = { id: 'doc', pmJson: { content: ['😀', '\ud800'], kind: 'paragraph' }, ast: { blocks: [{ html: 'old' }] }, locked: false, updatedAt: 2 };
  const left = { docs: [old] };
  assert.equal(compareBackup(left, { docs: [reordered] }).counts.same, 1);
  assert.equal(compareBackup(left, { docs: [{ ...reordered, pmJson: { ...reordered.pmJson, content: ['😀', '\ud801'] } }] }).counts.changed, 1);
  const { ast, pmJson, ...markdown } = old;
  assert.equal(compareBackup({ docs: [{ ...markdown, body: 'one' }] }, { docs: [{ ...markdown, body: 'two' }] }).counts.changed, 1);
});

test('batched search preserves nonoverlapping and UTF-16 match positions', () => {
  assert.deepEqual([...searchBatch(['😀aaa😀', 'Ёж и ёж', '\ud800é'], ['aa', '😀', '\ud800'])], [
    0, 0, 2, 0, 1, 0, 0, 1, 5, 2, 2, 0,
  ]);
  assert.deepEqual([...searchBatch(['Ёж и ёж', 'ёж', 'ёж и'], ['ёж', 'и'], true)], [0, 2]);
});

test('page breaks match the browser calculation and resolve only selected positions', () => {
  const options = { stride: 120, pageHeight: 100, paddingTop: 11, paddingBottom: 9 };
  const lines = Array.from({ length: 400 }, (_, index) => ({ top: index * 13.24, bottom: index * 13.24 + 13, pos: index, type: index % 4 ? 'inline' : 'block', marginTop: 3.7 }));
  for (const checkTop of [false, true]) {
    const output = planPageBreaks(lines, 6.5, 0, options, { checkTop, includeMargin: true });
    const reference = { breaks: [], shift: 0, page: 0 };
    for (const { top, bottom, pos, type, marginTop } of lines) {
      const spill = 6.5 + bottom + reference.shift > reference.page * 120 + 100 - 9 + .5;
      const early = checkTop && 6.5 + top + reference.shift < reference.page * 120 + 11 - .5;
      if (spill) reference.page++;
      if (!spill && !early) continue;
      const height = Math.max(0, reference.page * 120 + 11 - 6.5 - top - reference.shift);
      if (height <= .5) continue;
      reference.breaks.push({ pos, type, height, ...(type === 'block' ? { marginTop } : {}) });
      reference.shift += height;
    }
    assert.deepEqual(output, reference);
  }
});
