import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Editor, Extension, Mapping, StarterKit, Step, StepMap, Transform } from '../src/vendor/tiptap/nocturne-tiptap.bundle.js';
import { configureWritingEngine, createWritingEngine, writingCommandStatus, writingEngineStatus, writingHistoryStatus, writingLayout } from '../src/editor/rust-writing-engine.js';
import { planPageBreaks } from '../src/editor/page-break-compute.js';

const attributes = Extension.create({
  name: 'testWritingAttributes',
  addGlobalAttributes() {
    return [
      { types: ['doc'], attributes: { label: { default: null } } },
      { types: ['paragraph'], attributes: { blockId: { default: null }, textAlign: { default: null } } },
    ];
  },
});
const paragraph = (text, blockId) => ({ type: 'paragraph', attrs: { blockId }, content: [{ type: 'text', text }] });
const editor = new Editor({
  element: null,
  extensions: [StarterKit, attributes],
  content: { type: 'doc', content: [paragraph('A🌙Б', 'first'), paragraph('Second', 'second')] },
});
const { schema } = editor;
const initial = editor.state.doc;

test('matches all standard document step types using the original ProseMirror model as the reference', async () => {
  const rust = await createWritingEngine();
  const cases = [
    { stepType: 'replace', from: 3, to: 3, slice: { content: [{ type: 'text', text: 'X' }] } },
    { stepType: 'replace', from: 1, to: 2, slice: { content: [{ type: 'text', text: '\uD800' }] } },
    { stepType: 'addMark', from: 1, to: 5, mark: { type: 'bold' } },
    { stepType: 'removeMark', from: 2, to: 4, mark: { type: 'bold' } },
    { stepType: 'replace', from: 1, to: 1, slice: { content: [{ type: 'hardBreak' }] } },
    { stepType: 'addNodeMark', pos: 1, mark: { type: 'italic' } },
    { stepType: 'removeNodeMark', pos: 1, mark: { type: 'italic' } },
    { stepType: 'attr', pos: 0, attr: 'textAlign', value: 'center' },
    { stepType: 'docAttr', attr: 'label', value: 'Draft' },
  ];
  let document = initial;
  const compare = step => {
    const expected = step.apply(document);
    assert.equal(expected.failed, null, step.jsonID);
    const actual = rust.apply(document, step);
    assert.deepEqual(actual?.toJSON(), expected.doc.toJSON(), step.jsonID);
    document = actual;
  };
  for (const json of cases) compare(Step.fromJSON(schema, json));
  const split = new Transform(document).split(5);
  for (const step of split.steps) compare(step);
  const range = document.resolve(1).blockRange();
  const wrap = new Transform(document).wrap(range, [{ type: schema.nodes.blockquote }]);
  assert.ok(wrap.steps.some(step => step.jsonID === 'replaceAround'));
  for (const step of wrap.steps) compare(step);
  assert.equal(rust.fallbacks, 0);
});

test('handles private-use characters in Rust text edits and recovers from a structural fallback', async () => {
  assert.equal(await configureWritingEngine(true), true);
  try {
    const source = schema.node('doc', null, schema.node('paragraph', null, schema.text('A\uE000🌙')));
    const first = new Transform(source).insert(2, schema.text('B')).doc;
    assert.equal(first.textContent, 'AB\uE000🌙');
    assert.deepEqual(writingEngineStatus(), { enabled: true, applied: 1, fallbacks: 0 });
    const marked = new Transform(first).addMark(1, 2, schema.marks.bold.create()).doc;
    assert.equal(marked.firstChild.firstChild.marks[0].type.name, 'bold');
    assert.deepEqual(writingEngineStatus(), { enabled: true, applied: 1, fallbacks: 1 });
    const restored = new Transform(initial).insert(2, schema.text('B')).doc;
    assert.equal(restored.firstChild.textContent, 'AB🌙Б');
    assert.deepEqual(writingEngineStatus(), { enabled: true, applied: 2, fallbacks: 1 });
  } finally {
    await configureWritingEngine(false);
  }
});

test('matches a seeded sequence of edits at UTF-16 positions across multiple paragraphs', async () => {
  const rust = await createWritingEngine();
  let native = initial;
  let candidate = initial;
  let state = 20261207;
  const index = limit => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state % limit;
  };
  const samples = ['É', 'Україна', '🧩', ' ', '漢', '\u0301', '📚', '—'];

  for (let turn = 0; turn < 1200; turn++) {
    const second = index(2) === 0;
    const offset = second ? native.firstChild.nodeSize : 0;
    const block = second ? native.lastChild : native.firstChild;
    const from = offset + 1 + index(block.content.size + 1);
    const to = Math.min(from + index(5), offset + 1 + block.content.size);
    const transform = new Transform(native);
    switch (index(5)) {
      case 0: transform.delete(from, to); break;
      case 1: transform.addMark(from, to, schema.marks.bold.create()); break;
      case 2: transform.removeMark(from, to, schema.marks.bold); break;
      default: transform.replaceWith(from, to, schema.text(samples[index(samples.length)])); break;
    }
    for (const step of transform.steps) {
      candidate = rust.apply(candidate, step);
      assert.ok(candidate, `Rust did not apply ${step.jsonID} on edit ${turn}`);
    }
    assert.deepEqual(candidate.toJSON(), transform.doc.toJSON(), `edit ${turn}`);
    native = transform.doc;
  }
  assert.ok(rust.applied > 500);
  assert.equal(rust.fallbacks, 0);
});

