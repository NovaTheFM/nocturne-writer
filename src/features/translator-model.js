import { GREEK_LEXICON, LANGUAGES, OFFLINE_LEXICON, PRESETS } from './translator-data.js';
import { displayTranslation } from './translator-romanization.js';

export const TRANSLATOR_PREFERENCES = 'translator-preferences';
export const TRANSLATOR_HISTORY = 'translator-history';
export const TRANSLATOR_BYTE_LIMIT = 500;
export const ENGINES = ['auto', 'google', 'mymemory'];

const encoder = new TextEncoder();
const greek = /\p{Script=Greek}/u;
const alternativeLimit = 3;
const offlineNative = {
  вдохновение: { is: 'innblástur', sa: 'प्रेरणा', ka: 'შთაგონება' },
  солнце: { is: 'sól', sa: 'सूर्यः', ka: 'მზე' },
  свобода: { is: 'frelsi', sa: 'स्वतन्त्रता', ka: 'თავისუფლება', it: 'libertà' },
};

export function fitsTranslationLimit(text) {
  return encoder.encode(text.trim()).length <= TRANSLATOR_BYTE_LIMIT;
}

export function translationPreferences(value) {
  const saved = value?.languages;
  const languages = Array.isArray(saved) && saved.length && saved.every(code => LANGUAGES.has(code))
    ? [...new Set(saved)]
    : PRESETS.custom_core.map((code, index) => LANGUAGES.has(saved?.[index]) ? saved[index] : code);
  return {
    sourceLanguage: LANGUAGES.has(value?.sourceLanguage) ? value.sourceLanguage : 'ru',
    languages,
    engine: ENGINES.includes(value?.engine) ? value.engine : 'auto',
    automatic: value?.automatic !== false,
    ascii: value?.ascii !== false,
  };
}

export function translationHistory(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set(), history = [];
  for (const item of value) {
    const text = clean(typeof item === 'string' ? item : item?.text);
    if (!text || !fitsTranslationLimit(text)) continue;
    const sourceLanguage = LANGUAGES.has(item?.sourceLanguage) ? item.sourceLanguage : 'ru';
    const key = JSON.stringify([sourceLanguage, text]);
    if (seen.has(key)) continue;
    seen.add(key);
    history.push({ text, sourceLanguage });
    if (history.length === 10) break;
  }
  return history;
}

const clean = value => typeof value === 'string' ? value.trim() : '';
const fingerprint = text => text.toLocaleLowerCase('ru').replace(/[\p{P}\s]+/gu, '');
const romanizationFingerprint = text => fingerprint(text).replace(/ts|tz/g, 'c').replace(/kh/g, 'h').replace(/[yj]/g, 'i');
const alternatives = (values, main) => {
  const seen = new Set([fingerprint(main)]);
  return values.map(clean).filter(value => {
    const key = fingerprint(value);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, alternativeLimit);
};

function result(language, provider, text, { romanized = '', variants = [] } = {}) {
  return { language, provider, text, romanized, variants: alternatives(variants, text) };
}

const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
function decodeEntities(text) {
  return clean(text).replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (match, entity) => {
    if (!entity.startsWith('#')) return entities[entity.toLowerCase()];
    const code = /^#x/i.test(entity) ? Number.parseInt(entity.slice(2), 16) : Number(entity.slice(1));
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : match;
  }).trim();
}

function localResult(word, language) {
  const dictionary = language === 'grc' ? GREEK_LEXICON : OFFLINE_LEXICON;
  if (!Object.hasOwn(dictionary, word)) return null;
  const entry = language === 'grc' ? dictionary[word] : dictionary[word][language];
  if (!entry) return null;
  const native = entry.native || offlineNative[word]?.[language];
  return result(language, 'local', native || entry.main, { romanized: native ? entry.main : '', variants: entry.alt.split(', ') });
}

async function readJson(fetcher, endpoint, params, signal) {
  const url = new URL(endpoint);
  for (const [key, value] of params) url.searchParams.append(key, value);
  const response = await fetcher(url, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(4500)]),
    cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer',
  });
  if (!response.ok) throw new Error('HTTP ' + response.status);
  return response.json();
}

const cyrillicLanguages = new Set(['ru', 'uk', 'be', 'kk', 'sr', 'bg']);

