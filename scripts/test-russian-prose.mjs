import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { getSmartSpellerMatches } from '../src/core/smart-speller.js';
import { findCorrectionPlan } from './qa/language-quality-contract.mjs';

const pairs = [
  ['Всё таки день удался.', 'Всё-таки день удался.'],
  ['Он опять таки промолчал.', 'Он опять-таки промолчал.'],
  ['Кому нибудь это нужно?', 'Кому-нибудь это нужно?'],
  ['Мне нужно что либо выбрать.', 'Мне нужно что-либо выбрать.'],
  ['Из под кресла вышел кот.', 'Из-под кресла вышел кот.'],
  ['Мы опоздали из за снега.', 'Мы опоздали из-за снега.'],
  ['Он решил точно также как мы.', 'Он решил точно так же, как мы.'],
  ['В любом случае, я приду.', 'В любом случае я приду.'],
  ['Сегодня - выходной.', 'Сегодня — выходной.'],
  ['Не смотря на запрет, он вышел.', 'Несмотря на запрет, он вышел.'],
  ['Как бы он не спешил, поезд ушёл.', 'Как бы он ни спешил, поезд ушёл.'],
  ['Они пришли, как бы трудно не было.', 'Они пришли, как бы трудно ни было.'],
  ['Она была первой вернувшейсь домой.', 'Она была первой вернувшейся домой.'],
  ['Мы подошли к стеной.', 'Мы подошли к стене.'],
  ['За одним письмо пришло другое.', 'За одним письмом пришло другое.'],
  ['Перед новым здание рос клён.', 'Перед новым зданием рос клён.'],
  ['Окно у нас большие.', 'Окна у нас большие.'],
  ['Окно у вас большие.', 'Окно у вас большое.'],
  ['Поле у них белые.', 'Поле у них белое.'],
  ['Я помню эту ночью.', 'Я помню эту ночь.'],
  ['Он соприкоснулся к водой.', 'Он соприкоснулся с водой.'],
  ['Она столкнулась к стеной.', 'Она столкнулась со стеной.'],
  ['Он встретился к братом.', 'Он встретился с братом.'],
  ['Мы выехали с города.', 'Мы выехали из города.'],
  ['Я приехал с деревни.', 'Я приехал из деревни.'],
  ['Он смотрел на ихдом.', 'Он смотрел на их дом.'],
  ['Она вошла в егокабинет.', 'Она вошла в его кабинет.'],
  ['Может поедем завтра?', 'Может, поедем завтра?'],
  ['По видимому, он устал.', 'По-видимому, он устал.'],
  ['Я ушёл как только он приехал.', 'Я ушёл, как только он приехал.'],
  ['Он мечтал о том что будет весна.', 'Он мечтал о том, что будет весна.'],
  ['Чтобы решить задачу надо читать.', 'Чтобы решить задачу, надо читать.'],
  ['Она обпёрлась о стол.', 'Она опёрлась о стол.'],
  ['На тропу вышла взволнованая женщина.', 'На тропу вышла взволнованная женщина.'],
  ['Я увлечу его за собой.', 'Я увлеку его за собой.'],
  ['Я расбудил брата.', 'Я разбудил брата.'],
  ['Города сёла деревни.', 'Города, сёла, деревни.'],
  ['Белый машина.', 'Белая машина.'],
];
const controls = [
  'Я знаю, что либо я, либо он ошибся.', 'Он может прийти.', 'Я не знаю, что сказать.',
  'В любом случае, думаю, мы успеем.', 'В любом случае, если пойдёт дождь, я останусь дома.',
  'Он шёл, не смотря на море.', 'Он шёл, не смотря на здание.', 'Как бы не упасть!',
  'Кто бы не хотел туда попасть?', 'Я едва не упал.', 'Он шёл по видимому следу.',
  'Он читал по новому учебнику.', 'Дверь дома брата открылась.', 'К краю леса, где росла ель, подошёл мальчик.',
  'Выражение лица ребёнка изменилось.', 'Полгорода спало.', 'Я т-т-тебя ждал.', 'Книга лежала на столе.',
  'За одним из домов рос клён.', 'Девушка села на стул.', 'Ты слышишь?..', 'Да!..',
  'Окна у нас большие.', 'За новым зданием рос клён.', 'Боюсь, как бы он не заболел.',
  'Я спал ночью.', 'Мы провели эту ночь вместе.', 'Сад, в центре которого рос клён, опустел.',
  'Это парк, который я знаю и в центре которого росла ель.',
  'Он прикоснулся к стене.', 'Он соприкоснулся с водой.', 'Мы встретились к вечеру.',
  'Он вернулся с работы.', 'Мы приехали с острова.', 'Мы вышли со двора.',
  'Я увидел их дом.', 'Мы думали о них.', 'Мы вернулись из деревни.',
  '— Мы приедем, — сказал он, — когда стемнеет.', 'Он взял книгу и вышел.',
];
const results = [], original = globalThis.fetch;
const check = async (name, work) => {
  try { await work(); results.push({ name, passed: true }); }
  catch (error) { results.push({ name, passed: false, error: error.stack }); }
};
const run = async (text, mode, ignoredWords = []) => {
  const result = await getSmartSpellerMatches(text.match(/\p{L}+(?:-\p{L}+)*/gu) || [], { mode, lang: 'ru', contextText: text, ignoredWords, endpoint: 'http://fixture.invalid/prose' });
  assert.ok(!result.degraded, result.degraded);
  for (const issue of result.issues) assert.equal(issue.rawText, text.slice(issue.start, issue.end));
  return result.issues;
};
try {
  for (const mode of ['local', 'hybrid']) {
    globalThis.fetch = async () => {
      assert.equal(mode, 'hybrid');
      return { ok: true, json: async () => ({ matches: [] }) };
    };
    for (const [index, [text, gold]] of pairs.entries()) await check(mode + '/repair-' + index, async () => {
      const issues = await run(text, mode);
      assert.ok(findCorrectionPlan(issues, text, gold), JSON.stringify({ text, issues }));
      for (const issue of issues.filter(item => item.requiresChoice)) assert.equal(issue.correct, undefined);
      if (text === 'Поле у них белые.') assert.deepEqual(issues[0].suggestions, ['Поля у них белые', 'Поле у них белое']);
      assert.deepEqual(await run(gold, mode), [], gold);
    });
    for (const [index, text] of controls.entries()) await check(mode + '/clean-' + index, async () => assert.deepEqual(await run(text, mode), [], text));
    await check(mode + '/project-exclusion', async () => {
      assert.ok((await run('Он расбудил меня.', mode)).length);
      assert.deepEqual(await run('Он расбудил меня.', mode, ['расбудил']), []);
    });
  }
  for (const [id, text, raw, replacement, warn] of [
    ['Three_dot', 'Мы ждём...', '...', '…', false],
    ['Three_dot', 'Мы ждём....', '....', '…', true],
    ['NO_KAK_POPALO', 'Я собрал всё, что попало мне в руки.', ', что попало', ' что попало', false],
    ['NO_KAK_POPALO', 'Он писал, как попало.', ', как попало', ' как попало', true],
    ['Verb_and_Verb', 'Может поговорим?', 'Может поговорим', 'Может поговорить', false],
    ['Verb_and_Verb', 'Он будет учится.', 'будет учится', 'будет учиться', true],
    ['PUNCT_VB_INF_OBOROT', 'Я вышел, лишь чтобы подумать.', 'лишь чтобы подумать', 'лишь, чтобы подумать', false],
    ['PUNCT_VB_INF_OBOROT', 'Я вышел чтобы подумать.', 'вышел чтобы подумать', 'вышел, чтобы подумать', true],
  ]) for (const mode of ['api', 'hybrid']) await check(mode + '/' + id + '/' + warn, async () => {
    globalThis.fetch = async () => ({ ok: true, json: async () => ({ matches: [{ offset: text.indexOf(raw), length: raw.length,
      rule: { id, issueType: 'grammar' }, replacements: [{ value: replacement }] }] }) });
    assert.equal((await run(text, mode)).some(issue => issue.ruleId === id), warn);
  });
} finally { globalThis.fetch = original; }
await writeFile(join(process.env.NOCTURNE_QA_DIR, 'results.json'), JSON.stringify(results, null, 2));
const failed = results.filter(item => !item.passed);
console.log(JSON.stringify({ total: results.length, failed: failed.length }));
for (const item of failed) console.error(item.name, item.error);
if (failed.length) process.exitCode = 1;
