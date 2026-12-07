import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Editor, Extension, StarterKit, Step, Transform } from '../src/vendor/tiptap/nocturne-tiptap.bundle.js';
import { configureWritingEngine, createWritingEngine, writingEngineStatus } from '../src/editor/rust-writing-engine.js';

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
