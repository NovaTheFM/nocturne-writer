import { configureHistoryKernel, Fragment, ReplaceStep, Slice, Step, StepResult, Transform } from '../vendor/tiptap/nocturne-tiptap.bundle.js';
import { createWritingHistory } from './rust-writing-history.js';
import { createWritingLayout } from './rust-writing-layout.js';
import { configureWritingMapping, createWritingMapping } from './rust-writing-mapping.js';
import { configureWritingState, createWritingState } from './rust-writing-state.js';

const stepTypes = new Set([
  'replace', 'replaceAround', 'addMark', 'removeMark', 'addNodeMark', 'removeNodeMark', 'attr', 'docAttr',
]);
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const utf16Decoder = new TextDecoder('utf-16le', { fatal: true, ignoreBOM: true });
const standardMaybeStep = Transform.prototype.maybeStep;
const inputs = {
  split: (from, depth = 1, types) => ({ from, args: { depth, types: types?.map(item => item && { type: item.type.name, attrs: item.attrs }) } }),
  join: (from, depth = 1) => ({ from, args: { depth } }),
  replace: (from, to = from, slice = Slice.empty) => ({ from, to, slice }),
  replaceRange: (from, to, slice) => ({ from, to, slice }),
  replaceRangeWith: (from, to, node) => ({ from, to, slice: new Slice(Fragment.from(node), 0, 0), node }),
  deleteRange: (from, to) => ({ from, to }),
  addMark: (from, to, mark) => ({ from, to, args: mark.toJSON() }),
  removeMark: (from, to, mark) => ({ from, to, args: mark?.toJSON?.() ?? mark?.name ?? null }),
  setBlockType: (from, to = from, type, attrs) => typeof attrs !== 'function' && ({ from, to, args: { type: type.name, attrs } }),
  setNodeMarkup: (from, type, attrs, marks) => ({ from, args: { type: type?.name, attrs, marks: marks?.map(mark => mark.toJSON()) } }),
  lift: (range, target) => ({ from: range.$from.pos, to: range.$to.pos, args: { depth: range.depth, target } }),
  wrap: (range, wrappers) => ({ from: range.$from.pos, to: range.$to.pos, args: { depth: range.depth, wrappers: wrappers.map(({ type, attrs }) => ({ type: type.name, attrs })) } }),
};
const defaults = Object.fromEntries(Object.keys(inputs).map(name => [name, Transform.prototype[name]]));
const compatibilityError = new Error('Rust text projection conflicts with a private-use character');
let enginePromise, activeEngine = null;

function projection(key, value) {
  if (key !== 'text' || typeof value !== 'string') return value;
  if (/[\ue000-\ue7ff]/.test(value)) throw compatibilityError;
  // Rust strings require Unicode scalars. Preserve every JS UTF-16 position, including split pairs.
  return value.replace(/[\ud800-\udfff]/g, unit => String.fromCharCode(unit.charCodeAt(0) + 0x800));
}

function restoreText(key, value) {
  return key === 'text' && typeof value === 'string'
    ? value.replace(/[\ue000-\ue7ff]/g, unit => String.fromCharCode(unit.charCodeAt(0) - 0x800))
    : value;
}

function readInlineText(memory, address, length) {
  try {
    return utf16Decoder.decode(new Uint8Array(memory, address, length * 2));
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    // A manuscript can contain isolated UTF-16 surrogates that a Unicode decoder rejects.
    const units = new Uint16Array(memory, address, length);
    let text = '';
    for (let offset = 0; offset < length; offset += 8192) {
      text += String.fromCharCode(...units.subarray(offset, offset + 8192));
    }
    return text;
  }
}

function writeInlineText(memory, address, text) {
  const units = new Uint16Array(memory, address, text.length);
  for (let index = 0; index < text.length; index++) units[index] = text.charCodeAt(index);
}

function localTextBlock(doc, step, change) {
  if (doc.type.spec.content !== 'block+' || change.structure) return null;
  if (change.stepType === 'replace') {
    const { slice } = step;
    if (slice.openStart || slice.openEnd || slice.content.content.some(node => !node.isInline)) return null;
  } else if (change.stepType !== 'addMark' && change.stepType !== 'removeMark') {
    return null;
  }
  if (change.from < 0 || change.from > doc.content.size || change.to < change.from) return null;
  const from = doc.resolve(change.from);
  if (from.depth !== 1 || !from.parent.isTextblock) return null;
  const start = from.before();
  if (change.to >= start + from.parent.nodeSize) return null;
  return { index: from.index(0), start, block: from.parent };
}

