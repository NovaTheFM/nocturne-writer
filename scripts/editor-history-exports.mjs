// The original plugin keeps its key and branch objects, so existing history is
// usable across a live switch between the JavaScript and Rust kernels.
export const historyExports = `
const nocturneOriginalHistory = {
  apply: applyTransaction,
  pop: Branch.prototype.popEvent,
  add: Branch.prototype.addTransform,
};

export function configureHistoryKernel(kernel) {
  if (!kernel) {
    applyTransaction = nocturneOriginalHistory.apply;
    Branch.prototype.popEvent = nocturneOriginalHistory.pop;
    Branch.prototype.addTransform = nocturneOriginalHistory.add;
    return;
  }

  const host = { historyKey, closeHistoryKey, HistoryState, Branch, Item, cutOffEvents,
    mustPreserveItems, isAdjacentTo, rangesFor, mapRanges, original: nocturneOriginalHistory };
  applyTransaction = (history, state, tr, options) => kernel.apply(host, history, state, tr, options);
  Branch.prototype.popEvent = function (state, preserve) { return kernel.pop(host, this, state, preserve); };
  Branch.prototype.addTransform = function (tr, selection, options, preserve) {
    return kernel.add(host, this, tr, selection, options, preserve);
  };
}
`;
