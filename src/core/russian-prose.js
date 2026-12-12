const prep = token => token?.analyses.some(item => item.tag === 'PREP');
const nounCase = (token, form) => token?.analyses.some(item => item.pos === 'noun' && item.case === form && !/:Fam:/u.test(item.tag));
const agreesWith = (attribute, head) => attribute.case === head.case && attribute.number === head.number
  && (head.number === 'p' || !head.gender || attribute.gender === head.gender);
const adjacent = (text, left, right) => left && right && /^[\t \u00a0]+$/u.test(text.slice(left.end, right.start));
const personal = /^(?:я|мы|ты|вы|он|она|оно|они)$/u;
const reciprocal = new Set(['соприкоснуться', 'соприкасаться', 'столкнуться', 'сталкиваться', 'встретиться', 'встречаться', 'познакомиться', 'знакомиться', 'общаться', 'связаться', 'связываться']);
const departure = new Set(['выход', 'выезд', 'отъезд', 'выйти', 'выходить', 'выезжать', 'выехать', 'приехать', 'уехать', 'прийти', 'вернуться', 'возвращаться', 'прилететь', 'улететь', 'прибыть', 'уезжать']);
const settlements = new Set(['город', 'столица', 'поселок', 'деревня', 'село', 'страна', 'государство', 'район', 'область', 'регион', 'республика', 'империя']);
const governedCases = { в: ['P', 'V'], на: ['P', 'V'], из: ['R'], до: ['R'], от: ['R'], у: ['R'], без: ['R'], для: ['R'], к: ['D'], по: ['D'], о: ['P'], об: ['P'] };
const clauseStart = (text, previous, token) => !previous || /[,;:.!?…—–\n]/u.test(text.slice(previous.end, token.start));