async function google(word, language, fetcher, signal, source) {
  const data = await readJson(fetcher, 'https://translate.googleapis.com/translate_a/single',
    [['client', 'gtx'], ['sl', source], ['tl', language], ['dt', 't'], ['dt', 'bd'], ['dt', 'rm'], ['q', word]], signal);
  const segments = Array.isArray(data?.[0]) ? data[0].filter(Array.isArray) : [];
  const text = segments.map(part => part[0] ?? '').join('').trim();
  if (!text || (fingerprint(text) === fingerprint(word) && cyrillicLanguages.has(source) && /\p{Script=Cyrillic}/u.test(word) && !cyrillicLanguages.has(language))) return null;
  const romanized = segments.map(part => clean(part[2])).filter(Boolean).join(' ');
  const variants = Array.isArray(data[1]) ? data[1].flatMap(row => Array.isArray(row?.[1]) ? row[1] : []) : [];
  return result(language, 'google', text, { romanized, variants });
}

async function myMemory(word, language, fetcher, signal, source) {
  const data = await readJson(fetcher, 'https://api.mymemory.translated.net/get',
    [['q', word], ['langpair', source + '|' + language]], signal);
  const main = decodeEntities(data?.responseData?.translatedText);
  if (Number(data?.responseStatus) !== 200 || data.quotaFinished) return null;
  const values = [main, ...(Array.isArray(data.matches) ? data.matches.map(match => decodeEntities(match?.translation)) : [])];
  const echo = fingerprint(word);
  const transliterated = romanizationFingerprint(displayTranslation(word));
  const cyrillicSource = cyrillicLanguages.has(source) && /\p{Script=Cyrillic}/u.test(word);
  const similarScript = cyrillicLanguages.has(language);
  const valid = values.filter(value => {
    if (!value || language === 'grc' && !greek.test(value)) return false;
    if (!cyrillicSource) return true;
    return similarScript || fingerprint(value) !== echo && romanizationFingerprint(value) !== transliterated;
  });
  return valid.length ? result(language, 'mymemory', valid[0], { variants: valid.slice(1) }) : null;
}

async function wiktionary(word, language, fetcher, signal) {
  const data = await readJson(fetcher, 'https://ru.wiktionary.org/w/api.php',
    [['action', 'parse'], ['page', word], ['prop', 'wikitext'], ['format', 'json'], ['origin', '*']], signal);
  const source = clean(data?.parse?.wikitext?.['*']);
  const entries = [...source.matchAll(/^\|[ \t]*grc[ \t]*=[ \t]*(.+)$/gm)].flatMap(([, block]) => {
    const links = [...block.matchAll(/\[\[([^|\]#]+)(?:#[^|\]]*)?(?:\|([^\]]+))?\]\]/g)];
    return links.length ? links.map(([, term, label]) => clean(label || term)) : block.replace(/\{\{[^}]*\}\}/g, '').split(/[,;]/).map(clean);
  }).filter(term => greek.test(term) && /^[\p{Script=Greek}\p{M}\p{P}\s]+$/u.test(term));
  return entries.length ? result(language, 'wiktionary', entries[0], { variants: entries.slice(1) }) : null;
}

export async function translateWord(word, language, engine, signal, fetcher = globalThis.fetch, source = 'ru') {
  signal.throwIfAborted();
  if (source === language) return result(language, 'local', word);
  const normalized = word.trim().toLocaleLowerCase('ru').normalize('NFC');
  if (language === 'grc' && source === 'ru') {
    const dictionary = localResult(normalized, language);
    if (dictionary) return dictionary;
  }
  const providers = language === 'grc'
    ? [...(source === 'ru' ? [[wiktionary, 'grc']] : []), [myMemory, 'grc'], [google, 'el']]
    : { auto: [[google, language], [myMemory, language]], google: [[google, language]], mymemory: [[myMemory, language]] }[engine];
  for (const [provider, target] of providers) {
    if (provider === google && source === 'grc') continue;
    try {
      const value = await provider(word, target, fetcher, signal, source);
      signal.throwIfAborted();
      if (value) return value;
    } catch {
      signal.throwIfAborted();
    }
  }
  return engine === 'auto' && source === 'ru' ? localResult(normalized, language) : null;
}

export function presentTranslation(value, ascii) {
  const main = displayTranslation(value.text, value.romanized, ascii);
  const variants = alternatives(value.variants.map(text => displayTranslation(text, '', ascii)), main);
  return { main, native: main === value.text ? '' : value.text, variants };
}
