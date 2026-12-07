import { Fragment, StepResult, Transform } from '../vendor/tiptap/nocturne-tiptap.bundle.js';

const stepTypes = new Set([
  'replace', 'replaceAround', 'addMark', 'removeMark', 'addNodeMark', 'removeNodeMark', 'attr', 'docAttr',
]);
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const utf16Decoder = new TextDecoder('utf-16le', { fatal: true, ignoreBOM: true });
const standardMaybeStep = Transform.prototype.maybeStep;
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

export async function createWritingEngine() {
  const { default: encoded } = await import('./writing-engine.wasm.mjs');
  const binary = Uint8Array.from(atob(encoded), char => char.charCodeAt(0));
  const { instance, module } = await WebAssembly.instantiate(binary);
  let wasm = instance.exports;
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

  function reset() {
    cachedDoc = null;
    cachedBlock = null;
    inlineDoc = null;
    inlineNode = undefined;
    inlinePrefix = '';
    inlineSuffix = '';
    wasm.reset();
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
          if (!schemas.has(schema)) {
            const nodes = Object.entries(schema.nodes).map(([name, type]) => [name, type.spec]);
            const marks = Object.entries(schema.marks).map(([name, type]) => [name, type.spec]);
            schemas.set(schema, JSON.stringify({
              nodes: Object.fromEntries(nodes), marks: Object.fromEntries(marks), topNode: schema.topNodeType.name,
            }));
          }
          const source = scope ? doc.copy(Fragment.from(scope.block)) : doc;
          request = { schema: schemas.get(schema), doc: source.toJSON(), step: change };
        }
        const input = encoder.encode(JSON.stringify(request, projection));
        const address = wasm.prepare(input.length);
        new Uint8Array(wasm.memory.buffer, address, input.length).set(input);
        const length = wasm.apply_step();
        if (length < 0) {
          fallbacks++;
          return null;
        }
        const bytes = new Uint8Array(wasm.memory.buffer, wasm.result(), length);
        const [from, to, content, markup] = JSON.parse(decoder.decode(bytes), restoreText);
        if (scope) {
          if (from !== to && (from !== 0 || to !== 1 || content.length !== 1)) throw compatibilityError;
          cachedDoc = content.length ? doc.copy(doc.content.replaceChild(scope.index, schema.nodeFromJSON(content[0]))) : doc;
        } else {
          const children = doc.content.content;
          const fragment = Fragment.fromArray([
            ...children.slice(0, from), ...content.map(node => schema.nodeFromJSON(node)), ...children.slice(to),
          ]);
          cachedDoc = markup
            ? doc.type.create(markup[0], fragment, markup[1]?.map(mark => schema.markFromJSON(mark)))
            : doc.copy(fragment);
        }
        cachedBlock = blockIndex;
        applied++;
        return cachedDoc;
      } catch (error) {
        fallbacks++;
        if (error instanceof WebAssembly.RuntimeError) wasm = new WebAssembly.Instance(module).exports;
        reset();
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

export async function configureWritingEngine(enabled) {
  if (!enabled) {
    if (activeEngine) {
      Transform.prototype.maybeStep = standardMaybeStep;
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
