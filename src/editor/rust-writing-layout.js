const encoder = new TextEncoder();

export function createWritingLayout(getWasm) {
  let measureGlyph, measureText;
  let pagePlans = 0, lineGroups = 0, lineStarts = 0, viewportPlans = 0, wraps = 0;

  function geometry(wasm, length) {
    const address = wasm.prepare_geometry(length);
    return new Float64Array(wasm.memory.buffer, address, length);
  }

  return {
    imports: { nocturne_layout: { glyph_bottom: index => measureGlyph(index), text_width: (from, to) => measureText(from, to) } },
    status: () => ({ pagePlans, lineGroups, lineStarts, viewportPlans, wraps }),
    wrap(text, width, indent, emergency, measure) {
      const wasm = getWasm(), encoded = encoder.encode(text);
      const address = wasm.prepare_wrap_text(encoded.length);
      new Uint8Array(wasm.memory.buffer, address, encoded.length).set(encoded);
      measureText = measure;
      try {
        const count = wasm.wrap_lines(width, indent, emergency);
        wraps++;
        return Array.from(new Uint32Array(wasm.memory.buffer, wasm.wrapped_offsets(), count));
      } finally {
        measureText = null;
      }
    },
    pages(lines, origin, initialPage, { stride, pageHeight, paddingTop, paddingBottom }, checkTop, includeMargin) {
      const wasm = getWasm(), data = geometry(wasm, 2 + lines.length * 2);
      for (let index = 0; index < lines.length; index++) {
        data[2 + index * 2] = lines[index].top;
        data[3 + index * 2] = lines[index].bottom;
      }
      const page = wasm.plan_pages(origin, initialPage, stride, pageHeight, paddingTop, paddingBottom, checkTop);
      const shift = data[0], breaks = [];
      // Resolving a position can make another WASM call.
      const spacers = data.slice(2, 2 + data[1] * 2);
      for (let index = 0; index < spacers.length; index += 2) {
        const height = spacers[index + 1];
        const { pos, type, marginTop } = lines[spacers[index]];
        breaks.push({ pos: typeof pos === 'function' ? pos() : pos, type, height, ...(includeMargin && type === 'block' ? { marginTop } : {}) });
      }
      pagePlans++;
      return { page, shift, breaks };
    },
    merge(fragments) {
      const wasm = getWasm(), data = geometry(wasm, fragments.length * 3);
      for (let index = 0; index < fragments.length; index++) {
        data[index * 3] = fragments[index].top;
        data[index * 3 + 1] = fragments[index].bottom;
        data[index * 3 + 2] = index;
      }
      const count = wasm.merge_line_fragments();
      const lines = [];
      for (let index = 0; index < count; index++) {
        lines.push({ ...fragments[data[index * 3 + 2]], top: data[index * 3], bottom: data[index * 3 + 1] });
      }
      lineGroups++;
      return lines;
    },
    lineStart(length, top, measure) {
      measureGlyph = measure;
      try {
        const offset = getWasm().measured_line_start(length, top);
        lineStarts++;
        return offset;
      } finally {
        measureGlyph = null;
      }
    },
    visibleWraps(wraps, breaks, start, end) {
      const wasm = getWasm(), data = geometry(wasm, 2 + wraps.length * 4 + breaks.length * 2);
      let offset = 2;
      for (const wrap of wraps) {
        data[offset++] = wrap.pos;
        data[offset++] = wrap.end;
        data[offset++] = wrap.top;
        data[offset++] = wrap.bottom;
      }
      for (const item of breaks) {
        data[offset++] = item.pos;
        data[offset++] = item.height;
      }
      wasm.visible_wraps(wraps.length, start, end);
      return { first: data[0], last: data[1] };
    },
    viewport(session, viewportTop, viewportHeight, origin, stride) {
      const paragraph = session.mode === 'paragraph';
      const wasm = getWasm(), data = geometry(wasm, 3 + (paragraph ? session.chunks.length : session.blocks.length * 2));
      if (!paragraph) {
        for (let index = 0; index < session.blocks.length; index++) {
          data[3 + index * 2] = session.blocks[index].top;
          data[4 + index * 2] = session.blocks[index].height;
        }
      }
      wasm.viewport_window(paragraph, viewportTop, viewportHeight, origin, stride, session.stride);
      viewportPlans++;
      return { first: data[0], last: data[1], prefix: data[2] };
    },
  };
}
