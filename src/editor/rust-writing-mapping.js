import { Mapping, MapResult, StepMap } from '../vendor/tiptap/nocturne-tiptap.bundle.js';

const original = {
  map: Mapping.prototype.map,
  result: Mapping.prototype.mapResult,
  step: StepMap.prototype.map,
  stepResult: StepMap.prototype.mapResult,
};

export function configureWritingMapping(kernel) {
  Mapping.prototype.map = kernel?.map ?? original.map;
  Mapping.prototype.mapResult = kernel?.result ?? original.result;
  StepMap.prototype.map = kernel?.step ?? original.step;
  StepMap.prototype.mapResult = kernel?.stepResult ?? original.stepResult;
}

export function createWritingMapping(getWasm) {
  let previous, previousWasm, from, to, mirrorLength, data, offset, length;
  let nativeMaps = 0;

  function prepare(mapping, single) {
    const wasm = getWasm();
    const start = single ? 0 : mapping.from;
    const end = single ? 1 : mapping.to;
    const mirrors = mapping.mirror?.length ?? 0;
    if (previous === mapping && previousWasm === wasm && from === start && to === end && mirrorLength === mirrors) {
      if (data.buffer !== wasm.memory.buffer) data = new Float64Array(wasm.memory.buffer, offset, length);
      return wasm;
    }
    const count = end - start;
    const maps = single ? [mapping] : mapping.maps;
    length = 3 + count * 4;
    for (let index = start; index < end; index++) length += maps[index].ranges.length;
    offset = wasm.prepare_mapping(length);
    data = new Float64Array(wasm.memory.buffer, offset, length);
    let write = 3 + count;
    for (let index = start; index < end; index++) {
      const map = maps[index];
      data[3 + index - start] = write;
      data[write++] = map.ranges.length;
      data[write++] = Number(map.inverted);
      data[write++] = mirrors ? (mapping.getMirror(index) ?? -1) - start : -1;
      data.set(map.ranges, write);
      write += map.ranges.length;
    }
    previous = mapping;
    previousWasm = wasm;
    from = start;
    to = end;
    mirrorLength = mirrors;
    return wasm;
  }

  function run(mapping, pos, assoc, single, result) {
    const wasm = prepare(mapping, single);
    const position = wasm.map_editor_position(to - from, pos, assoc < 0 ? -1 : 1, single);
    nativeMaps++;
    return result ? new MapResult(position, data[1], Number.isNaN(data[2]) ? null : data[2]) : position;
  }

  function span(map, pos, assoc) {
    const ranges = map.ranges;
    if (!ranges.length) return pos;
    if (ranges.length !== 3) return run(map, pos, assoc, true, false);
    nativeMaps++;
    return getWasm().map_editor_span(ranges[0], ranges[1], ranges[2], map.inverted, pos, assoc < 0 ? -1 : 1);
  }

  return {
    status: () => nativeMaps,
    map(pos, assoc = 1) {
      if (this.from >= this.to) return pos;
      if (!Number.isSafeInteger(pos) || !Number.isInteger(assoc)) return original.map.call(this, pos, assoc);
      if (!this.mirror && this.to === this.from + 1) return span(this.maps[this.from], pos, assoc);
      return run(this, pos, assoc, false, false);
    },
    result(pos, assoc = 1) {
      if (this.from >= this.to) return new MapResult(pos, 0, null);
      if (!Number.isSafeInteger(pos) || !Number.isInteger(assoc)) return original.result.call(this, pos, assoc);
      return run(this, pos, assoc, false, true);
    },
    step(pos, assoc = 1) {
      if (!this.ranges.length) return pos;
      if (!Number.isSafeInteger(pos) || !Number.isInteger(assoc)) return original.step.call(this, pos, assoc);
      return span(this, pos, assoc);
    },
    stepResult(pos, assoc = 1) {
      if (!this.ranges.length) return new MapResult(pos, 0, null);
      if (!Number.isSafeInteger(pos) || !Number.isInteger(assoc)) return original.stepResult.call(this, pos, assoc);
      return run(this, pos, assoc, true, true);
    },
  };
}