function patchDocument(doc, [from, to, content, markup], offset = 0) {
  const schema = doc.type.schema, children = doc.content.content;
  const fragment = Fragment.fromArray([
    ...children.slice(0, offset + from), ...content.map(node => schema.nodeFromJSON(node)), ...children.slice(offset + to),
  ]);
  return markup ? doc.type.create(markup[0], fragment, markup[1]?.map(mark => schema.markFromJSON(mark))) : doc.copy(fragment);
}

function commandScope(doc, name, { from, to = from, args }) {
  const nodeCommands = ['split', 'setNodeMarkup', 'setBlockType', 'addMark', 'removeMark'];
  if (doc.type.spec.content !== 'block+' || from < 0 || to > doc.content.size
    || (name !== 'join' && !nodeCommands.includes(name))) return null;
  const pos = doc.resolve(from), index = pos.index(0);
  if (name === 'join') {
    if (args.depth !== 1 || pos.depth || !pos.nodeBefore || !pos.nodeAfter) return null;
    return { index: index - 1, start: from - pos.nodeBefore.nodeSize, nodes: [pos.nodeBefore, pos.nodeAfter] };
  }
  if (name === 'split' && !pos.depth) return null;
  const node = doc.maybeChild(index), start = pos.depth ? pos.before(1) : from;
  return node && to <= start + node.nodeSize ? { index, start, nodes: [node] } : null;
}

