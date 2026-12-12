import { INFINITIVE_GOVERNORS } from './language-data/russian-infinitive-frames.js';

const personalSubjects = new Set(['я', 'ты', 'он', 'она', 'оно', 'мы', 'вы', 'они']);
const clauseConjunctions = new Set(['чтобы', 'хотя', 'поскольку', 'когда', 'если', 'пока']);
const interrogativeAdverbs = new Set(['почему', 'зачем']);
const clauseMarkers = new Set([...interrogativeAdverbs, ...clauseConjunctions, 'что', 'как', 'особенно']);
const speechPredicates = new Set(['говорить', 'сказать', 'спросить', 'ответить', 'проговорить', 'произнести', 'вымолвить', 'прошептать', 'воскликнуть', 'выкрикнуть', 'подумать', 'пробормотать']);
const perceptionPredicates = new Set(['видеть', 'увидеть', 'слышать', 'услышать', 'чувствовать', 'почувствовать', 'замечать', 'заметить', 'вспомнить', 'помнить', 'понимать', 'понять']);
const commaMessage = 'В этой конструкции нужна запятая.';

export function russianContextPunctuation(text, tokens, data) {
  const issues = [], commaPositions = new Set(), phraseTokens = new Set(), authorStarts = new Set(), authorRanges = [];
  const gap = (left, right) => left && right && /^[\t \u00a0]+$/u.test(text.slice(left.end, right.start));
  const finite = token => token?.analyses.some(item => item.pos === 'verb' && !['infinitive', 'imperative'].includes(item.tense));
  const imperative = token => token?.analyses.some(item => item.pos === 'verb' && item.tense === 'imperative')
    && !finite(token) && !token.analyses.some(item => item.pos === 'adjective' && item.case === 'Nom');
  const noun = token => token?.analyses.filter(item => item.pos === 'noun' && !item.tag.includes('&pron')) || [];
  const adjective = token => token?.analyses.filter(item => item.pos === 'adjective' && item.case && !/:(?:MPR|PRO)(?::|$)/u.test(item.tag)) || [];
  const addressModifier = token => token?.analyses.some(item => item.pos === 'adjective' && item.case === 'Nom');
  const nominative = token => noun(token).some(item => item.case === 'Nom');
  const predicate = token => finite(token) || token?.analyses.some(item => /^(?:PRDC$|ADJ:Short:|PT_Short:)/u.test(item.tag));
  const preposition = token => token?.analyses.some(item => item.tag === 'PREP');
  const functionWord = token => token?.analyses.some(item => /^(?:PREP|CONJ|PARTICLE|PNN|NumC|ADJ:MPR)(?::|$)/u.test(item.tag));
  const clausePredicate = sequence => sequence.some(predicate) || sequence.some((token, index) => (nominative(token) || personalSubjects.has(token.word))
    && adjective(sequence[index + 1]).some(item => item.case === 'Nom') && gap(token, sequence[index + 1]));
  const add = (start, end, replacement, ruleId, category = 'punctuation', message = commaMessage) => {
    if (text.slice(start, end) !== replacement) issues.push({ start, end, suggestions: [replacement], category, ruleId, message });
  };
  const comma = (position, ruleId) => {
    if (text[position] === ',' || commaPositions.has(position)) return;
    commaPositions.add(position); add(position, position, ',', ruleId);
  };
  const markBetween = (left, right, ruleId) => { if (gap(left, right)) comma(left.end, ruleId); };

  for (let index = 0; index < tokens.length - 1; index++) {
    const token = tokens[index], next = tokens[index + 1];
    if (token.word !== 'по' || !gap(token, next)) continue;
    const compound = `по-${next.word}`;
    if (compound !== 'по-видимому' && !data.analyses.get(compound)?.some(item => item.tag === 'ADV')) continue;
    if (compound === 'по-видимому' && !/^\s*,/u.test(text.slice(next.end))) continue;
    let following = index + 2;
    if (gap(next, tokens[following]) && noun(tokens[following]).some(item => item.case === 'D')) continue;
    while (following < tokens.length && following < index + 6 && gap(tokens[following - 1], tokens[following])
      && tokens[following].analyses.some(item => item.pos === 'adjective' && item.case === 'D')) following++;
    if (gap(tokens[following - 1], tokens[following]) && noun(tokens[following]).some(item => item.case === 'D')) continue;
    phraseTokens.add(token.start); phraseTokens.add(next.start);
    const prefix = token.raw === token.raw.toUpperCase() && next.raw === next.raw.toUpperCase()
      ? 'ПО-' : token.raw[0] === token.raw[0].toUpperCase() ? 'По-' : 'по-';
    add(token.start, next.end, prefix + next.raw, 'adverb-po-hyphen', 'spelling', 'Наречие с приставкой по- пишется через дефис.');
  }
  inspectDialogues();

  const list = (analyses, ruleId, predicates) => {
    for (let start = 0; start < tokens.length; start++) {
      if (!analyses(tokens[start]).length) continue;
      let end = start + 1;
      let shared = new Set(analyses(tokens[start]).map(item => predicates(item)));
      while (end < tokens.length && /^[\t \u00a0]*,?[\t \u00a0]+$/u.test(text.slice(tokens[end - 1].end, tokens[end].start))) {
        const options = new Set(analyses(tokens[end]).map(item => predicates(item)));
        const intersection = new Set([...shared].filter(value => options.has(value)));
        if (!intersection.size) break;
        shared = intersection; end++;
      }
      let repeatedContinuation = false;
      if (analyses === listNouns && end - start === 2 && tokens[start].word !== tokens[start + 1].word
        && tokens[end]?.word === 'и' && gap(tokens[end - 1], tokens[end])) {
        let head = end + 1;
        while (head < end + 5 && gap(tokens[head - 1], tokens[head]) && tokens[head].analyses.some(item => /^(?:ADV|PARTICLE)$/u.test(item.tag))) head++;
        const lemmas = new Set(noun(tokens[start]).map(item => item.lemma));
        repeatedContinuation = gap(tokens[head - 1], tokens[head]) && noun(tokens[head]).some(item => lemmas.has(item.lemma) && shared.has(predicates(item)));
      }
      if (end - start >= 3 || repeatedContinuation) {
        const chain = tokens.slice(start, end);
        const names = chain.every(token => noun(token).some(item => /:(?:Name|Patr|Fam)(?::|$)/u.test(item.tag)));
        const headFollows = analyses === adjective && gap(tokens[end - 1], tokens[end]) && noun(tokens[end]).length;
        const nestedNouns = analyses === listNouns && shared.has('R') && (!shared.has('Nom') && !shared.has('V')
          || chain.some((token, index) => index && gap(chain[index - 1], token) && noun(token).some(item => item.case === 'R' && item.number === 's'))
            && (finite(tokens[end]) || tokens[start - 1]?.analyses.some(item => item.pos === 'adjective')));
        const pluralList = analyses === listNouns && shared.has('Nom')
          && chain.every(token => listNouns(token).some(item => item.number === 'p' && item.case === 'Nom'));
        const genitiveChain = analyses === listNouns && !pluralList && chain.slice(1).some((token, i) =>
          gap(chain[i], token) && noun(token).some(item => item.case === 'R')
          && (i > 0 && noun(chain[i]).some(item => item.case === 'R') || chain.slice(i + 2).some(item => noun(item).some(n => n.case === 'R'))
            || /,/u.test(text.slice(chain[0].end, chain.at(-1).start)) && !shared.has('Nom')));
        const clauseBoundary = analyses === listNouns && /,/u.test(text.slice(chain[0].end, chain.at(-1).start))
          && chain.some((word, i) => i > 0 && gap(chain[i - 1], word)
            && (noun(word).some(a => a.case === 'R') || word.analyses.some(a => a.tag === 'ADV')
              || adjective(chain[i - 1]).length || /^\p{Lu}/u.test(chain[i - 1].raw) && i > 1));
        if (!names && !headFollows && !nestedNouns && !genitiveChain && !clauseBoundary) for (let index = start + 1; index < end; index++) markBetween(tokens[index - 1], tokens[index], ruleId);
      }
      start = end - 1;
    }
  };
  // A shared case alone also fits nested genitives, homonymous verbs and even prepositions read as names.
  const listNouns = token => functionWord(token) || finite(token)
    ? [] : noun(token).filter(item => !/:(?:Name|Patr|Fam)(?::|$)/u.test(item.tag) || /^\p{Lu}/u.test(token.raw));
  list(listNouns, 'noun-enumeration-comma', item => item.case || 'Nom');
  list(adjective, 'adjective-enumeration-comma', item => `${item.case}:${item.number}:${item.number === 'p' ? '' : item.gender}`);

  for (let start = 0; start < tokens.length - 2; start++) {
    let end = start + 1;
    while (end < tokens.length && tokens[end].word === tokens[start].word
      && /^[\t \u00a0]*,?[\t \u00a0]+$/u.test(text.slice(tokens[end - 1].end, tokens[end].start))) end++;
    if (end - start >= 3 && !finite(tokens[start])) {
      for (let index = start + 1; index < end; index++) markBetween(tokens[index - 1], tokens[index], 'emphatic-repetition-comma');
      start = end - 1;
    }
  }

  let first = 0;
  for (let end = 1; end <= tokens.length; end++) {
    if (end < tokens.length && !/[.!?;:\r\n]/u.test(text.slice(tokens[end - 1].end, tokens[end].start))) continue;
    const sentence = tokens.slice(first, end);
    if (sentence.length === 3) {
      const [left, modal, right] = sentence;
      const independentInfinitive = token => token.analyses.length && token.analyses.every(item => item.pos === 'verb' && item.tense === 'infinitive')
        && !token.analyses.some(item => INFINITIVE_GOVERNORS.has(item.lemma.toLowerCase().replaceAll('ё', 'е')));
      if (independentInfinitive(left) && independentInfinitive(right) && left.word !== right.word
        && modal.analyses.some(item => item.tag === 'PRDC') && gap(left, modal) && gap(modal, right)) {
        const raw = text.slice(left.start, right.end);
        const insert = (position, sign) => raw.slice(0, position - left.start) + sign + raw.slice(position - left.start);
        issues.push({ start: left.start, end: right.end, suggestions: [insert(left.end, ','), insert(modal.end, ','), insert(left.end, ':'), insert(modal.end, ' —')],
          category: 'punctuation', ruleId: 'ambiguous-infinitive-boundary', requiresChoice: true,
          message: 'Возможны разные границы между частями предложения. Выберите знак и его место по смыслу: варианты меняют значение фразы.' });
      }
    }
    if (interrogativeAdverbs.has(sentence[0]?.word) && sentence.some(item => predicate(item) || item.analyses.some(analysis => analysis.pos === 'verb'))
      && sentence.filter(finite).length <= 1) {
      const mainAfterComma = sentence.some((token, index) => {
        if (!index || !/,/u.test(text.slice(sentence[index - 1].end, token.start))) return false;
        const following = sentence.slice(index);
        return following.some(item => finite(item) || imperative(item) || item.analyses.some(analysis => analysis.tag === 'PRDC'))
          || following.some((item, position) => (nominative(item) || personalSubjects.has(item.word))
            && following.slice(position + 1).some(word => word.analyses.some(analysis => /^(?:ADJ:Short:|PT_Short:)/u.test(analysis.tag))));
      });
      const last = sentence.at(-1), tail = text.slice(last.end, tokens[end]?.start ?? text.length), period = /^[\t ]*\.(?=\s|$)/u.exec(tail);
      if (period && !mainAfterComma) add(last.start, last.end + period[0].length, last.raw + '?', 'direct-question-mark', 'punctuation', 'Прямой вопрос заканчивается вопросительным знаком.');
    }
    for (let index = first; index < end; index++) {
      const token = tokens[index], previous = tokens[index - 1], next = tokens[index + 1];
      if (token.word === 'чтобы' && (index === first || /,/u.test(text.slice(previous.end, token.start)))
        && next?.analyses.some(a => a.tense === 'infinitive') && gap(token, next)) {
        for (let j = index + 2; j < Math.min(end, index + 9) && gap(tokens[j - 1], tokens[j]); j++) {
          if (/^(?:нужно|надо|необходимо|требуется|придется)$/u.test(tokens[j].word)
            && noun(tokens[j - 1]).some(a => a.case === 'V')) comma(tokens[j - 1].end, 'initial-purpose-clause');
        }
      }
      if (index === first) continue;
      if (token.word === 'как' && next?.word === 'например' && gap(token, next) && /,/u.test(text.slice(previous.end, token.start))
        && gap(next, tokens[index + 2])) comma(next.end, 'example-clause-comma');
      if (!gap(previous, token)) continue;
      if (!clauseMarkers.has(token.word)) continue;
      // Do not borrow a predicate from an earlier replica, or from a later unrelated clause.
      let start = index - 1;
      while (start > first && !/[,;:!?…]|[—–]/u.test(text.slice(tokens[start - 1].end, tokens[start].start))) start--;
      const precedingPredicate = tokens.slice(start, index).some(predicate);
      let finish = index + 1;
      while (finish < end && !/[,;:!?…]|[—–]/u.test(text.slice(tokens[finish - 1].end, tokens[finish].start))) finish++;
      const following = tokens.slice(index + 1, finish);
      const predicateFollows = clausePredicate(following) || following.some(item => item.analyses.some(analysis => analysis.pos === 'verb' && analysis.tense === 'infinitive'));
      if (interrogativeAdverbs.has(token.word) && predicateFollows && tokens.slice(first, index).some(item => predicate(item) || imperative(item))) comma(previous.end, 'indirect-question-comma');
      const purpose = token.word === 'чтобы' && (precedingPredicate || noun(previous).length) && tokens.slice(index + 1, end).some(item => predicate(item) || item.analyses.some(a => a.tense === 'infinitive'));
      if (clauseConjunctions.has(token.word) && (precedingPredicate && predicateFollows || purpose)
        && !['угодно', 'попало', 'бы'].includes(next?.word)) {
        let boundary = index - 1;
        if (['только', 'лишь', 'даже', 'особенно', 'аж'].includes(previous.word) && boundary > first && gap(tokens[boundary - 1], previous)) boundary--;
        const left = tokens[boundary];
        if (!['или', 'и', 'да', 'а', 'но', 'либо', 'что'].includes(left.word)
          && !(token.word === 'пока' && !following.some(finite))
          && !personalSubjects.has(left.word)) comma(left.end, 'subordinate-conjunction-comma');
      }
      const demonstrative = previous.word === 'том' && ['о', 'об', 'на', 'в', 'при'].includes(tokens[index - 2]?.word);
      const relativeClause = noun(previous).length && next && finite(next) && !functionWord(previous)
        && !['только', 'вот', 'мало', 'если', 'кое', 'лишь'].includes(previous.word);
      const omittedCopula = /^(?:посмотр|увид|узна)/u.test(previous.word) && /^(?:тут|там|здесь)$/u.test(next?.word);
      if (token.word === 'что' && ((precedingPredicate || demonstrative) && clausePredicate(following) || relativeClause || omittedCopula)
        && !['угодно', 'попало', 'либо', 'нибудь'].includes(next?.word)
        && !preposition(previous) && !['потому', 'оттого', 'так', 'более', 'только', 'если', 'и', 'или', 'лишь', 'кое'].includes(previous.word)) comma(previous.end, 'finite-complement-comma');
      if (token.word === 'как' && following.some(finite)
        && (previous.analyses.some(item => item.pos === 'verb' && perceptionPredicates.has(item.lemma))
          || next.word === 'только' && precedingPredicate && !['и', 'но', 'а'].includes(previous.word))) comma(previous.end, 'indirect-question-comma');
      if (token.word === 'особенно' && noun(previous).length && next && noun(next).length) comma(previous.end, 'attached-detail-comma');
    }
    for (let index = first; index < end; index++) {
      let head = index;
      while (head < end && addressModifier(tokens[head]) && gap(tokens[head], tokens[head + 1])) head++;
      if (head >= end || !nominative(tokens[head])) continue;
      if (authorRanges.some(([start, finish]) => tokens[head].start >= start && tokens[head].start < finish)) continue;
      let last = head;
      while (last + 1 < end && addressModifier(tokens[last + 1]) && gap(tokens[last], tokens[last + 1])) last++;
      const after = tokens[last + 1], before = tokens[index - 1];
      const animate = noun(tokens[head]).some(item => item.case === 'Nom' && /:(?:Anim|Name|Patr|Fam):/u.test(item.tag));
      const addressed = imperative(after) || ['ты', 'вы'].includes(after?.word) && tokens.slice(last + 2, end).some(item => finite(item) || imperative(item));
      if (index === first && addressed && (animate || last > head) && gap(tokens[last], after)) {
        comma(tokens[last].end, 'address-comma'); index = last; continue;
      }
      const dependent = index > first && noun(tokens[head]).some(item => item.case === 'R') && (noun(before).length || preposition(before) || before.analyses.some(a => a.pos === 'adjective'));
      if (index > first && last === end - 1 && animate && !dependent && sentence.some(imperative) && gap(before, tokens[index])) comma(before.end, 'address-comma');
      if (index === first + 1 && personalSubjects.has(tokens[first].word) && head > index
        && finite(after) && (gap(tokens[first], tokens[index]) || /^[\t ]*,[\t ]*$/u.test(text.slice(tokens[first].end, tokens[index].start))) && gap(tokens[last], after)) {
        comma(tokens[first].end, 'personal-pronoun-apposition'); comma(tokens[last].end, 'personal-pronoun-apposition');
      }
      index = last;
    }
    first = end;
  }

  function tokenIndexAt(offset) {
    let left = 0, right = tokens.length;
    while (left < right) {
      const middle = (left + right) >>> 1;
      if (tokens[middle].start < offset) left = middle + 1; else right = middle;
    }
    return left;
  }
  function tokenAt(offset) { return tokens[tokenIndexAt(offset)]; }
  function inspectDialogues() {
    for (const paragraph of text.matchAll(/[^\r\n]+/gu)) {
      const body = paragraph[0], origin = paragraph.index, opening = /^[\t ]*([—–-])[\t ]+/u.exec(body);
      const allCaps = !/\p{Ll}/u.test(body);
      if (!opening && !/^[\t ]*[«“]/u.test(body)) continue;
      const separators = [...body.matchAll(/[\t ]+([—–-])[\t ]+/gu)];
      for (let index = 0; index < separators.length; index++) {
        const separator = separators[index], dash = origin + separator.index + separator[0].indexOf(separator[1]);
        const authorStart = origin + separator.index + separator[0].length;
        const authorIndex = tokenIndexAt(authorStart);
        const author = tokens[authorIndex];
        if (!author || author.start !== authorStart) continue;
        const paragraphEnd = origin + body.length;
        const followingDash = separators[index + 1];
        const end = followingDash ? origin + followingDash.index : paragraphEnd;
        const authorWords = tokens.slice(authorIndex, authorIndex + 8).filter(item => item.start < end);
        const speech = authorWords.findIndex((item, position) =>
          (position === 0 || authorWords.slice(0, position).every((word, i) => gap(word, authorWords[i + 1])))
          && item.analyses.some(reading => reading.pos === 'verb' && speechPredicates.has(reading.lemma))
          && authorWords.slice(0, position + 1).some(finite));
        if (!finite(author) && speech < 0) continue;
        let speakerIndex = authorIndex + 1;
        while (speakerIndex < authorIndex + 4 && gap(tokens[speakerIndex - 1], tokens[speakerIndex])
          && tokens[speakerIndex].analyses.some(item => /^(?:ADV|PARTICLE)$/u.test(item.tag))) speakerIndex++;
        const speaker = tokens[speakerIndex];
        const speakerSubject = personalSubjects.has(speaker?.word) || noun(speaker).some(item => item.case === 'Nom' && /:(?:Anim|Name|Patr|Fam):/u.test(item.tag));
        const utterance = tokens.slice(tokenIndexAt(origin), tokenIndexAt(origin + separator.index));
        const completeSpeech = utterance.some(item => predicate(item) || imperative(item) || personalSubjects.has(item.word) || noun(item).length || /^(?:INTJ|PARTICLE)$/u.test(item.analyses[0]?.tag || ''));
        if ((!speakerSubject || !gap(tokens[speakerIndex - 1], speaker)) && speech < 0 || !completeSpeech) continue;
        if (opening?.[1] === '-') {
          const offset = origin + opening[0].indexOf('-');
          add(offset, offset + 1, '—', 'dialogue-dash', 'punctuation', 'Реплика начинается с тире.');
        }
        authorStarts.add(author.start);
        if (!allCaps && author.raw[0] !== author.raw[0].toLowerCase()) add(author.start, author.end, author.raw.toLowerCase(), 'dialogue-author-case', 'capitalization', 'Слова автора после реплики начинаются со строчной буквы.');
        if (separator[1] === '-') add(dash, dash + 1, '—', 'dialogue-dash', 'punctuation', 'Реплика и слова автора разделяются тире.');
        let finish = origin + separator.index;
        while (finish > origin && /[\t ]/u.test(text[finish - 1])) finish--;
        const punctuation = text[finish - 1];
        const quoted = /[»”]/u.test(punctuation), inside = quoted ? text[finish - 2] : punctuation;
        const speechEnd = text.slice(origin, finish).replace(/[»”]$/u, '');
        const completeSentence = /[!?…]$|\.{3}$|[!?]\.{2}$/u.test(speechEnd);
        if (!/[,!?…]/u.test(inside) && !completeSentence) {
          if (inside === '.' && interrogativeAdverbs.has(utterance[0]?.word)) add(finish - (quoted ? 2 : 1), finish - (quoted ? 1 : 0), '?', 'direct-question-mark');
          else if (inside === '.' && !quoted) add(finish - 1, finish, ',', 'dialogue-author-comma');
          else comma(finish, 'dialogue-author-comma');
        }
        const continuation = separators[index + 1];
        authorRanges.push([authorStart, continuation ? origin + continuation.index : origin + body.length]);
        if (continuation) {
          const nextStart = origin + continuation.index + continuation[0].length;
          const word = tokenAt(nextStart);
          let authorEnd = origin + continuation.index;
          while (authorEnd > authorStart && /[\t ]/u.test(text[authorEnd - 1])) authorEnd--;
          const terminal = text[authorEnd - 1];
          if (word && !/[,!?….:]/u.test(terminal)) {
            if (word.raw[0] === word.raw[0].toLowerCase()) comma(authorEnd, 'dialogue-continuation-comma');
            else add(authorEnd, authorEnd, '.', 'dialogue-continuation-period');
          }
          if (!allCaps && word && word.start === nextStart && terminal === ',' && word.raw[0] !== word.raw[0].toLowerCase() && !data.properForms.has(word.word)) {
            const expandedAttribution = authorWords.some(t => t.analyses.some(a => a.pos === 'gerund'))
              || authorWords.filter(finite).length > 1;
            if (completeSentence || expandedAttribution && !clauseConjunctions.has(word.word) && word.word !== 'что') {
              const last = tokens[tokenIndexAt(authorEnd) - 1];
              const resumesSpeech = last?.analyses.some(a => a.lemma === 'добавить') && last !== author;
              add(authorEnd - 1, authorEnd, resumesSpeech ? ':' : '.', 'dialogue-continuation-period', 'punctuation',
                resumesSpeech ? 'Слова автора вводят следующую реплику.' : 'Если дальше начинается самостоятельное предложение, после слов автора ставится точка.');
            }
            else {
              const startsWithConjunction = clauseConjunctions.has(word.word);
              const dependentTail = startsWithConjunction && /^[^,;:.!?…]+\.(?=[\t ]|$)/u.exec(body.slice(nextStart - origin));
              const hasDependentPredicate = dependentTail
                && tokens.slice(tokenIndexAt(nextStart), tokenIndexAt(nextStart + dependentTail[0].length - 1)).some(predicate);
              if (hasDependentPredicate || !startsWithConjunction && !interrogativeAdverbs.has(word.word) && word.word !== 'как') {
                add(word.start, word.end, word.raw.toLowerCase(), 'dialogue-continuation-case', 'capitalization', 'Продолжение одного предложения после слов автора начинается со строчной буквы.');
              }
            }
          }
          if (continuation[1] === '-') {
            const offset = origin + continuation.index + continuation[0].indexOf('-');
            add(offset, offset + 1, '—', 'dialogue-dash', 'punctuation', 'После слов автора ставится тире.');
          }
        }
        break;
      }
    }
  }
  return { issues, commaPositions, phraseTokens, authorStarts };
}
