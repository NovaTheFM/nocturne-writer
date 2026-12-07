const PREFIX = 'translation-glossary:';

export const glossaryRecordId = worldId => PREFIX + worldId;
export const glossaryWorldId = id => typeof id === 'string' && id.startsWith(PREFIX) ? id.slice(PREFIX.length) : '';
const wordKey = word => word.trim().normalize('NFC').replace(/\s+/gu, ' ').toLocaleLowerCase('ru');
export const glossaryEntryKey = ({ source, language, text, native }) =>
  JSON.stringify([wordKey(source), language, wordKey(native || text)]);

export function glossaryEntries(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  return value.filter(entry => {
    if (!entry || !['id', 'source', 'language', 'text'].every(field => typeof entry[field] === 'string' && entry[field].trim())) return false;
    if (entry.native != null && typeof entry.native !== 'string') return false;
    const key = glossaryEntryKey(entry);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function groupGlossaryEntries(entries) {
  const groups = new Map();
  for (const entry of entries) {
    const key = wordKey(entry.source);
    if (!groups.has(key)) groups.set(key, { source: entry.source, translations: [] });
    groups.get(key).translations.push(entry);
  }
  return [...groups.values()];
}