export function possibleRussianSubject(text, tokens, index) {
  const token = tokens[index], verb = tokens[index + 1], left = tokens[index - 1], right = tokens[index + 2];
  if (token.analyses.some(item => /^(?:ADV|PREP|CONJ|PARTICLE|PRDC|NumC)(?::|$)/u.test(item.tag))) return false;
  if (adjacent(text, left, token)) {
    if (left.analyses.some(item => item.tag.startsWith('NumC:')) || /^\d+$/u.test(left.word)) return false;
    if (nounCase(token, 'R') && /(?:ий|ьев|ов|ей)$/u.test(left.word) && prep(tokens[index - 2])
      && adjacent(text, tokens[index - 2], left)) return false;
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
  if (/^(?:при|под|за|вы|пере)\p{L}+ивая$/u.test(word)
    && analyses.get(word.replace(/ивая(?:сь)?$/u, 'ить'))?.some(a => a.tense === 'infinitive')) return true;
  if (/^не\p{L}+ено$/u.test(word) && analyses.get(word.slice(0, -1) + 'ый')?.some(a => a.pos === 'adjective')) return true;
  if (/(?:бл|пл|вл|мл|фл)ен(?:а|о|ы)?$/u.test(word)
    && analyses.get(word.replace(/лен(?:а|о|ы)?$/u, 'ить'))?.some(a => a.tag.includes(':TRANS:'))) return true;
  if (/(?:[бвгджзклмнпрстфхцчшщ])ен$/u.test(word) && token.raw.toLowerCase().endsWith('ён')
    && analyses.get(word.slice(0, -2) + 'ить')?.some(a => a.tag.includes(':TRANS:'))) return true;
  return false;
}

export function russianCandidateScore(text, tokens, index, candidate, readings) {
  const token = tokens[index], previous = tokens[index - 1], next = tokens[index + 1];
  const word = token.word;
  let score = 0;
  if (word.endsWith('ся') || word.endsWith('сь')) {
    if (word.startsWith('об') && candidate === 'о' + word.slice(2) && readings.some(a => a.pos === 'verb' || a.pos === 'gerund')) score += 3;
  }
  if (/^(?:бе|обе|ра|и|во|в|ни)с[бвгджзлмнр]/u.test(word) && candidate === word.replace(/с(?=[бвгджзлмнр])/u, 'з')) score += 4;
  if (adjacent(text, previous, token)) {
    if (/^(?:меж|между|среди|около|до|от|из|без|для|после)$/u.test(previous.word) && readings.some(a => a.case === 'R')) score += 2;
    if (/^(?:меж|среди|около|до|от|из|без|для|после)$/u.test(previous.word) && readings.some(a => a.case === 'R' && a.tag.startsWith('Num:'))) score += 1;
    if (/^(?:в|во|на|об|о)$/u.test(previous.word) && readings.some(a => a.case === 'P' && !/:Fam:/u.test(a.tag))) score += 1;
  }
  if (adjacent(text, token, next) && next.analyses.some(a => a.pos === 'gerund') && readings.some(a => a.tag === 'ADV')) score += 2;
  if (adjacent(text, token, next) && next.analyses.some(a => a.pos === 'noun' && a.case === 'Nom')
    && /(?:ан|ян|ен)ая$/u.test(word) && candidate === word.slice(0, -2) + 'ная') score += 3;
  if (word.includes('ь') && !word.endsWith('ь') && candidate.includes('ь') && candidate.endsWith(word.slice(-3))) score += 1;
  if (/чу$/u.test(word) && candidate === word.slice(0, -2) + 'ку'
    && readings.some(a => a.person === '1' && a.lemma.endsWith('чь'))) score += 3;
  if (word.length >= 7 && candidate.length === word.length - 1 && word.startsWith(candidate.slice(0, 3)) && /[бвгджзклмнпрстфхцчшщ]{4}/u.test(word)
    && word.endsWith(candidate.slice(-5))) score += 1;
  return score;
}

export function russianProseIssues(text, tokens, add, known, inflect, analyses) {
  const rule = (pattern, change, id, message, category = 'spelling') => {
    for (const match of text.matchAll(pattern)) {
      const replacement = change(match);
      if (replacement != null) add(match.index, match.index + match[0].length, [replacement], category, id, message);
    }
  };
  rule(/(?<![\p{L}-])(вс[её]|так|опять|прямо|довольно|действительно)[ \t]+таки(?![\p{L}-])/giu,
    match => match[1] + '-таки', 'particle-taki-hyphen', 'После наречия и в сочетании «всё-таки» частица «таки» пишется через дефис.');
  rule(/(?<![\p{L}-])(кто|что|кого|чего|кому|чему|кем|чем|где|когда|как|куда|откуда|почему|зачем|сколько|како(?:й|е|го|му|ю)|какую|какая|какие|каких|каким|какими)[ \t]+(нибудь|либо)(?![\p{L}-])/giu,
    match => {
      const tail = text.slice(match.index + match[0].length).split(/[.!?…;\n]/u)[0];
      if (match[2].toLowerCase() === 'либо' && (/(?:^|[\s,])либо(?!\p{L})/iu.test(tail)
        || /^\s+(?:я|мы|ты|вы|он|она|оно|они)(?!\p{L})/iu.test(tail))) return null;
      return match[1] + '-' + match[2];
    }, 'indefinite-particle-hyphen', 'В неопределённых местоимениях и наречиях частицы «либо» и «нибудь» отделяются дефисом.');
  rule(/(?<![\p{L}-])(из)[ \t]+(за|под)(?![\p{L}-])/giu,
    match => match[1] + '-' + match[2],
    'compound-preposition-hyphen', 'Составные предлоги «из-за» и «из-под» пишутся через дефис.');
  rule(/(?<![\p{L}-])также(?=[ \t]+как(?!\p{L}))/giu,
    match => /(?:точно|ровно|совершенно|почти|абсолютно)[ \t]+$/iu.test(text.slice(0, match.index)) ? match[0].slice(0, 3) + ' же,' : null,
    'comparative-tak-zhe', 'При сравнении с усилительным наречием «же» пишется отдельно, перед «как» ставится запятая.');
  rule(/(?<=\p{L}[ \t])-(?=[ \t]+[а-яё])/gu, () => '—', 'dash-between-words', 'Между частями фразы ставится тире.', 'punctuation');

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i], next = tokens[i + 1], previous = tokens[i - 1];
    const word = token.word;
    if (word === 'в' && next?.word === 'любом' && tokens[i + 2]?.word === 'случае'
      && adjacent(text, token, next) && adjacent(text, next, tokens[i + 2]) && (!previous || /[.!?…\n]/u.test(text.slice(previous.end, token.start)))) {
      const end = tokens[i + 2].end, head = tokens[i + 3];
      if (head && /^,[ \t]+$/u.test(text.slice(end, head.start))
        && !head.analyses.some(a => /^(?:PARENTHESIS|DPT|PT|CONJ)(?::|$)/u.test(a.tag))
        && !/^(?:котор|даже$|несмотря$|по-|думаю$|полагаю$|уверен|судя$)/u.test(head.word)
        && !/^\s*,/u.test(text.slice(head.end)) && !/^\p{Lu}/u.test(head.raw)) {
        add(end, end + 1, [''], 'punctuation', 'non-introductory-adverbial', 'Оборот «в любом случае» сам по себе не является вводным.');
      }
    }
    if (word === 'может' && clauseStart(text, previous, token) && adjacent(text, token, next)
      && next.analyses.some(a => a.pos === 'verb' && ['1', '2'].includes(a.person) && ['present', 'future'].includes(a.tense))) {
      add(token.end, token.end, [','], 'punctuation', 'introductory-modal', 'Перед личной формой глагола «может» выражает предположение.');
    }
    if (/^(?:к|ко)$/u.test(word) && adjacent(text, token, next) && nounCase(next, 'T') && !nounCase(next, 'D')) {
      const sharedAction = adjacent(text, previous, token) && previous.analyses.some(a => reciprocal.has(a.lemma));
      if (sharedAction) {
        const preposition = /^(?:[сзшжщ][бвгджзйклмнпрстфхцчшщ]|льв|льд|ртом|мной)/u.test(next.word) ? 'со' : 'с';
        add(token.start, next.end, [preposition + text.slice(token.end, next.end)], 'grammar', 'reciprocal-instrumental',
          'Для обозначения второго участника действия нужен предлог «с» или «со» и творительный падеж.');
      } else if (!next.analyses.some(a => a.pos !== 'noun' || a.case !== 'T' || /:Fam:/u.test(a.tag))) {
        const forms = [...new Set(next.analyses.flatMap(a => inflect(a, { case: 'D', number: a.number })))];
        if (forms.length === 1) add(next.start, next.end, forms, 'grammar', 'preposition-dative', 'Предлог «к» требует дательного падежа.');
      }
    }
    if ((word === 'с' || word === 'со') && adjacent(text, previous, token) && adjacent(text, token, next)
      && previous.analyses.some(a => departure.has(a.lemma))
      && next.analyses.some(a => a.pos === 'noun' && a.case === 'R' && settlements.has(a.lemma.replaceAll('ё', 'е')))) {
      add(token.start, token.end, ['из'], 'grammar', 'departure-preposition',
        'При обозначении движения из населённого пункта или региона обычно используется пара предлогов «в» и «из».');
    }
    if (previous && Object.hasOwn(governedCases, previous.word) && adjacent(text, previous, token) && !token.analyses.length && !known(word)) {
      const possessive = /^(его|ее|их)([а-я]{3,})$/u.exec(word);
      if (possessive && analyses.get(possessive[2])?.some(a => a.pos === 'noun' && !/:(?:Fam|Name|Patr):/u.test(a.tag)
        && governedCases[previous.word].includes(a.case))) {
        const position = possessive[1].length;
        add(token.start, token.end, [token.raw.slice(0, position) + ' ' + token.raw.slice(position)], 'spelling',
          'possessive-word-boundary', 'Возможно, между притяжательным местоимением и существительным пропущен пробел.', true);
      }
    }
    if (/^(?:за|над|под|перед|между|с|со)$/u.test(word) && next?.analyses.some(a => a.pos === 'adjective' && a.case === 'T' && a.gender === 'n')
      && !next.analyses.some(a => a.case === 'V' || a.case === 'Nom') && adjacent(text, token, next) && adjacent(text, next, tokens[i + 2])) {
      const head = tokens[i + 2];
      if (head.analyses.length && head.analyses.every(a => a.pos === 'noun' && a.number === 's' && a.gender === 'n' && ['Nom', 'V'].includes(a.case))) {
        const forms = inflect(head.analyses[0], { case: 'T', number: 's' });
        add(head.start, head.end, forms, 'grammar', 'prepositional-agreement', 'В этом сочетании определение и существительное должны стоять в творительном падеже.');
      }
    }
    if (previous && adjacent(text, previous, token) && adjacent(text, token, next)
      && previous.analyses.some(a => ['verb', 'gerund'].includes(a.pos) && a.tag.includes(':TRANS:'))
      && token.analyses.some(a => a.tag.startsWith('ADJ:MPR:') && a.gender === 'f' && a.case === 'V')
      && next.analyses.some(a => a.tag === 'ADV') && !nounCase(next, 'V')
      && (!adjacent(text, next, tokens[i + 2]) || prep(tokens[i + 2]))) {
      const reading = next.analyses.find(a => a.pos === 'noun' && a.case === 'T' && a.gender === 'f');
      if (reading) add(next.start, next.end, inflect(reading, { case: 'V', number: 's' }), 'grammar', 'accusative-object',
        'Проверьте падеж прямого дополнения. После переходного глагола определение уже стоит в винительном падеже.', true);
    }
    if (next?.word === 'у' && /^(?:меня|тебя|него|нее|нас|вас|них)$/u.test(tokens[i + 2]?.word)
      && adjacent(text, token, next) && adjacent(text, next, tokens[i + 2]) && adjacent(text, tokens[i + 2], tokens[i + 3])
      && (!previous || clauseStart(text, previous, token) || ['а', 'но', 'и'].includes(previous.word))) {
      const subject = token.analyses.find(a => a.pos === 'noun' && a.case === 'Nom' && a.number === 's');
      const predicate = tokens[i + 3], plural = predicate.analyses.find(a => a.pos === 'adjective' && a.case === 'Nom' && a.number === 'p');
      if (plural && subject && !token.analyses.some(a => a.case === 'Nom' && a.number === 'p')
        && /^(?:\s*[,!.?…]|\s*$)/u.test(text.slice(predicate.end))) {
        const middle = text.slice(token.end, predicate.start);
        const nounForms = inflect(subject, { case: 'Nom', number: 'p' });
        const singular = new Set(predicate.analyses.filter(a => a.pos === 'adjective' && a.case === 'Nom'
          && a.number === 'p' && a.tag.startsWith('ADJ:Posit:'))
          .flatMap(a => inflect(a, { case: 'Nom', number: 's', gender: subject.gender })));
        const variants = [...nounForms.slice(0, 1).map(value => (/^\p{Lu}/u.test(token.raw) ? value[0].toUpperCase() + value.slice(1) : value) + middle + predicate.raw),
          ...[...singular].map(value => token.raw + middle + value)];
        add(token.start, predicate.end, variants, 'grammar', 'discontinuous-predicate-agreement',
          'Подлежащее и именная часть сказуемого различаются по числу. Выберите единственное или множественное число по смыслу.', true);
      }
    }
    if (word === 'не' && next?.word === 'смотря' && tokens[i + 2]?.word === 'на'
      && adjacent(text, token, next) && adjacent(text, next, tokens[i + 2])) {
      // Literal looking takes a separate negative. Only flag abstract concessions.
      const head = tokens.slice(i + 3, i + 7).find(item => item.analyses.some(a => a.pos === 'noun'));
      if (head && !/[,.;!?…]/u.test(text.slice(next.end, head.start))
        && head.analyses.some(a => a.pos === 'noun' && /(?:ость|ьба|ательство|условие|запрет|угроза|риск|возражение|требование|предупреждение|препятствие)$/u.test(a.lemma))) {
        add(token.start, next.end, [token.raw + next.raw], 'spelling', 'concessive-preposition', 'При значении «вопреки» предлог «несмотря на» пишется слитно.');
      }
    }
    if (word === 'не' && previous?.word !== 'ли' && adjacent(text, token, next) && next.analyses.some(a => a.pos === 'verb' && a.tense !== 'infinitive')) {
      const clause = text.slice(Math.max(0, token.start - 120), token.start).split(/[.!?;:…—]/u).at(-1);
      const concession = /(?:^|[,\s])(?:как(?:ой|ая|ие|ое|им|их|ую|ого)?|кто|что|куда|откуда|где|сколько|чем|кем)\s+(?:бы|б)\s+((?:\p{L}+\s+){0,6})$/iu.exec(clause);
      const tail = text.slice(next.end).match(/^[^.!?…\n]{0,100}([.!?…]|$)/u);
      if (concession && tail && !/[?!]/u.test(tail[1]) && !/^(?:мог|хотел|следовало|нужно|надо|пришл|оказал)/u.test(next.word)
        && !/(?:боюсь|боял\p{L}*|опаса\p{L}*|страшно|беспокоюсь|смотри)\s*,?\s*как бы/iu.test(clause)
        && (/,/u.test(tail[0]) || concession[1].trim().split(/\s+/u).some(w => personal.test(w.toLowerCase()))
          || /(?:^|[,\s])как бы \p{L}+о\s+$/iu.test(clause) && /^был/u.test(next.word))) {
        add(token.start, token.end, ['ни'], 'grammar', 'concessive-ni', 'В уступительном обороте со значением «при любых условиях» используется «ни». Проверьте смысл отрицания.', true);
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