test('plans paragraph split, join, style changes and a rich-text wrap in Rust', async () => {
  const operations = [
    tr => tr.split(3, 1, [{ type: schema.nodes.paragraph, attrs: { blockId: 'new-block', textAlign: 'right' } }]),
    tr => tr.join(tr.doc.firstChild.nodeSize),
    tr => tr.setBlockType(1, 2, schema.nodes.heading, { level: 2 }),
    tr => tr.wrap(tr.doc.resolve(1).blockRange(), [{ type: schema.nodes.blockquote }]),
    tr => tr.addMark(2, 4, schema.marks.italic.create()),
    tr => tr.removeMark(2, 4, schema.marks.italic),
    tr => tr.setNodeMarkup(tr.doc.firstChild.nodeSize, undefined, { blockId: 'second-renamed' }),
  ];
  function record() {
    let doc = initial;
    return operations.map(operation => {
      const tr = operation(new Transform(doc));
      doc = tr.doc;
      return {
        doc: doc.toJSON(), steps: tr.steps.map(step => step.toJSON()),
        maps: tr.mapping.maps.map(map => map.toString()),
      };
    });
  }

  const baseline = record();
  assert.equal(await configureWritingEngine(true), true);
  try {
    assert.deepEqual(record(), baseline);
    const commands = writingCommandStatus();
    for (const name of ['split', 'join', 'setBlockType', 'wrap', 'addMark', 'removeMark', 'setNodeMarkup']) {
      assert.equal(commands[name], 1, name);
    }
  } finally {
    await configureWritingEngine(false);
  }
});

test('uses native layout for short and long manuscripts, visual line positions and resize windows', async () => {
  const dimensions = { stride: 350, pageHeight: 290, paddingTop: 20, paddingBottom: 30 };
  const lines = Array.from({ length: 90 }, (_, pos) => ({
    top: pos * 19.75, bottom: pos * 19.75 + 16, pos: () => pos + 1,
    type: pos % 10 === 0 ? 'block' : 'inline', marginTop: 6,
  }));
  const options = { includeMargin: true, checkTop: true };
  const cases = [lines.slice(0, 12), lines, lines.slice(0, 0)];
  const baseline = cases.map(items => planPageBreaks(items, 19.5, 0, dimensions, options));
  assert.equal(await configureWritingEngine(true), true);
  try {
    const layout = writingLayout();
    assert.deepEqual(cases.map(items => planPageBreaks(items, 19.5, 0, dimensions, options)), baseline);
    const runs = [
      { pos: 1, type: 'inline', top: 3, bottom: 15 },
      { pos: 2, type: 'inline', top: 2, bottom: 16 },
      { pos: 3, type: 'inline', top: 20, bottom: 36 },
    ];
    assert.deepEqual(layout.merge(runs), [{ ...runs[0], top: 2, bottom: 16 }, runs[2]]);
    assert.equal(layout.lineStart(8, 15, index => index < 5 ? 12 : 29), 5);
    assert.deepEqual(layout.viewport({ mode: 'paragraph', chunks: Array(14).fill(1), stride: 300 }, 1200, 700, 0, 350),
      { first: 1, last: 8, prefix: 350 });
    const blocks = Array.from({ length: 65 }, (_, index) => ({ top: index * 25, height: 19 }));
    assert.deepEqual(layout.viewport({ mode: 'blocks', blocks, stride: 300 }, 800, 500, 20, 350),
      { first: 2, last: 65, prefix: 50 * (350 / 300) });
    assert.deepEqual(layout.wrap('abc def ghij', 6, 2, false, (from, to) => to - from), [4, 8]);
    assert.deepEqual(layout.visibleWraps([
      { pos: 0, end: 30, top: 10, bottom: 45 },
      { pos: 30, end: 60, top: 47, bottom: 73 },
      { pos: 60, end: 90, top: 80, bottom: 110 },
    ], [{ pos: 40, height: 100 }], 121, 177), { first: 1, last: 2 });
    assert.deepEqual(layout.status(), { pagePlans: 3, lineGroups: 1, lineStarts: 1, viewportPlans: 2, wraps: 1 });
  } finally {
    await configureWritingEngine(false);
  }
});

test('maps forward, inverted and mirrored selections with the same deletion flags and recovery as the baseline', async () => {
  const deletion = new StepMap([2, 400000, 0]);
  const mapping = new Mapping();
  mapping.appendMap(deletion);
  mapping.appendMap(deletion.invert(), 0);
  mapping.appendMap(new StepMap([10, 0, 2, 50, 8, 3]));
  const targets = [mapping, mapping.slice(1), deletion, deletion.invert()];
  const cases = [0, 1, 2, 4, 17, 50, 58, 600, 300001, 400002, 400006];

  const record = () => targets.map(target => cases.map(pos => [-1, 1].map(assoc => {
    const result = target.mapResult(pos, assoc);
    return [target.map(pos, assoc), result.pos, result.deletedBefore, result.deletedAfter, result.deletedAcross,
      result.deleted, result.recover];
  })));
  const baseline = record();
  assert.equal(await configureWritingEngine(true), true);
  try {
    assert.deepEqual(record(), baseline);
    assert.ok(writingHistoryStatus().mapped >= cases.length * targets.length);
  } finally {
    await configureWritingEngine(false);
  }
});
