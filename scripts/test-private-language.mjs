import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve, relative, isAbsolute } from 'node:path';
import { getSmartSpellerMatches } from '../src/core/smart-speller.js';

const input = process.env.NOCTURNE_PRIVATE_CORPUS;
const output = process.env.NOCTURNE_PRIVATE_RESULTS;
const endpoint = new URL(process.env.NOCTURNE_AUDIT_LANGUAGETOOL_URL || 'about:blank');
assert.ok(input && output, 'Supply private input and a new output file outside this project');
for (const file of [input, output]) {
  const path = relative(process.cwd(), resolve(file));
  assert.ok(isAbsolute(file) && (isAbsolute(path) || path.startsWith('..' + (process.platform === 'win32' ? '\\' : '/'))));
}
assert.ok(endpoint.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(endpoint.hostname) && endpoint.pathname === '/v2/check', 'Local LanguageTool required');
const originalFetch = globalThis.fetch;
let requests = 0, activeMode;
globalThis.fetch = (url, options) => {
  assert.ok(activeMode !== 'local' && String(url) === endpoint.href, 'Unexpected network request');
  requests++;
  return originalFetch(url, { ...options, redirect: 'error' });
};
const results = [], details = [];
try {
  const chapters = JSON.parse(await readFile(input, 'utf8'));
  const preferences = process.env.NOCTURNE_PRIVATE_LEXICON;
  const { ignoredWords = [] } = preferences ? JSON.parse(await readFile(preferences, 'utf8')) : {};
  assert.ok(chapters.length);
  for (const [index, chapter] of chapters.entries()) {
    const text = chapter.blocks.join('\n');
    const words = text.match(/\p{L}[\p{L}\p{M}]*(?:[’'\-][\p{L}\p{M}]+)*/gu) || [];
    assert.ok(words.length);
    const record = { index, modes: {} };
    for (const mode of ['local', 'api', 'hybrid']) {
      activeMode = mode;
      const before = requests;
      const checked = await getSmartSpellerMatches(words, { contextText: text, lang: 'ru', mode, endpoint: endpoint.href, ignoredWords });
      assert.ok(!checked.degraded, 'A checker failed to finish');
      assert.ok(checked.issues.every(issue => issue.start >= 0 && issue.end >= issue.start && issue.end <= text.length
        && issue.rawText === text.slice(issue.start, issue.end)), 'Bad source range');
      record.modes[mode] = checked.issues;
      const stats = { name: 'document-' + (index + 1) + '/' + mode, passed: true, words: words.length,
        characters: text.length, issues: checked.issues.length, requests: requests - before };
      results.push(stats);
      console.log(JSON.stringify(stats));
    }
    details.push(record);
  }
  assert.ok(requests > 0);
  // Only the separate private result contains text. Never copy it into shared QA evidence.
  await writeFile(output, JSON.stringify(details), { flag: 'wx', mode: 0o600 });
  await writeFile(join(process.env.NOCTURNE_QA_DIR, 'results.json'), JSON.stringify(results, null, 2));
} finally { globalThis.fetch = originalFetch; }
