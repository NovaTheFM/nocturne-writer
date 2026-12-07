import { Fragment, StepResult, Transform } from '../vendor/tiptap/nocturne-tiptap.bundle.js';

const stepTypes = new Set([
  'replace', 'replaceAround', 'addMark', 'removeMark', 'addNodeMark', 'removeNodeMark', 'attr', 'docAttr',
]);
const encoder = new TextEncoder();
const decoder = new TextDecoder();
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
  let applied = 0;
  let fallbacks = 0;

  function reset() {
    cachedDoc = null;
    cachedBlock = null;
    wasm.reset();
  }

  return {
    get applied() { return applied; },
    get fallbacks() { return fallbacks; },
    reset,
    apply(doc, step) {
      if (!stepTypes.has(step.jsonID)) return null;

      try {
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
