const prep = token => token?.analyses.some(item => item.tag === 'PREP');
const nounCase = (token, form) => token?.analyses.some(item => item.pos === 'noun' && item.case === form && !/:Fam:/u.test(item.tag));
const agreesWith = (attribute, head) => attribute.case === head.case && attribute.number === head.number
  && (head.number === 'p' || !head.gender || attribute.gender === head.gender);
const adjacent = (text, left, right) => left && right && /^[\t \u00a0]+$/u.test(text.slice(left.end, right.start));

export function possibleRussianSubject(text, tokens, index) {
  const token = tokens[index], verb = tokens[index + 1], left = tokens[index - 1], right = tokens[index + 2];
  if (token.analyses.some(item => /^(?:ADV|PREP|CONJ|PARTICLE|PRDC|NumC)(?::|$)/u.test(item.tag))) return false;
  if (adjacent(text, left, token)) {
    if (left.analyses.some(item => item.tag.startsWith('NumC:')) || /^\d+$/u.test(left.word)) return false;
    if (nounCase(token, 'R') && (nounCase(left, 'T') || nounCase(left, 'R') || /(?:ией|ьем|ием)$/u.test(left.word)
      || left.analyses.some(item => item.tag.startsWith('PNN'))
      || ['и', 'или', 'либо'].includes(left.word) && nounCase(tokens[index - 2], 'R'))) return false;
    if (nounCase(token, 'V') && left.analyses.some(item => item.pos === 'adjective' && item.case === 'V')
      && !left.analyses.some(item => item.case === 'Nom')) return false;
    if (nounCase(token, 'V') && ['это', 'все'].includes(left.word) && nounCase(token, 'Nom')
      && token.analyses.some(item => item.lemma === 'время')) return false;
  }
  if (adjacent(text, verb, right) && (right.analyses.some(item => item.tag.startsWith('NumC:'))
    || nounCase(token, 'V') && ['его', 'ее', 'их'].includes(right.word) && nounCase(tokens[index + 3], 'Nom')
    || nounCase(token, 'V') && nounCase(right, 'Nom') && tokens[index + 3]?.word === 'и')) return false;
  // Neuter impersonal predicates also govern an accusative object («волной смыло мосты»).
  if (nounCase(token, 'V') && verb.analyses.some(item => item.gender === 'n' && item.tense === 'past' && item.tag.includes(':TRANS:'))) return false;
  return true;
}

export function possibleRussianModifier(text, tokens, index, adjective, noun) {
  const token = tokens[index], next = tokens[index + 1], following = tokens[index + 2];
  if (/^ADJ:MPR:/u.test(adjective.tag) && !/^(?:мой|твой|наш|ваш|свой|этот|тот)$/u.test(adjective.lemma)) return false;
  if (next.analyses.some(item => item.tag === 'ADV' || item.tense === 'infinitive' || item.tag === 'PREP')) return false;
  if (adjective.lemma === 'полный' && nounCase(next, 'R')) return false;
  if (noun.case === 'T' && /(?:вш|ш|т|нн|енн|анн|ят|им|ем)(?:ого|ый|ая|ое|ые|ым|ую|ой)$/u.test(token.word)) return false;
  if (adjacent(text, next, following) && following.analyses.some(item => item.pos === 'noun' && agreesWith(adjective, item))) return false;
  if (adjective.tag.startsWith('ADJ:MPR:') && (prep(tokens[index - 1]) || tokens[index - 1]?.word === 'будь'
    || token.word === 'своем' && /^\p{Lu}/u.test(next.raw))) return false;
  return true;
}

export function russianWordForm(token, text, known, analyses) {
  const word = token.word;
  const split = word.split('-');
  if (split.length > 1) {
    const last = split.at(-1);
    const stammer = split.slice(0, -1).every(part => part.length <= 3 && last.startsWith(part));
    if (stammer && (known(last) || /^\p{Lu}/u.test(token.raw.slice(-last.length)))) return true;
    if (known(split.join('')) && /[.…!?]/u.test(text[token.end] || '')) return true;
  }
  if (/^(?:…|\.{3})/u.test(text.slice(token.end)) && word.length >= 2) {
    const continuation = text.slice(token.end).match(/^(?:…|\.{3})\s*(\p{L}[\p{L}-]*)/u);
    if (continuation?.[1].toLowerCase().replaceAll('-', '').startsWith(word)) return true;
  }
  if (/^пол[бвгджзйкмнпрстфхцчшщ]/u.test(word) && nounCase({ analyses: analyses.get(word.slice(3)) || [] }, 'R')) return true;
  if (/^с[а-я]+ирова(?:ть|л[аои]?)(?:ся|сь)?$/u.test(word) && known(word.slice(1))) return true;
  return false;
}

