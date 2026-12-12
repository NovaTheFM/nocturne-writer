import { normalizeTypoToken, TYPO_LOOKUP } from './typos.js';
import { dictionaryContains, createDictionaryMembership } from './language-data/membership.js';
import { forEachDictionaryKey, loadLanguageCompute, registerSpellingDictionary, spellingEdits, tokenContext } from './language-data/language-compute.js';
import { inferLanguage } from './language-detection.js';
import { russianContextPunctuation } from './russian-punctuation.js';
import { possibleRussianModifier, possibleRussianSubject, russianCandidateScore, russianProseIssues, russianWordForm } from './russian-prose.js';

const dictionaries = new Map();
const wordPattern = /\p{L}[\p{L}\p{M}]*(?:[’'\-][\p{L}\p{M}]+)*/gu;
const normalize = value => normalizeTypoToken(String(value).normalize('NFC')).replaceAll('’', "'");
const labels = { spelling: 'Орфография', grammar: 'Грамматика', punctuation: 'Пунктуация', capitalization: 'Регистр', repetition: 'Повтор', usage: 'Словоупотребление' };
const subjectPronouns = {
  ru: { я: ['s', '1'], ты: ['s', '2'], он: ['s', '3', 'm'], она: ['s', '3', 'f'], оно: ['s', '3', 'n'], мы: ['p', '1'], вы: ['p', '2'], они: ['p', '3'] },
  uk: { я: ['s', '1'], ти: ['s', '2'], він: ['s', '3', 'm'], вона: ['s', '3', 'f'], воно: ['s', '3', 'n'], ми: ['p', '1'], ви: ['p', '2'], вони: ['p', '3'] },
  en: { i: ['s', '1'], you: ['p', '2'], he: ['s', '3', 'm'], she: ['s', '3', 'f'], it: ['s', '3', 'n'], we: ['p', '1'], they: ['p', '3'] },
};
const pluralDeterminers = { ru: new Set(['эти', 'те', 'мои', 'твои', 'наши', 'ваши']), uk: new Set(['ці', 'ті', 'мої', 'твої', 'наші', 'ваші']), en: new Set(['these', 'those', 'many', 'several']) };
const nominative = { ru: 'Nom', uk: 'v_naz', en: '' };
const dativeAdjectives = new Set(['подобный', 'равный', 'присущий', 'свойственный', 'благодарный', 'верный', 'послушный', 'доступный', 'чуждый']);
const instrumentalObjectVerbs = new Set(['напитать', 'наполнить', 'покрыть', 'заполнить', 'насытить', 'пропитать', 'смазать', 'посыпать', 'оросить']);
const speechVerbs = {
  ru: new Set(['знать', 'думать', 'сказать', 'говорить', 'понять', 'увидеть', 'заметить', 'понимать', 'надеяться']),
  uk: new Set(['знати', 'думати', 'сказати', 'говорити', 'зрозуміти', 'побачити', 'помітити', 'розуміти', 'сподіватися']),
};
const addressAbbreviations = {
  ru: new Set(['ул', 'пл', 'просп', 'пер', 'наб', 'бул']),
  uk: new Set(['вул', 'пл', 'просп', 'пров', 'наб', 'бул']),
};
const abbreviationPairs = {
  ru: new Set(['т е', 'т н', 'т к', 'т д', 'т п']),
  uk: new Set(['т зв', 'т ін']),
  en: new Set(['e g', 'i e']),
};
const sentenceEndingPairs = new Set(['т д', 'т п', 'т ін']);
const numericAbbreviations = {
  ru: new Set(['г', 'ч', 'мин', 'сек', 'млн', 'тыс']),
  uk: new Set(['р', 'год', 'хв', 'сек', 'млн', 'тис']),
};
const englishTitles = new Set(['mr', 'mrs', 'ms', 'dr', 'prof']);
const periodGap = /^\.[\t \u00a0\u202f]*$/u;

function followsAbbreviation(text, tokens, index, language) {
  const token = tokens[index], previous = tokens[index - 1];
  if (!previous || !periodGap.test(text.slice(previous.end, token.start))) return false;
  const pairs = abbreviationPairs[language], leadingPair = tokens[index - 2];
  if (text[token.end] === '.' && pairs.has(previous.word + ' ' + token.word)) return true;
  if (leadingPair && periodGap.test(text.slice(leadingPair.end, previous.start))) {
    const pair = leadingPair.word + ' ' + previous.word;
    if (pairs.has(pair) && !sentenceEndingPairs.has(pair)) return true;
  }
  if (language === 'en') return englishTitles.has(previous.word);
  return numericAbbreviations[language].has(previous.word) && /\d[\t \u00a0\u202f]*$/u.test(text.slice(Math.max(0, previous.start - 16), previous.start));
}

function features(tag, language) {
  if (language === 'en') return { pos: /^NN/u.test(tag) ? 'noun' : /^VB/u.test(tag) ? 'verb' : /^JJ/u.test(tag) ? 'adjective' : '', number: ['NNS', 'NNPS'].includes(tag) ? 'p' : /^NN/u.test(tag) || tag === 'VBZ' ? 's' : '', tense: ['VBD', 'VBN'].includes(tag) ? 'past' : 'present', person: tag === 'VBZ' ? '3' : '', case: '', gender: '' };
  const parts = tag.split(':');
  if (language === 'ru') return { pos: parts[0] === 'NN' ? 'noun' : parts[0] === 'VB' ? 'verb' : parts[0] === 'DPT' ? 'gerund' : ['ADJ', 'Ord'].includes(parts[0]) ? 'adjective' : '', number: parts.includes('PL') ? 'p' : parts.includes('Sin') || parts.some(value => ['Masc', 'Fem', 'Neut'].includes(value)) ? 's' : '', gender: parts.includes('Masc') ? 'm' : parts.includes('Fem') ? 'f' : parts.includes('Neut') ? 'n' : '', case: parts.find(value => ['Nom', 'R', 'D', 'V', 'T', 'P'].includes(value)) || '', tense: parts.includes('Past') ? 'past' : parts.includes('Fut') ? 'future' : parts.includes('IMP') ? 'imperative' : parts.includes('INF') ? 'infinitive' : 'present', person: parts.find(value => /^P[123]$/u.test(value))?.slice(1) || '' };
  return { pos: ['noun', 'verb', 'adj'].includes(parts[0]) ? { noun: 'noun', verb: 'verb', adj: 'adjective' }[parts[0]] : '', number: parts.includes('p') ? 'p' : parts.some(value => ['s', 'm', 'f', 'n'].includes(value)) ? 's' : '', gender: parts.find(value => ['m', 'f', 'n'].includes(value)) || '', case: parts.find(value => /^v_/u.test(value)) || '', tense: parts.includes('past') ? 'past' : parts.includes('futr') ? 'future' : parts.includes('impr') ? 'imperative' : parts.includes('inf') ? 'infinitive' : 'present', person: parts.find(value => /^[123]$/u.test(value)) || '' };
}

async function dictionary(language) {
  if (!dictionaries.has(language)) dictionaries.set(language, (async () => {
    const encoded = (await import(`./language-data/${language}.mjs`)).default;
    const bytes = Uint8Array.from(atob(encoded), value => value.charCodeAt(0));
    const data = JSON.parse(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).text());
    const engine = await loadLanguageCompute();
    const common = new Set(), formIds = new Map(), lemmaIds = new Map(), lemmaForms = data.lemmas.map(() => []), decoded = new Map();
    forEachDictionaryKey(data.common, normalize, engine, key => common.add(key));
    forEachDictionaryKey(data.lemmas, normalize, engine, (key, index) => lemmaIds.set(key, index));
    forEachDictionaryKey(data.forms, normalize, engine, (key, index) => {
      const pairs = data.forms[index][1];
      if (!formIds.has(key)) formIds.set(key, []);
      formIds.get(key).push(index);
      for (let i = 0; i < pairs.length; i += 2) lemmaForms[pairs[i]].push(index, pairs[i + 1]);
    }, ([word]) => word);
    const analysis = (index, tagId, lemmaId) => {
      const tag = data.tags[tagId];
      return { word: data.forms[index][0], lemma: data.lemmas[lemmaId], tag, ...features(tag, language) };
    };
    const analyses = {
      has: word => formIds.has(word),
      get: word => {
        if (!formIds.has(word)) return undefined;
        if (!decoded.has(word)) decoded.set(word, formIds.get(word).flatMap(index => {
          const pairs = data.forms[index][1], result = [];
          for (let i = 0; i < pairs.length; i += 2) result.push(analysis(index, pairs[i + 1], pairs[i]));
          return result;
        }));
        return decoded.get(word);
      },
    };
    const lemmas = { get: stem => {
      const id = lemmaIds.get(stem);
      if (id === undefined) return undefined;
      const pairs = lemmaForms[id], result = [];
      for (let i = 0; i < pairs.length; i += 2) result.push(analysis(pairs[i], pairs[i + 1], id));
      return result;
    } };
    const membershipBytes = Uint8Array.from(atob(data.membership.encoded), value => value.charCodeAt(0));
    const membership = createDictionaryMembership(membershipBytes);
    const spellingIndex = registerSpellingDictionary(membershipBytes, language, engine);
    const properForms = new Map();
    forEachDictionaryKey(data.properForms, normalize, engine, (key, index) => properForms.set(key, data.properForms[index]));
    return { analyses, lemmas, common, membership, adverbialPhrases: (data.adverbialPhrases || []).map(phrase => phrase.split(/\s+/u).map(normalize)), properForms, engine, spellingIndex, spellingCache: new Map() };
  })());
  return dictionaries.get(language);
}

function preserveCase(raw, replacement) {
  if (!replacement) return replacement;
  if (raw.includes('’')) replacement = replacement.replaceAll("'", '’');
  if (raw.length > 1 && raw === raw.toUpperCase()) return replacement.toUpperCase();
  return raw[0] === raw[0]?.toUpperCase() ? replacement[0].toUpperCase() + replacement.slice(1) : replacement;
}

function inflections(data, analysis, target) {
  const marked = candidate => /(?:^|:)(?:subst|alt|coll|rare)(?::|$)/u.test(candidate.tag);
  const degree = /^ADJ:(Posit|Sup|Comp):/u.exec(analysis.tag)?.[1];
  const forms = (data.lemmas.get(normalize(analysis.lemma)) || []).filter(candidate => candidate.pos === analysis.pos
    && (!degree || candidate.tag.startsWith('ADJ:' + degree + ':'))
    && Object.entries(target).every(([key, value]) => !value || candidate[key] === value));
  forms.sort((a, b) => Number(marked(a)) - Number(marked(b)) || (normalize(a.word) === normalize(b.word) ? Number(b.word.includes('ё')) - Number(a.word.includes('ё')) : 0));
  return [...new Set(forms.map(candidate => candidate.word))];
}

function containsWord(data, word) {
  return data.analyses.has(word) || dictionaryContains(data.membership, word) || word.includes("'") && dictionaryContains(data.membership, word.replaceAll("'", '’'));
}

function englishContraction(word, data) {
  const match = /^(.+)'(s|re|ve|ll|d|m)$/u.exec(word);
  if (match) return containsWord(data, match[1]);
  if (!word.endsWith("n't")) return false;
  const prefix = word.slice(0, -3), base = { ca: 'can', wo: 'will', sha: 'shall' }[prefix] || prefix;
  return data.analyses.get(base)?.some(item => item.tag === 'MD' || ['be', 'do', 'have'].includes(normalize(item.lemma))) || false;
}

function cachedSpellingCandidates(word, language, data) {
  const cache = data.spellingCache;
  if (cache.has(word)) return cache.get(word);
  const options = spellingCandidates(word, language, data);
  if (cache.size >= 1024) cache.delete(cache.keys().next().value);
  cache.set(word, options);
  return options;
}

function spellingCandidates(word, language, data) {
  if (word.length < 3 || word.length > 40 || !/^\p{L}+(?:['\-]\p{L}+)*$/u.test(word)) return [];
  const alphabet = (language === 'ru' ? 'абвгдежзийклмнопрстуфхцчшщъыьэюя' : language === 'uk' ? 'абвгґдеєжзиіїйклмнопрстуфхцчшщьюя' : 'abcdefghijklmnopqrstuvwxyz') + "'-";
  const found = new Set();
  const consider = candidate => { if (containsWord(data, candidate) || language === 'en' && englishContraction(candidate, data)) found.add(candidate); };
  const edits = spellingEdits(word, data.spellingIndex, data.engine);
  if (edits) {
    for (const edit of edits) {
      const candidate = edit.slice(1);
      if (edit[0] === '1' || data.analyses.has(candidate) || language === 'en' && englishContraction(candidate, data)) found.add(candidate);
    }
    if (word.length === 3) return [...found].filter(candidate => data.common.has(candidate));
  } else if (word.length === 3) {
    for (let index = 0; index < 2; index++) consider(word.slice(0, index) + word[index + 1] + word[index] + word.slice(index + 2));
    return [...found].filter(candidate => data.common.has(candidate));
  }
  if (!edits) for (let i = 0; i <= word.length; i++) {
    consider(word.slice(0, i) + word.slice(i + 1));
    if (i < word.length - 1) consider(word.slice(0, i) + word[i + 1] + word[i] + word.slice(i + 2));
    for (const letter of alphabet) { consider(word.slice(0, i) + letter + word.slice(i)); if (i < word.length) consider(word.slice(0, i) + letter + word.slice(i + 1)); }
  }
  if (!found.size) for (let i = 1; i < word.length; i++) if (word[i] === word[i - 1]) {
    const simplified = word.slice(0, i) + word.slice(i + 1);
    for (let j = 0; j < simplified.length; j++) consider(simplified.slice(0, j) + simplified[j] + simplified.slice(j));
  }
  return [...found];
}

function russianGerundCommas(text, tokens, phrases) {
  const positions = new Set();
  const gap = (left, right) => /^[\t \u00a0]+$/u.test(text.slice(left.end, right.start));
  const finite = token => token?.analyses.some(item => item.pos === 'verb' && item.tense !== 'infinitive'
    && (item.tense !== 'imperative' || !token.analyses.some(reading => reading.pos === 'noun'))) && !token.analyses.some(item => item.tag === 'ADV');
  const subject = (token, previous) => !previous?.analyses.some(item => item.tag === 'PREP') && (subjectPronouns.ru[token?.word] || token?.analyses.some(item => item.pos === 'noun' && item.case === 'Nom') && !token.analyses.some(item => item.case === 'V'));
  const modifier = token => token?.analyses.some(item => /^(?:ADV|PART|PTC|PARTICLE)$/iu.test(item.tag));
  // A place complement stays with the preceding verb. In particular, «дома» in «из дома» also has an adverb reading.
  const movesWithNext = index => modifier(tokens[index]) && !/^(?:и|а|да|но|дома|домой|обратно|внутрь|наружу|туда|сюда|оттуда|здесь|там)$/u.test(tokens[index].word)
    && !(index > first && tokens[index - 1].analyses.some(item => item.tag === 'PREP') && gap(tokens[index - 1], tokens[index]));
  const idiomatic = index => [index, index - 1].some(start => start >= 0 && phrases.some(phrase => phrase.every((word, offset) => tokens[start + offset]?.word === word && (!offset || gap(tokens[start + offset - 1], tokens[start + offset])))));
  const mark = (left, right) => { if (left && right && gap(left, right)) positions.add(left.end); };
  let first = 0;
  const inspect = end => {
    for (let index = first; index < end; index++) {
      const token = tokens[index];
      if (!token.analyses.some(item => item.pos === 'gerund') || idiomatic(index)) continue;
      const homonyms = token.analyses.filter(item => item.pos !== 'gerund');
      if (homonyms.some(item => item.pos !== 'noun')) continue;
      let start = index;
      while (start > first && (tokens[start - 1].word === 'не' || movesWithNext(start - 1)) && gap(tokens[start - 1], tokens[start])) start--;
      // An existing comma can start the turn before a prepositional modifier («с трудом удерживая»).
      if (start >= first + 2 && tokens[start - 2].analyses.some(item => item.tag === 'PREP') && gap(tokens[start - 2], tokens[start - 1])
        && (start === first + 2 || !gap(tokens[start - 3], tokens[start - 2]))) start -= 2;
      const before = tokens.slice(first, start), initial = !before.length, afterSubject = subject(before.at(-1), before.at(-2));
      const priorPredicate = before.some(finite);
      if (!initial && !afterSubject && !priorPredicate) continue;
      const conjunction = before.findLastIndex(item => ['и', 'или'].includes(item.word));
      if (conjunction > 0 && before[conjunction - 1].analyses.some(item => item.tag === 'ADV' || item.case === 'T')) continue;
      const coordinated = ['и', 'или', 'либо'].includes(before.at(-1)?.word)
        && before.slice(0, -1).findLast(item => finite(item) || item.analyses.some(reading => reading.pos === 'gerund'))?.analyses.some(item => item.pos === 'gerund');
      if (tokens.slice(index + 1, end).some(item => /^(?:котор|что$|как$)/u.test(item.word))) continue;
      let boundary = -1;
      for (let next = index + 1; next < end; next++) {
        const before = tokens[next - 1], word = tokens[next];
        if (before.analyses.some(item => item.tag === 'PREP') || word.analyses.some(item => item.case === 'R') && /(?:[дт]цать|десят|сот|тысяч|десяток|сотн[ия])$/u.test(before.word)) continue;
        if (word.analyses.some(item => item.person === '1') && /(?:шую|ную|ую|юю)$/u.test(before.word)) continue;
        if (subject(tokens[next], tokens[next - 1])) {
          let predicate = next + 1;
          while (predicate < end && modifier(tokens[predicate]) && gap(tokens[predicate - 1], tokens[predicate])) predicate++;
          if (finite(tokens[predicate]) && gap(tokens[predicate - 1], tokens[predicate])) { boundary = next; break; }
        }
        if (finite(tokens[next])) { boundary = next; break; }
      }
      if (homonyms.length) {
        let predicate = boundary;
        while (predicate >= 0 && predicate < end && !finite(tokens[predicate])) predicate++;
        if (predicate < 0 || predicate >= end || !tokens[predicate].analyses.some(item => item.pos === 'verb' && item.tag.split(':').includes('TRANS'))) continue;
        let object = predicate + 1;
        while (object < end && tokens[object].analyses.some(item => item.pos === 'adjective') && gap(tokens[object - 1], tokens[object])) object++;
        if (!tokens[object]?.analyses.some(item => item.pos === 'noun' && item.case === 'V') || !gap(tokens[object - 1], tokens[object])) continue;
      }
      if (boundary >= index + 1) {
        if (!initial && !coordinated && !['будто', 'словно'].includes(tokens[start - 1].word)) mark(tokens[start - 1], tokens[start]);
        if (/[,—–…]/u.test(text.slice(token.end, tokens[boundary].start))) continue;
        let closing = boundary;
        while (closing > index + 1 && movesWithNext(closing - 1) && gap(tokens[closing - 1], tokens[closing])) closing--;
        if (tokens[closing - 1].word === 'и' && closing > index + 1 && priorPredicate) closing--;
        const conjunction = tokens[closing - 1];
        if (!['но', 'а', 'зато', 'однако'].includes(conjunction.word)
          || !/,/u.test(text.slice(tokens[closing - 2]?.end ?? 0, conjunction.start))) mark(conjunction, tokens[closing]);
      } else if (boundary === -1 && priorPredicate && !coordinated && index + 1 < end) {
        if (!['будто', 'словно', 'точно'].includes(tokens[start - 1]?.word)) mark(tokens[start - 1], tokens[start]);
      }
    }
  };
  for (let index = 1; index <= tokens.length; index++) {
    if (index === tokens.length || /[.!?;:\r\n]/u.test(text.slice(tokens[index - 1].end, tokens[index].start))) { inspect(index); first = index; }
  }
  return positions;
}

function overlaps(ranges, start, end) {
  let low = 0, high = ranges.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (ranges[middle][1] <= start) low = middle + 1;
    else high = middle;
  }
  return low < ranges.length && ranges[low][0] < end;
}

export async function checkLanguageText(text, options = {}) {
  text = String(text || '');
  const language = ['ru', 'uk', 'en'].includes(options.lang) ? options.lang : inferLanguage(text);
  const data = await dictionary(language);
  options.signal?.throwIfAborted();
  const ignored = new Set(Array.from(options.ignoredWords || [], normalize));
  const lookup = options.localLookup ?? TYPO_LOOKUP;
  const authorRule = word => ['user', 'override'].includes(lookup[word]?.source);
  const requested = options.requestedWords && new Set([...options.requestedWords].map(normalize));
  const tokens = [...text.matchAll(wordPattern)].map(match => {
    const lookupKey = normalizeTypoToken(match[0].normalize('NFC'));
    const word = lookupKey.replaceAll('’', "'");
    const analyses = authorRule(lookupKey) ? [] : data.analyses.get(word) || [];
    const exact = language === 'ru' && /ё/iu.test(match[0]) ? analyses.filter(a => a.word.toLowerCase() === match[0].toLowerCase()) : [];
    return { raw: match[0], word, lookupKey, start: match.index, end: match.index + match[0].length, analyses: exact.length ? exact : analyses };
  });
  const context = language === 'en' ? null : tokenContext(text, tokens, data.engine);
  const issues = [], identifiers = new Set();
  const opaque = [...text.matchAll(/https?:\/\/[^\s]+|\b[\w.+-]+@[\w.-]+\.[\p{L}]+|`[^`]*`/gu)].map(match => [match.index, match.index + match[0].length]);
  const ignoredRanges = [], authorRanges = [];
  for (const token of tokens) {
    if (ignored.has(token.word)) ignoredRanges.push([token.start, token.end]);
    if (authorRule(token.lookupKey)) authorRanges.push([token.start, token.end]);
  }
  const blocked = (start, end, allowAuthor) => overlaps(opaque, start, end) || overlaps(ignoredRanges, start, end) || !allowAuthor && overlaps(authorRanges, start, end);
  const add = (start, end, replacements, category, ruleId, message, requiresChoice = false) => {
    if (blocked(start, end, ruleId === 'author-typo-dictionary')) return;
    let suggestions = [...new Set(replacements)].filter(value => typeof value === 'string' && value !== text.slice(start, end) && value.length <= 256);
    if (!suggestions.length) return;
    const capitalization = category !== 'capitalization' && issues.find(issue => issue.start === start && issue.end === end && issue.category === 'capitalization');
    if (capitalization) {
      suggestions = suggestions.map(value => preserveCase(capitalization.correct, value));
      issues.splice(issues.indexOf(capitalization), 1);
    }
    const id = `${start}:${end}:${suggestions[0]}`;
    if (identifiers.has(id)) return;
    identifiers.add(id);
    issues.push({ start, end, rawText: text.slice(start, end), correct: requiresChoice ? undefined : suggestions[0], suggestions, label: labels[category], category, issueType: category, ruleId, source: 'rules', language, ...(message ? { message } : {}), ...(requiresChoice ? { requiresChoice: true } : {}) });
  };
  const replaceToken = (token, values, category, ruleId) => add(token.start, token.end, values.map(value => preserveCase(token.raw, value)), category, ruleId);
  const matches = (regex, transform, category, ruleId) => { for (const match of text.matchAll(regex)) add(match.index, match.index + match[0].length, [transform(match)], category, ruleId); };
  const gerundBoundaries = language === 'ru' ? russianGerundCommas(text, tokens, data.adverbialPhrases) : new Set();
  const contextualPunctuation = language === 'ru' ? russianContextPunctuation(text, tokens, data) : null;
  const known = word => containsWord(data, word);
  if (language === 'ru') russianProseIssues(text, tokens, add, known, (analysis, target) => inflections(data, analysis, target), data.analyses);
  const spaceGap = (left, right) => /^[\t \u00a0]+$/u.test(text.slice(left.end, right.start)) && !gerundBoundaries.has(left.end)
    && !contextualPunctuation?.commaPositions.has(left.end) && !contextualPunctuation?.phraseTokens.has(left.start) && !contextualPunctuation?.phraseTokens.has(right.start);

  for (const position of gerundBoundaries) add(position, position, [','], 'punctuation', 'gerund-clause-comma');
  for (const issue of contextualPunctuation?.issues || []) add(issue.start, issue.end, issue.suggestions, issue.category, issue.ruleId, issue.message, issue.requiresChoice);

  matches(/\s+[,;:](?=\s|[\p{L}«“])/gu, match => match[0].trimStart(), 'punctuation', 'punctuation-space-before');
  matches(/[,;:](?=[\p{L}«“])/gu, match => match[0] + ' ', 'punctuation', 'punctuation-space-after');
  matches(/,{2,}/gu, () => ',', 'punctuation', 'punctuation-repeated-comma');
  matches(language === 'ru' ? /(?<![.!?])\.{2}(?!\.)/gu : /(?<!\.)\.{2}(?!\.)/gu, () => '.', 'punctuation', 'punctuation-double-period');

  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index], previous = tokens[index - 1], next = tokens[index + 1];
    if (ignored.has(token.word) || overlaps(opaque, token.start, token.end)) continue;
    if (typeof lookup[token.lookupKey]?.correct === 'string' && normalize(lookup[token.lookupKey].correct) !== token.word) {
      const entry = lookup[token.lookupKey];
      add(token.start, token.end, [['user', 'override'].includes(entry.source) ? entry.correct : preserveCase(token.raw, entry.correct)], 'spelling', 'author-typo-dictionary');
    }
    if (authorRule(token.lookupKey)) continue;
    if (previous && previous.word === token.word && spaceGap(previous, token) && !(language === 'en' && ['had', 'that', 'is'].includes(token.word))) add(previous.end, token.end, [''], 'repetition', 'repeated-adjacent-word');
    // Keep the previous word's final code unit so the regex's ^ cannot match at the slice boundary.
    const before = text.slice(previous ? previous.end - 1 : 0, token.start);
    const dialogueAttribution = contextualPunctuation?.authorStarts.has(token.start)
      || language === 'ru' && /(?:[!?](?:\.{2})?|…|\.{3})[»”]?\s+[—–]\s*$/u.test(before) && /(?:^|:\s*)[«“—–-]/u.test(text.trimStart())
      || language !== 'en' && /[.!?…][»”]?\s+[—–]\s*$/u.test(before) && token.analyses.some(item => item.pos === 'verb') && subjectPronouns[language][next?.word];
    const afterAddress = previous && addressAbbreviations[language]?.has(previous.word) && periodGap.test(text.slice(previous.end, token.start));
    const proper = data.properForms.get(token.word);
    if (token.raw[0] === token.raw[0].toLowerCase()) {
      const capitalized = token.raw[0].toUpperCase() + token.raw.slice(1);
      if (afterAddress && (proper || token.analyses.some(item => /:(?:Name|Patr|Fam):|:prop:/u.test(item.tag)))) {
        replaceToken(token, [proper || capitalized], 'capitalization', 'address-name-capitalization');
      } else if (!afterAddress && !dialogueAttribution && !(language === 'ru' && /(?:…|\.{3})\s*$/u.test(before) && token.analyses.some(item => item.tag === 'CONJ')) && token.analyses.length && (options.sentenceStart !== false || previous || before.trim())
        && /(?:^|[.!?…]\s+|\n)\s*(?:[—–«“]\s*)?$/u.test(before) && !followsAbbreviation(text, tokens, index, language)) {
        replaceToken(token, [capitalized], 'capitalization', 'sentence-capitalization');
      }
    }
    if (language === 'ru' && token.raw[0] === token.raw[0].toLowerCase()) {
      const personalName = token.analyses.some(item => /:(?:Name|Patr|Fam):/u.test(item.tag));
      const ordinaryReading = token.analyses.some(item => !/:(?:Name|Patr|Fam):/u.test(item.tag));
      if (personalName && !ordinaryReading && !(previous && spaceGap(previous, token) && previous.analyses.some(item => item.tag.startsWith('NumC:')))) {
        const clauseStart = context ? tokens[context[index * 2 + 1]].start
          : Math.max(...['.', '!', '?', ';', ':', '\n'].map(mark => text.lastIndexOf(mark, token.start - 1))) + 1;
        const isFiniteVerb = item => item.analyses.some(analysis => analysis.pos === 'verb' && analysis.tense !== 'infinitive');
        let verbalContext = next && isFiniteVerb(next);
        for (let i = index - 1; !verbalContext && i >= 0 && tokens[i].start >= clauseStart; i--) verbalContext = isFiniteVerb(tokens[i]);
        if (verbalContext) replaceToken(token, [proper || token.raw[0].toUpperCase() + token.raw.slice(1)], 'capitalization', 'personal-name-capitalization');
      }
    }
    const locationContext = previous && ['в', 'во', 'у', 'до', 'из', 'із', 'in', 'to', 'from'].includes(previous.word);
    const ordinaryNoun = language === 'ru' && token.analyses.some(item => !/:(?:Name|Patr|Fam|Geo)(?::|$)/u.test(item.tag))
      || language === 'uk' && token.analyses.some(item => item.pos === 'noun' && !item.tag.includes(':prop:')) || language === 'en' && token.analyses.some(item => ['NN', 'NNS'].includes(item.tag));
    const geographic = language === 'ru' && locationContext && spaceGap(previous, token) && tokens[index - 2]?.analyses.some(item =>
      /^(?:приехать|прилететь|улететь|переехать|родиться|уехать|отправиться|прибыть|путешествовать)$/u.test(item.lemma));
    if (proper && locationContext && (!ordinaryNoun || geographic) && token.raw[0] === token.raw[0].toLowerCase()) replaceToken(token, [proper], 'capitalization', 'dictionary-proper-name-capitalization');

    if (language !== 'en' && previous && spaceGap(previous, token)) {
      const relative = language === 'ru' ? /^котор(?:ый|ая|ое|ые|ую|ого|ой|ых|ому|ым|ыми|ом)$/u : /^як(?:ий|а|е|і|у|ого|ої|их|ому|им|ими)$/u;
      const complement = token.word === (language === 'ru' ? 'что' : 'що') && previous.analyses.some(item => speechVerbs[language].has(normalize(item.lemma))) && !['угодно', 'попало', 'завгодно'].includes(next?.word);
      let antecedent = previous.analyses.some(item => item.pos === 'noun') && !previous.analyses.some(item => item.tag === 'PREP');
      if (antecedent && language === 'ru' && ['которого', 'которой', 'которых'].includes(token.word)) {
        // A prepositional or possessive group can already belong to the relative clause.
        let head = index - 1;
        if (tokens[head - 1]?.analyses.some(item => item.tag === 'PREP') && spaceGap(tokens[head - 1], previous)) head--;
        const joined = head < index - 1 && ['и', 'но', 'а'].includes(tokens[head - 1]?.word);
        antecedent = !joined && next?.analyses.some(item => item.pos === 'verb') && !(head && /[,—–]/u.test(text.slice(tokens[head - 1].end, tokens[head].start)));
      }
      if (complement || relative.test(token.word) && antecedent) add(previous.end, previous.end, [','], 'punctuation', complement ? 'complement-clause-comma' : 'relative-clause-comma');
      const causal = token.word === (language === 'ru' ? 'потому' : 'тому') && next?.word === (language === 'ru' ? 'что' : 'що');
      if (causal && spaceGap(token, next)) add(previous.end, previous.end, [','], 'punctuation', 'causal-clause-comma');
      if (language === 'ru' && token.raw === 'т' && next?.raw === 'е' && text[next.end] === '.' && periodGap.test(text.slice(token.end, next.start))) {
        add(previous.end, previous.end, [','], 'punctuation', 'explanatory-abbreviation-comma');
      }
    }
    if (language === 'en' && ['however', 'moreover', 'nevertheless', 'therefore'].includes(token.word) && /(?:^|[.!?]\s+)$/u.test(before) && next && spaceGap(token, next) && !(token.word === 'however' && next.analyses.some(item => item.pos === 'adjective'))) add(token.end, token.end, [','], 'punctuation', 'introductory-adverb-comma');

    if (next && spaceGap(token, next)) {
      let nouns = next.analyses.filter(item => item.pos === 'noun' && !item.tag.includes('&pron') && !(next.raw === next.raw.toLowerCase() && /(?:^|:)(?:Fam|Name)(?::|$)|:prop:(?:fname|lname)/u.test(item.tag)));
      const following = tokens[index + 2];
      const modifierHead = following && spaceGap(next, following) && next.analyses.some(item => item.pos === 'adjective' && item.case
        && following.analyses.some(head => head.pos === 'noun' && head.case === item.case && head.number === item.number && (head.number === 'p' || head.gender === item.gender)));
      if (modifierHead) nouns = [];
      if (nouns.some(item => item.case !== 'v_kly')) nouns = nouns.filter(item => item.case !== 'v_kly');
      const possessives = previous && spaceGap(previous, token) ? previous.analyses.filter(item => item.pos === 'adjective' && ['мой', 'твой', 'наш', 'ваш', 'мій', 'твій', 'свій'].includes(normalize(item.lemma))) : [];
      const possessive = possessives.find(item => item.case === nominative[language]) || possessives[0];
      if (possessive) {
        const resolved = nouns.filter(item => item.number === possessive.number && (item.number === 'p' || item.gender === possessive.gender) && item.case === possessive.case);
        if (resolved.length) nouns = resolved;
      }
      if (pluralDeterminers[language].has(token.word) && nouns.length && !nouns.some(item => item.number === 'p')) {
        const values = nouns.flatMap(item => inflections(data, item, { number: 'p', case: nominative[language] }));
        replaceToken(next, values, 'grammar', 'determiner-noun-number');
      }
      const imperativeObject = token.analyses.some(item => item.pos === 'verb' && item.tense === 'imperative') && nouns.some(item => item.case === 'V');
      const adjectives = imperativeObject ? [] : token.analyses.filter(item => item.pos === 'adjective' && item.case
        && !(language === 'ru' && dativeAdjectives.has(normalize(item.lemma)) && nouns.some(noun => noun.case === 'D')));
      const alreadyAgrees = adjectives.some(adjective => nouns.some(noun => (!adjective.number || noun.number === adjective.number) && (!noun.gender || noun.gender === adjective.gender || noun.number === 'p') && noun.case === adjective.case));
      if (language !== 'en' && nouns.length && !alreadyAgrees && !['это', 'це'].includes(token.word)
        && !issues.some(item => item.start === next.start && ['prepositional-agreement', 'accusative-object'].includes(item.ruleId))) for (const adjective of adjectives) {
        if (pluralDeterminers[language].has(token.word)) continue;
        if (nouns.some(noun => (!adjective.number || noun.number === adjective.number) && (!noun.gender || noun.gender === adjective.gender || noun.number === 'p') && noun.case === adjective.case)) break;
        const noun = nouns.find(item => item.case === nominative[language]) || nouns[0];
        if (language === 'ru' && !noun.case) continue;
        if (language === 'ru' && !possibleRussianModifier(text, tokens, index, adjective, noun)) continue;
        replaceToken(token, inflections(data, adjective, { number: noun.number, gender: noun.number === 'p' ? '' : noun.gender, case: noun.case }), 'grammar', 'adjective-noun-agreement');
        break;
      }
      if (language !== 'en' && token.analyses.some(item => ['мой', 'твой', 'наш', 'ваш', 'мій', 'твій', 'свій'].includes(normalize(item.lemma))) && next.analyses.some(item => item.pos === 'adjective') && tokens[index + 2]?.analyses.some(item => item.pos === 'noun') && spaceGap(next, tokens[index + 2])) {
        const noun = tokens[index + 2].analyses.find(item => item.pos === 'noun' && item.case === nominative[language]);
        const adjective = token.analyses.find(item => item.pos === 'adjective' && item.case === nominative[language]);
        if (noun && adjective && (noun.gender !== adjective.gender || noun.number !== adjective.number)) replaceToken(token, inflections(data, adjective, { gender: noun.number === 'p' ? '' : noun.gender, number: noun.number, case: noun.case }), 'grammar', 'possessive-noun-agreement');
      }

      if (language === 'en' && ['a', 'an'].includes(token.word)) {
        const vowel = /^(?:[aeiou]|hour|honest|heir)/u.test(next.word) && !/^(?:uni[^nmd]|use|user|one|euro)/u.test(next.word);
        if ((token.word === 'an') !== vowel) replaceToken(token, [vowel ? 'an' : 'a'], 'grammar', 'indefinite-article');
      }

      const pronoun = subjectPronouns[language][token.word];
      const startsClause = !previous || /[.!?;,\n]/u.test(text.slice(previous.end, token.start)) || previous.word === 'the' && (!tokens[index - 2] || /[.!?;,\n]/u.test(text.slice(tokens[index - 2].end, previous.start)));
      const adjectiveModifier = language === 'en' && token.analyses.some(item => item.pos === 'adjective') && next.analyses.some(item => item.pos === 'noun');
      const genitiveDependent = language === 'ru' && previous && spaceGap(previous, token)
        && token.analyses.some(item => item.pos === 'noun' && item.case === 'R')
        && (previous.analyses.some(item => item.pos === 'noun') || !previous.analyses.length && containsWord(data, previous.word)
          && tokens[index - 2]?.analyses.some(item => item.pos === 'noun') && spaceGap(tokens[index - 2], previous));
      let governor = index - 1;
      if (language === 'ru') while (governor >= 0 && index - governor <= 3 && spaceGap(tokens[governor], tokens[governor + 1])
        && tokens[governor].analyses.some(item => item.pos === 'adjective' && item.case !== 'Nom'
          && token.analyses.some(noun => noun.pos === 'noun' && noun.case === item.case && noun.number === item.number && (noun.number === 'p' || noun.gender === item.gender)))) governor--;
      const inPrepositionalPhrase = governor >= 0 && spaceGap(tokens[governor], tokens[governor + 1]) && tokens[governor].analyses.some(item => item.tag === 'PREP');
      const nounSubjects = afterAddress || adjectiveModifier || genitiveDependent || inPrepositionalPhrase || ['коли', 'якщо', 'щоб', 'когда', 'если', 'чтобы'].includes(token.word) ? [] : token.analyses.filter(item => item.pos === 'noun' && !item.tag.includes('&pron') && (language === 'en' ? startsClause : item.case === nominative[language]));
      const subject = pronoun ? { number: pronoun[0], person: pronoun[1], gender: pronoun[2] || '' } : nounSubjects.length ? { number: nounSubjects[0].number, person: '3', gender: nounSubjects[0].gender } : null;
      const verb = language === 'en' && next.analyses.some(item => item.tag === 'MD') ? null : next.analyses.find(item => item.pos === 'verb' && item.tense !== 'infinitive' && (language !== 'en' || !['VBN', 'VBG'].includes(item.tag)));
      if (subject && verb && (language !== 'ru' || pronoun || possibleRussianSubject(text, tokens, index))) {
        if (language === 'en') {
          const fixed = next.word === 'has' && (subject.number === 'p' || subject.person !== '3') ? 'have' : next.word === 'have' && subject.number === 's' && subject.person === '3' ? 'has' : next.word === 'was' && subject.number === 'p' ? 'were' : next.word === 'were' && subject.number === 's' && subject.person !== '2' ? 'was' : null;
          if (fixed) replaceToken(next, [fixed], 'grammar', 'subject-verb-agreement');
          else if ((subject.number === 'p' || subject.person !== '3') && next.analyses.some(item => item.tag === 'VBZ') && !next.analyses.some(item => ['VB', 'VBP', 'VBD'].includes(item.tag))) replaceToken(next, (data.lemmas.get(normalize(verb.lemma)) || []).filter(item => ['VB', 'VBP'].includes(item.tag)).map(item => item.word), 'grammar', 'subject-verb-agreement');
          else if (subject.number === 's' && subject.person === '3' && next.analyses.some(item => ['VB', 'VBP'].includes(item.tag)) && !next.analyses.some(item => item.tag === 'VBZ') && (!next.analyses.some(item => item.tag === 'VBD') || /\b(?:every|daily|usually|always|often)\b/u.test(text.slice(next.end).split(/[.!?\n]/u)[0]))) replaceToken(next, inflections(data, verb, { person: '3', tense: 'present' }), 'grammar', 'subject-verb-agreement');
        } else {
          const verbs = next.analyses.filter(item => item.pos === 'verb' && item.tense === verb.tense);
          const agrees = candidate => verbs.some(item => item.number === candidate.number && (verb.tense === 'past' ? candidate.number === 'p' || !candidate.gender || item.gender === candidate.gender : !item.person || item.person === (candidate.person || '3')));
          let postSubject = index + 2;
          if (language === 'ru' && !pronoun && token.analyses.some(item => item.pos === 'noun' && item.case === 'V')) {
            while (postSubject < index + 5 && tokens[postSubject] && spaceGap(tokens[postSubject - 1], tokens[postSubject])
              && (tokens[postSubject].analyses.some(item => (item.pos === 'adjective' || item.tag.startsWith('PT:')) && item.case === 'Nom')
                || (!tokens[postSubject].analyses.length && /[шщ](?:ая|яя|ий|ый|ое|ее|ие|ые)$/u.test(tokens[postSubject].word)
                  && containsWord(data, tokens[postSubject].word)))) postSubject++;
          }
          const inversion = language === 'ru' && !pronoun && token.analyses.some(item => item.pos === 'noun' && item.case === 'V')
            && tokens[postSubject] && spaceGap(tokens[postSubject - 1], tokens[postSubject])
            && tokens[postSubject].analyses.some(item => item.pos === 'noun' && item.case === 'Nom' && agrees(item));
          if (!inversion && !agrees(subject) && !nounSubjects.some(agrees)) replaceToken(next, inflections(data, verb, { number: subject.number, tense: verb.tense, ...(verb.tense === 'past' ? { gender: subject.number === 'p' ? '' : subject.gender } : { person: subject.person }) }), 'grammar', 'subject-verb-agreement');
        }
      }
      if (language === 'en' && token.word === 'there' && next.word === 'is' && /^(?:two|three|four|five|six|seven|eight|nine|ten|\d+)\b/u.test(text.slice(next.end).trimStart())) replaceToken(next, ['are'], 'grammar', 'existential-number');
      if (language === 'en' && token.word === 'interested' && next.word === 'on') replaceToken(next, ['in'], 'grammar', 'interested-preposition');
      if (language === 'ru' && ['согласно', 'благодаря', 'вопреки'].includes(token.word)) {
        const noun = nouns.find(item => item.case === 'R');
        if (noun && !nouns.some(item => item.case === 'D')) replaceToken(next, inflections(data, noun, { case: 'D', number: noun.number }), 'grammar', 'dative-preposition');
      }
      if (language === 'uk' && token.word === 'згідно' && !['з', 'із', 'зі'].includes(next.word)) {
        const noun = nouns.find(item => item.case === 'v_rod');
        if (noun) add(token.start, next.end, inflections(data, noun, { case: 'v_oru', number: noun.number }).map(value => preserveCase(token.raw, `згідно з ${value}`)), 'grammar', 'according-to-instrumental');
        else if (/^[\p{L}]{4,}[ау]$/u.test(next.word)) {
          const candidate = next.word.slice(0, -1) + 'ом';
          if (dictionaryContains(data.membership, next.word) && dictionaryContains(data.membership, candidate)) add(token.start, next.end, [preserveCase(token.raw, `згідно з ${candidate}`)], 'grammar', 'according-to-instrumental');
        }
      }
      if (language === 'ru' && token.word === 'более' && next.analyses.some(item => item.tag.startsWith('ADJ:Sup'))) add(token.start, next.start, [''], 'grammar', 'double-comparison');
      if (language === 'ru' && token.analyses.some(item => normalize(item.lemma) === 'оплатить') && next.word === 'за') add(token.end, next.end, [''], 'grammar', 'pay-transitive-preposition');
      if (language === 'ru' && token.analyses.some(item => normalize(item.lemma) === 'скучать') && next.word === 'за' && tokens[index + 2]) {
        const pronouns = { тобой: 'тебе', мною: 'мне', мной: 'мне', ним: 'нему', ней: 'ней', вами: 'вам', ними: 'ним', нами: 'нам' };
        const object = tokens[index + 2];
        if (pronouns[object.word] && spaceGap(next, object)) add(next.start, object.end, [`по ${pronouns[object.word]}`], 'grammar', 'miss-dative-preposition');
      }
      if (language === 'uk' && token.word === 'самий' && /^(?:кращ|гірш|більш|менш|\p{L}+іш)/u.test(next.word)) add(token.start, next.end, [preserveCase(token.raw, 'най' + next.raw)], 'grammar', 'ukrainian-superlative');
      if (language === 'uk' && next.word === 'участь' && token.analyses.some(item => ['приймати', 'прийняти'].includes(normalize(item.lemma)))) {
        const source = token.analyses.find(item => item.pos === 'verb');
        const desired = normalize(source?.lemma) === 'прийняти' ? 'узяти' : 'брати';
        const root = data.lemmas.get(desired)?.find(item => item.pos === 'verb');
        if (source && root) replaceToken(token, inflections(data, root, { number: source.number, gender: source.gender, person: source.person, tense: source.tense }), 'usage', 'take-part-collocation');
      }
      if (language === 'uk' && next.word === 'міри' && token.analyses.some(item => normalize(item.lemma) === 'прийняти')) {
        const source = token.analyses.find(item => item.pos === 'verb'), root = data.lemmas.get('вжити')?.find(item => item.pos === 'verb');
        if (source && root) add(token.start, next.end, inflections(data, root, { number: source.number, gender: source.gender, person: source.person, tense: source.tense }).map(value => preserveCase(token.raw, value + ' заходів')), 'usage', 'take-measures-collocation');
      }
    }
    if (language !== 'en' && (subjectPronouns[language][token.word] || token.analyses.some(item => item.pos === 'noun' && item.case === nominative[language]))) {
      let first = context?.[index * 2];
      if (first === undefined) {
        const sentenceStart = Math.max(text.lastIndexOf('.', token.start - 1), text.lastIndexOf('!', token.start - 1), text.lastIndexOf('?', token.start - 1), text.lastIndexOf('\n', token.start - 1)) + 1;
        first = index;
        while (first > 0 && tokens[first - 1].start >= sentenceStart) first--;
      }
      const end = previous?.end === token.start ? index - 1 : index;
      const starters = language === 'ru' ? ['когда', 'если', 'чтобы'] : ['коли', 'якщо', 'щоб'];
      if (end - first >= 2 && starters.includes(tokens[first].word) && next?.analyses.some(item => item.pos === 'verb')
        && tokens.slice(first, end).some(item => item.analyses.some(analysis => analysis.pos === 'verb') || language === 'ru' && /[аеёиу]ло$/u.test(item.word))
        && !/[,;:]/u.test(text.slice(tokens[first].end, token.start))) {
        const boundary = tokens[index - 1];
        if (boundary && spaceGap(boundary, token)) add(boundary.end, boundary.end, [','], 'punctuation', 'initial-subordinate-clause');
      }
    }
    const letters = token.word.replace(/['\-]/gu, '');
    const alphabetMatches = language === 'en' ? /^[a-z]+$/u.test(letters) : language === 'ru' ? /^[а-яё]+$/u.test(letters) : /^[а-щьюяєіїґ]+$/u.test(letters);
    const ordinaryCase = token.raw === token.raw.toLowerCase();
    const titleCase = token.raw[0] === token.raw[0].toUpperCase() && token.raw.slice(1) === token.raw.slice(1).toLowerCase();
    const allCaps = token.raw.length >= 5 && token.raw === token.raw.toUpperCase();
    if (alphabetMatches && (!requested || requested.has(token.word)) && !token.analyses.length && !containsWord(data, token.word) && !(language === 'en' && englishContraction(token.word, data)) && !lookup[token.lookupKey] && !proper && (ordinaryCase || titleCase || allCaps)) {
      if (language === 'ru' && (russianWordForm(token, text, known, data.analyses) || issues.some(item => item.start === token.start && item.category === 'spelling'))) continue;
      const candidates = cachedSpellingCandidates(token.word, language, data).filter(candidate => ordinaryCase || data.common.has(candidate));
      const score = new Map();
      if (language === 'ru') for (const candidate of candidates) {
        score.set(candidate, russianCandidateScore(text, tokens, index, candidate, data.analyses.get(candidate) || []));
      }
      const precedingAdjective = previous?.analyses.find(item => item.pos === 'adjective' && item.case);
      const governingVerb = tokens[index - 2];
      const instrumental = language === 'ru' && governingVerb && spaceGap(governingVerb, previous) && spaceGap(previous, token)
        && governingVerb.analyses.some(item => item.pos === 'verb' && instrumentalObjectVerbs.has(normalize(item.lemma)))
        && (['его', 'ее', 'их', 'себя'].includes(previous.word) || previous.analyses.some(item => item.pos === 'noun' && item.case === 'V'));
      const matchesInstrumental = value => {
        const readings = data.analyses.get(value);
        return readings ? readings.some(item => item.pos === 'noun' && item.case === 'T' && !/:Fam:/u.test(item.tag))
          : /(?:ом|[её]м|ой|ою|ей|ею|ами|ями|ью)$/u.test(value);
      };
      candidates.sort((a, b) => {
        const suitable = value => data.analyses.get(value)?.some(item => precedingAdjective && item.pos === 'noun' && item.case === precedingAdjective.case && item.number === precedingAdjective.number && (item.number === 'p' || item.gender === precedingAdjective.gender)
          || item.pos === 'adjective' && next?.analyses.some(noun => noun.pos === 'noun' && (language === 'en' || noun.case === item.case && noun.number === item.number && (noun.number === 'p' || noun.gender === item.gender))));
        const accidentalRepeat = value => token.word.replace(/(.)\1/u, '$1') === value;
        const prefix = value => { let length = 0; while (length < value.length && value[length] === token.word[length]) length++; return length; };
        return (instrumental ? Number(matchesInstrumental(b)) - Number(matchesInstrumental(a)) : 0)
          || (language === 'ru' ? score.get(b) - score.get(a) : 0)
          || Number(suitable(b)) - Number(suitable(a)) || Number(accidentalRepeat(b)) - Number(accidentalRepeat(a)) || Number(data.analyses.has(b)) - Number(data.analyses.has(a)) || Number(data.common.has(b)) - Number(data.common.has(a)) || prefix(b) - prefix(a) || a.localeCompare(b, language);
      });
      if (candidates.length) {
        const choices = candidates.slice(0, 12).map(candidate => language === 'ru' && /ё/iu.test(token.raw)
          ? data.analyses.get(candidate)?.find(a => a.word.includes('ё'))?.word || candidate : candidate);
        replaceToken(token, choices, 'spelling', 'dictionary-edit-distance');
      }
    }
  }
  return issues.sort((a, b) => a.start - b.start || b.end - a.end);
}
