import { pageBreakHeights } from '../core/compute.js';
import { writingLayout } from './rust-writing-engine.js';

export function planPageBreaks(lines, origin, initialPage, options, { checkTop = false, includeMargin = false } = {}) {
  const layout = writingLayout();
  if (layout) return layout.pages(lines, origin, initialPage, options, checkTop, includeMargin);
  const { stride, pageHeight, paddingTop, paddingBottom } = options;
  const prepared = pageBreakHeights(lines, origin, initialPage, options, checkTop);
  const breaks = [];
  let shift = 0, page = initialPage;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    let height = prepared?.sizes[index * 2] ?? 0;
    if (!prepared) {
      const spill = origin + line.bottom + shift > page * stride + pageHeight - paddingBottom + .5;
      const beforeTop = checkTop && origin + line.top + shift < page * stride + paddingTop - .5;
      if (spill) page++;
      if (spill || beforeTop) height = page * stride + paddingTop - origin - line.top - shift;
    }
    if (height > .5) {
      const { pos, type, marginTop } = line;
      breaks.push({ pos: typeof pos === 'function' ? pos() : pos, type, height, ...(includeMargin && type === 'block' ? { marginTop } : {}) });
      shift += height;
    }
  }
  return { breaks, shift, page: prepared?.page ?? page };
}