export function russianProseIssues(text, tokens, add, known) {
  const rule = (pattern, change, id, message, category = 'spelling') => {
    for (const match of text.matchAll(pattern)) {
      const replacement = change(match);
      if (replacement != null) add(match.index, match.index + match[0].length, [replacement], category, id, message);
    }
  };
  rule(/(?<![\p{L}-])(вс[её]|так|опять|прямо|довольно|действительно)[ \t]+таки(?![\p{L}-])/giu,
    match => match[1] + '-таки', 'particle-taki-hyphen', 'После наречия и в сочетании «всё-таки» частица «таки» пишется через дефис.');
  rule(/(?<![\p{L}-])(кто|что|кого|чего|кому|чему|кем|чем|где|когда|как|куда|откуда|почему|зачем|сколько|како(?:й|е|го|му|ю)|какую|какая|какие|каких|каким|какими)[ \t]+(нибудь|либо)(?![\p{L}-])/giu,
    match => match[1] + '-' + match[2], 'indefinite-particle-hyphen', 'В неопределённых местоимениях и наречиях частицы «либо» и «нибудь» отделяются дефисом.');
  rule(/(?<![\p{L}-])(из)[ \t]+(за|под)(?![\p{L}-])/giu,
    match => match[1] + '-' + match[2],
    'compound-preposition-hyphen', 'Составные предлоги «из-за» и «из-под» пишутся через дефис.');
  rule(/(?<![\p{L}-])также(?=[ \t]+как(?!\p{L}))/giu,
    match => /(?:точно|ровно|совершенно|почти|абсолютно)[ \t]+$/iu.test(text.slice(0, match.index)) ? match[0].slice(0, 3) + ' же,' : null,
    'comparative-tak-zhe', 'При сравнении с усилительным наречием «же» пишется отдельно, перед «как» ставится запятая.');
  rule(/(?<![\p{L}-])в любом случае,(?=[ \t]+(?!когда(?!\p{L})|если(?!\p{L})|котор|что(?!\p{L})|даже|несмотря|по-|\p{L}+(?:вшись|вши|ясь|ая|ив|ав)(?!\p{L}))\p{L})/giu,
    match => /^\s*(?:[—–«“]\s*)?$/u.test(text.slice(text.lastIndexOf('\n', match.index) + 1, match.index)) || /[.!?…]\s+$/u.test(text.slice(0, match.index)) ? match[0].slice(0, -1) : null,
    'non-introductory-adverbial', 'Оборот «в любом случае» сам по себе не является вводным.', 'punctuation');
  rule(/(?<=\p{L}[ \t])-(?=[ \t]+[а-яё])/gu, () => '—', 'dash-between-words', 'Между частями фразы ставится тире.', 'punctuation');

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i], next = tokens[i + 1], previous = tokens[i - 1];
    const word = token.word;
    if (word === 'не' && next?.word === 'смотря' && tokens[i + 2]?.word === 'на'
      && adjacent(text, token, next) && adjacent(text, next, tokens[i + 2])) {
      // Literal looking takes a separate negative. Only flag abstract concessions.
      const head = tokens.slice(i + 3, i + 7).find(item => item.analyses.some(a => a.pos === 'noun'));
      if (head && !/[,.;!?…]/u.test(text.slice(next.end, head.start))
        && head.analyses.some(a => a.pos === 'noun' && /(?:ость|ение|ание|ба|бка|ота|тия|ствие|ательство|ение|ство|ие)$/u.test(a.lemma))) {
        add(token.start, next.end, [token.raw + next.raw], 'spelling', 'concessive-preposition', 'При значении «вопреки» предлог «несмотря на» пишется слитно.');
      }
    }
    if (word === 'не' && previous?.word !== 'ли' && adjacent(text, token, next) && next.analyses.some(a => a.pos === 'verb' && a.tense !== 'infinitive')) {
      const clause = text.slice(Math.max(0, token.start - 120), token.start).split(/[.!?;:…—]/u).at(-1);
      if (/(?:^|[,\s])(?:как(?:ой|ая|ие|ое|им|их|ую|ого)?|кто|что|куда|откуда|где|сколько|чем|кем)\s+(?:бы|б)\s+(?:\p{L}+\s+){0,6}$/iu.test(clause)
        && /^[^.!?…]{0,90},\s*[^.!?…]*\p{L}/u.test(text.slice(next.end)) && !/^(?:мог|хотел|следовало|нужно|надо)/u.test(next.word)) {
        add(token.start, token.end, ['ни'], 'grammar', 'concessive-ni', 'В уступительном обороте со значением «при любых условиях» используется «ни». Проверьте смысл отрицания.');
      }
    }
    if (word.length > 5 && !token.analyses.length && !known(word)) {
      const doubled = word.replace(/(вш(?:ая|ее|ие|ую|ий|его|ему|ими|ей|их|им))сь$/u, '$1ся');
      if (doubled !== word && known(doubled)) {
        add(token.start, token.end, [token.raw.slice(0, -1) + 'я'], 'spelling', 'participle-reflexive', 'У возвратного причастия после окончания сохраняется «ся».');
      }
    }
  }
}
