export function createWritingLayout(getWasm) {
  let measureGlyph;
  let pagePlans = 0, lineGroups = 0, lineStarts = 0, viewportPlans = 0;

  function geometry(wasm, length) {
    const address = wasm.prepare_geometry(length);
    return new Float64Array(wasm.memory.buffer, address, length);
  }

  return {
    imports: { nocturne_layout: { glyph_bottom: index => measureGlyph(index) } },
    status: () => ({ pagePlans, lineGroups, lineStarts, viewportPlans }),
    pages(lines, origin, initialPage, { stride, pageHeight, paddingTop, paddingBottom }, checkTop, includeMargin) {
      const wasm = getWasm(), data = geometry(wasm, 1 + lines.length * 2);
      for (let index = 0; index < lines.length; index++) {
        data[1 + index * 2] = lines[index].top;
        data[2 + index * 2] = lines[index].bottom;
      }
      const page = wasm.plan_pages(origin, initialPage, stride, pageHeight, paddingTop, paddingBottom, checkTop);
      const shift = data[0], breaks = [];
      // A line position can call into WASM again. Copy the spacer heights before resolving it.
      const heights = data.slice(1);
      for (let index = 0; index < lines.length; index++) {
        const height = heights[index * 2];
        if (height <= .5) continue;
        const { pos, type, marginTop } = lines[index];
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
