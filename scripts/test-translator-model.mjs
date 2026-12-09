import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LANGUAGES, PRESETS } from '../src/features/translator-data.js';
import { glossaryEntries, glossaryRecordId, glossaryWorldId, groupGlossaryEntries } from '../src/features/translator-glossary.js';
import { fitsTranslationLimit, presentTranslation, translateWord, translationHistory, translationPreferences } from '../src/features/translator-model.js';

const signal = () => new AbortController().signal;
const json = (value, status = 200) => new Response(JSON.stringify(value), { status });

test('saved translations group by original and keep distinct variants and languages', () => {
  const entry = { id: '1', source: 'Луна', language: 'en', text: 'moon' };
  const accent = { id: '4', source: 'луна', language: 'ja', text: 'Tsuki', native: '月' };
  const entries = glossaryEntries([
    entry, { ...entry, id: '2', source: ' луна ', text: 'MOON' },
    { ...entry, id: '3', text: 'satellite' }, accent, { ...accent, id: '5', text: 'Tsukī' },
    { ...entry, id: '6', language: 'fr' }, { id: 'invalid' },
  ]);
  const grouped = groupGlossaryEntries(entries);
  assert.equal(grouped.length, 1);
  assert.equal(grouped[0].source, 'Луна');
  assert.deepEqual(grouped[0].translations.map(item => item.id), ['1', '3', '4', '6']);
  assert.equal(glossaryWorldId(glossaryRecordId('work-2')), 'work-2');
  assert.equal(glossaryWorldId('translator-history'), '');
});

test('all reference language sets have ten supported slots and settings have safe defaults', () => {
  assert.equal(LANGUAGES.size, 52);
  assert.equal(Object.keys(PRESETS).length, 5);
  for (const languages of Object.values(PRESETS)) {
    assert.equal(languages.length, 10);
    assert.ok(languages.every(code => LANGUAGES.has(code)));
  }
  assert.deepEqual(translationPreferences({ languages: ['fr', 'invalid'], engine: 'invalid', automatic: false }), {
    sourceLanguage: 'ru', languages: ['fr', ...PRESETS.custom_core.slice(1)], engine: 'auto', automatic: false, ascii: true,
  });
  assert.ok(fitsTranslationLimit('я'.repeat(250)));
  assert.equal(fitsTranslationLimit('я'.repeat(251)), false);
});

test('source language reaches providers and distinguishes saved words and recent translations', async () => {
  assert.deepEqual(translationHistory(['gift', { text: 'gift', sourceLanguage: 'de' }, { text: 'gift', sourceLanguage: 'ru' }]), [
    { text: 'gift', sourceLanguage: 'ru' }, { text: 'gift', sourceLanguage: 'de' },
  ]);
  const entries = [{ id: '1', source: 'gift', sourceLanguage: 'en', text: 'cadeau', language: 'fr' }];
  assert.equal(groupGlossaryEntries(glossaryEntries([...entries, { ...entries[0], id: '2', sourceLanguage: 'de' }])).length, 2);
  const translated = await translateWord('gift', 'ru', 'auto', signal(), async url => {
    if (url.host === 'translate.googleapis.com') {
      assert.equal(url.searchParams.get('sl'), 'de');
      return json({}, 429);
    }
    assert.equal(url.searchParams.get('langpair'), 'de|ru');
    return json({ responseStatus: 200, responseData: { translatedText: 'яд' } });
  }, 'de');
  assert.equal(translated.text, 'яд');
  assert.equal(await translateWord('солнце', 'ka', 'auto', signal(), async () => { throw Error('offline'); }, 'en'), null);
});

test('native script, romanization, accents and alternative words are handled independently', async () => {
  const result = await translateWord('солнце', 'ja', 'google', signal(), async (url, options) => {
    assert.equal(url.searchParams.get('tl'), 'ja');
    assert.deepEqual(url.searchParams.getAll('dt'), ['t', 'bd', 'rm']);
    assert.equal(options.credentials, 'omit');
    return json([[['太陽', 'солнце'], [null, null, 'Taiyō']], [['noun', ['太陽', '日']]]]);
  });
  assert.deepEqual(presentTranslation(result, true), { main: 'Taiyo', native: '太陽', variants: ['日'] });
  assert.equal(presentTranslation(result, false).main, 'Taiyō');
  assert.equal(presentTranslation({ text: '東京', variants: [] }, true).main, '東京');
  assert.equal(presentTranslation({ text: 'თავისუფლება', variants: [] }, true).main, 'tavisupleba');
});

test('automatic fallback rejects a source echo and uses a real MyMemory alternative', async () => {
  const hosts = [];
  const result = await translateWord('солнце', 'en', 'auto', signal(), async url => {
    hosts.push(url.host);
    return hosts.length === 1 ? json({}, 429) : json({
      responseStatus: 200, responseData: { translatedText: 'solnce' },
      matches: [{ translation: 'sun' }, { translation: 'Sun' }, { translation: 'sun &amp; light' }],
    });
  });
  assert.deepEqual(hosts, ['translate.googleapis.com', 'api.mymemory.translated.net']);
  assert.deepEqual(result, { language: 'en', provider: 'mymemory', text: 'sun', romanized: '', variants: ['sun & light'] });
  const offline = await translateWord('солнце', 'ka', 'auto', signal(), async () => { throw new Error('Offline'); });
  assert.equal(offline.text, 'მზე');
  assert.equal(offline.provider, 'local');
});

test('Ancient Greek uses local and Wiktionary entries and identifies Modern Greek fallback', async () => {
  const local = await translateWord('солнце', 'grc', 'auto', signal(), async () => assert.fail('Local terms require zero requests'));
  assert.equal(local.text, 'ἥλιος');
  const fromWiki = await translateWord('птица', 'grc', 'auto', signal(), async () => json({
    parse: { wikitext: { '*': '|grc = [[πετεηνόν]] {{n}}, [[ὄρνις#Greek|ὄρνις]] {{m}}; [[πτηνό]]' } },
  }));
  assert.equal(fromWiki.provider, 'wiktionary');
  assert.deepEqual(fromWiki.variants, ['ὄρνις', 'πτηνό']);
  const modern = await translateWord('корабль', 'grc', 'auto', signal(), async url =>
    url.searchParams.get('tl') === 'el' ? json([[['πλοίο', 'корабль']]]) : json({}, 404));
  assert.equal(modern.language, 'el');
  assert.equal(modern.provider, 'google');
});

test('aborting a request prevents every subsequent provider and offline result', async () => {
  const controller = new AbortController();
  await assert.rejects(translateWord('солнце', 'en', 'auto', controller.signal, async () => {
    controller.abort();
    return json({}, 429);
  }), { name: 'AbortError' });
});

test('selecting a service does not send the same text to a second service', async () => {
  const hosts = [];
  const result = await translateWord('солнце', 'en', 'google', signal(), async url => {
    hosts.push(url.host);
    return json({}, 429);
  });
  assert.deepEqual(hosts, ['translate.googleapis.com']);
  assert.equal(result, null);
});