export async function createWritingEngine() {
  const { default: encoded } = await import('./writing-engine.wasm.mjs');
  const binary = Uint8Array.from(atob(encoded), char => char.charCodeAt(0));
  let wasm;
  const layout = createWritingLayout(() => wasm);
  const history = createWritingHistory(() => wasm);
  const mapping = createWritingMapping(() => wasm);
  const state = createWritingState(() => wasm);
  const imports = { ...layout.imports, ...history.imports, ...state.imports };
  const { instance, module } = await WebAssembly.instantiate(binary, imports);
  wasm = instance.exports;
  const schemas = new WeakMap();
  let cachedDoc = null;
  let cachedBlock = null;
  let inlineDoc = null;
  let inlineIndex = 0;
  let inlineStart = 1;
  let inlineNode;
  let inlinePrefix = '';
  let inlineSuffix = '';
  let applied = 0;
  let fallbacks = 0;
  const commands = new Map();

  function reset() {
    cachedDoc = null;
    cachedBlock = null;
    inlineDoc = null;
    inlineNode = undefined;
    inlinePrefix = '';
    inlineSuffix = '';
    wasm.reset();
  }

  function getSchema(schema) {
    if (!schemas.has(schema)) {
      const nodes = Object.entries(schema.nodes).map(([name, type]) => [name, type.spec]);
      const marks = Object.entries(schema.marks).map(([name, type]) => [name, type.spec]);
      schemas.set(schema, JSON.stringify({
        nodes: Object.fromEntries(nodes), marks: Object.fromEntries(marks), topNode: schema.topNodeType.name,
      }));
    }
    return schemas.get(schema);
  }

  function execute(request) {
    const input = encoder.encode(JSON.stringify(request, projection));
    const address = wasm.prepare(input.length);
    new Uint8Array(wasm.memory.buffer, address, input.length).set(input);
    const length = wasm.apply_step();
    if (length < 0) return null;
    const bytes = new Uint8Array(wasm.memory.buffer, wasm.result(), length);
    return JSON.parse(decoder.decode(bytes), restoreText);
  }

  function recover(error) {
    if (error instanceof WebAssembly.RuntimeError) wasm = new WebAssembly.Instance(module, imports).exports;
    reset();
  }

  function replaceInlineText(doc, step) {
    const { from, to, slice } = step;
    if (step.structure || slice.openStart || slice.openEnd || slice.content.childCount > 1
      || doc.type.spec.content !== 'block+' || !Number.isInteger(from) || !Number.isInteger(to)
      || from < 1 || to < from || to >= doc.content.size) return null;

    const inserted = slice.content.firstChild;
    if (inserted && !inserted.isText) return null;

    let index = 0;
    let start = 1;
    let block = doc.firstChild;
    if (inlineDoc === doc) {
      index = inlineIndex;
      start = inlineStart;
      block = doc.child(index);
    }
    if (!block || from < start || to > start + block.content.size) {
      const position = doc.resolve(from);
      if (position.depth !== 1) return null;
      index = position.index(0);
      start = position.start();
      block = position.parent;
      if (to > start + block.content.size) return null;
    }

    if (!block.isTextblock) return null;
    let childIndex = 0;
    let textStart = start;
    let current = block.firstChild;
    const multipleChildren = block.childCount > 1;
    if (multipleChildren) {
      const position = block.content.findIndex(from - start);
      childIndex = position.index;
      textStart += position.offset;
      current = block.maybeChild(childIndex);
      if (!current || to > textStart + current.nodeSize) return null;
    }
    if (current && !current.isText) return null;
    if (current?.marks.length && !block.type.allowsMarks(current.marks)) return null;
    if (multipleChildren && (block.maybeChild(childIndex - 1)?.sameMarkup(current)
      || block.maybeChild(childIndex + 1)?.sameMarkup(current))) return null;
    if (current && inserted && current.marks !== inserted.marks && !current.sameMarkup(inserted)) return null;
    if (!current && inserted && (!block.type.allowsMarks(inserted.marks) || !block.type.validContent(slice.content))) return null;

    const input = inserted?.text ?? '';
    const source = current?.text ?? '';
    const fromOffset = from - textStart;
    const toOffset = to - textStart;
    if (!input && toOffset - fromOffset === source.length && (multipleChildren || !block.type.contentMatch.validEnd)) return null;

    const reuseText = inlineNode === current;
    if (!reuseText) {
      const address = wasm.prepare_inline_text(source.length);
      writeInlineText(wasm.memory.buffer, address, source);
    }

    inlineDoc = null;
    inlineNode = undefined;
    let replacement = '';
    if (input.length <= 1) {
      const unit = wasm.replace_inline_unit(fromOffset, toOffset, input.length ? input.charCodeAt(0) : -1);
      if (unit < 0) return null;
      if (input.length) replacement = String.fromCharCode(unit);
    } else {
      const address = wasm.prepare_inline_insert(input.length);
      writeInlineText(wasm.memory.buffer, address, input);
      const patch = wasm.replace_inline(fromOffset, toOffset);
      if (!patch) return null;
      replacement = readInlineText(wasm.memory.buffer, patch, input.length);
    }
    // Reuse the two sides of the previous splice so consecutive edits avoid flattening the displayed string.
    if (reuseText) {
      const pivot = inlinePrefix.length;
      const prefix = fromOffset <= pivot
        ? inlinePrefix.slice(0, fromOffset)
        : inlinePrefix + inlineSuffix.slice(0, fromOffset - pivot);
      inlineSuffix = toOffset < pivot
        ? inlinePrefix.slice(toOffset) + inlineSuffix
        : inlineSuffix.slice(toOffset - pivot);
      inlinePrefix = prefix + replacement;
    } else {
      inlinePrefix = source.slice(0, fromOffset) + replacement;
      inlineSuffix = source.slice(toOffset);
    }
    const text = inlinePrefix + inlineSuffix;
    const updated = text ? (current || inserted).withText(text) : null;
    const content = multipleChildren ? block.content.replaceChild(childIndex, updated)
      : updated ? new Fragment([updated], text.length) : Fragment.empty;
    if (text || current) {
      inlineDoc = doc.copy(doc.content.replaceChild(index, block.copy(content)));
    } else {
      inlineDoc = doc;
    }
    inlineIndex = index;
    inlineStart = start;
    inlineNode = updated;
    return inlineDoc;
  }

  return {
    layout,
    history,
    mapping,
    state,
    smartInput(text, before, settings) {
      if (text.length !== 1) return 0;
      const flags = Number(!!settings.smartPunctuation)
        | Number(!!settings.autoReplaceDoubleDash) * 2
        | Number(!!settings.autoReplaceEnDash) * 4;
      return wasm.smart_input(text.charCodeAt(0), before.length ? before.charCodeAt(before.length - 1) : -1,
        before.length >= 2 ? before.charCodeAt(before.length - 2) : -1, flags);
    },
    commandStatus: () => Object.fromEntries(commands),
    plan(doc, name, input) {
      try {
        const schema = doc.type.schema;
        const request = { transform: { ...input, name } };
        const scope = commandScope(doc, name, input);
        if (scope) {
          request.schema = getSchema(schema);
          request.doc = doc.copy(Fragment.fromArray(scope.nodes)).toJSON();
          request.transform.from -= scope.start;
          if (input.to !== undefined) request.transform.to -= scope.start;
        } else if (cachedDoc !== doc || cachedBlock !== null) {
          request.schema = getSchema(schema);
          request.doc = doc.toJSON();
        }
        const result = execute(request);
        if (!result?.length) return null;
        let current = doc;
        const planned = [];
        for (const [json, patch] of result) {
          if (name === 'setBlockType' && patch[0] === patch[1] && !patch[2].length) continue;
          if (scope?.start) {
            for (const key of ['from', 'to', 'gapFrom', 'gapTo', 'pos']) {
              if (typeof json[key] === 'number') json[key] += scope.start;
            }
          }
          const step = Step.fromJSON(schema, json);
          current = patchDocument(current, patch, scope?.index);
          planned.push([step, current]);
        }
        applied += planned.length;
        commands.set(name, (commands.get(name) || 0) + 1);
        return planned;
      } catch (error) {
        recover(error);
        return null;
      }
    },
    get applied() { return applied; },
    get fallbacks() { return fallbacks; },
    reset,
    apply(doc, step) {
      const type = step.jsonID;
      if (type !== 'replace' && !stepTypes.has(type)) return null;

      try {
        if (type === 'replace') {
          const result = replaceInlineText(doc, step);
          if (result) {
            applied++;
            return result;
          }
        }
        const schema = doc.type.schema;
        const change = step.toJSON();
        const scope = localTextBlock(doc, step, change);
        const blockIndex = scope?.index ?? null;
        if (scope) {
          change.from -= scope.start;
          change.to -= scope.start;
        }
        let request = { step: change };
        if (cachedDoc !== doc || cachedBlock !== blockIndex) {
          const source = scope ? doc.copy(Fragment.from(scope.block)) : doc;
          request = { schema: getSchema(schema), doc: source.toJSON(), step: change };
        }
        const patch = execute(request);
        if (!patch) {
          fallbacks++;
          return null;
        }
        if (scope) {
          const [from, to, content] = patch;
          if (from !== to && (from !== 0 || to !== 1 || content.length !== 1)) throw compatibilityError;
          cachedDoc = content.length ? doc.copy(doc.content.replaceChild(scope.index, schema.nodeFromJSON(content[0]))) : doc;
        } else {
          cachedDoc = patchDocument(doc, patch);
        }
        cachedBlock = blockIndex;
        applied++;
        return cachedDoc;
      } catch (error) {
        fallbacks++;
        recover(error);
        return null;
      }
    },
  };
}

function rustMaybeStep(step) {
  const doc = activeEngine?.apply(this.doc, step);
  if (!doc) return standardMaybeStep.call(this, step);
  this.addStep(step, doc);
  return StepResult.ok(doc);
}

function inlineReplacement(doc, from, to, slice) {
  if (slice.openStart || slice.openEnd || (slice.content.firstChild && !slice.content.firstChild.isInline)) return false;
  const start = doc.resolve(from), end = doc.resolve(to);
  return start.parent.isTextblock && start.sameParent(end)
    && start.parent.canReplace(start.index(), end.index(), slice.content);
}

const rustTransforms = Object.fromEntries(Object.entries(inputs).map(([name, describe]) => [name, function (...args) {
  const input = describe(...args);
  if (!input) return defaults[name].apply(this, args);
  const { slice, from, to } = input;
  if (slice && inlineReplacement(this.doc, from, to, slice)) {
    return from === to && !slice.size ? this : this.step(new ReplaceStep(from, to, slice));
  }
  if (slice) input.args ??= input.node?.toJSON() ?? slice.toJSON();
  delete input.slice;
  delete input.node;
  const planned = activeEngine?.plan(this.doc, name, input);
  if (!planned) return defaults[name].apply(this, args);
  for (const [step, doc] of planned) this.addStep(step, doc);
  return this;
}]));

export async function configureWritingEngine(enabled) {
  if (!enabled) {
    if (activeEngine) {
      Transform.prototype.maybeStep = standardMaybeStep;
      Object.assign(Transform.prototype, defaults);
      configureHistoryKernel(null);
      configureWritingMapping(null);
      configureWritingState(null);
      activeEngine.reset();
    }
    activeEngine = null;
    enginePromise = null;
    return true;
  }

  const loading = enginePromise ??= createWritingEngine();
  try {
    const engine = await loading;
    if (enginePromise === loading) {
      activeEngine = engine;
      Transform.prototype.maybeStep = rustMaybeStep;
      Object.assign(Transform.prototype, rustTransforms);
      configureHistoryKernel(engine.history);
      configureWritingMapping(engine.mapping);
      configureWritingState(engine.state);
    }
    return true;
  } catch {
    if (enginePromise !== loading) return true;
    enginePromise = null;
    return false;
  }
}

export function writingEngineStatus() {
  return { enabled: !!activeEngine, applied: activeEngine?.applied ?? 0, fallbacks: activeEngine?.fallbacks ?? 0 };
}

export function writingLayout() {
  return activeEngine?.layout;
}

export function writingCommandStatus() {
  return activeEngine?.commandStatus() ?? {};
}

export function writingSmartInput(text, before, settings) {
  return activeEngine?.smartInput(text, before, settings);
}

export function writingHistoryStatus() {
  if (!activeEngine) return null;
  return { ...activeEngine.history.status(), mapped: activeEngine.mapping.status(), transactions: activeEngine.state.status() };
}
