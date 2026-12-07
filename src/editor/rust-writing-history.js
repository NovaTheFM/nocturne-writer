const routeFlags = {
  history: 1, hasSteps: 2, appended: 4, appendedHistory: 8,
  redo: 16, record: 32, rebased: 64, sameComposition: 128,
};

export function createWritingHistory(getWasm) {
  let host;
  let recorded = 0, replayed = 0;

  function withHost(callback, operation) {
    const previous = host;
    host = callback;
    try {
      return operation(getWasm());
    } finally {
      host = previous;
    }
  }

  return {
    imports: { nocturne_history: { host: (action, index, extra) => host(action, index, extra) ?? 0 } },
    status: () => ({ recorded, replayed }),
    apply(api, history, state, tr, options) {
      const historyTr = tr.getMeta(api.historyKey);
      if (!historyTr && tr.getMeta(api.closeHistoryKey)) {
        history = new api.HistoryState(history.done, history.undone, null, 0, -1);
      }
      const appended = tr.getMeta('appendedTransaction');
      const appendedHistory = appended?.getMeta(api.historyKey);
      const composition = tr.getMeta('composition');
      const rebased = tr.getMeta('rebased');
      const record = tr.getMeta('addToHistory') !== false && appended?.getMeta('addToHistory') !== false;
      const flags = Number(!!historyTr) * routeFlags.history
        | Number(!!tr.steps.length) * routeFlags.hasSteps
        | Number(!!appended) * routeFlags.appended
        | Number(!!appendedHistory) * routeFlags.appendedHistory
        | Number(!!appendedHistory?.redo) * routeFlags.redo
        | Number(record) * routeFlags.record
        | Number(!!rebased) * routeFlags.rebased
        | Number(history.prevComposition == composition) * routeFlags.sameComposition;
      const route = withHost(() => Number(api.isAdjacentTo(tr, history.prevRanges)),
        wasm => wasm.history_route(flags, history.prevTime, tr.time || 0, options.newGroupDelay));
      const { done, undone, prevRanges, prevTime, prevComposition } = history;
      switch (route) {
        case 0: return historyTr.historyState;
        case 1: return history;
        case 2:
          return new api.HistoryState(done.addTransform(tr, undefined, options, api.mustPreserveItems(state)), undone,
            api.rangesFor(tr.mapping.maps), prevTime, prevComposition);
        case 3:
          return new api.HistoryState(done, undone.addTransform(tr, undefined, options, api.mustPreserveItems(state)),
            null, prevTime, prevComposition);
        case 4:
        case 5: {
          const selection = route === 5 ? state.selection.getBookmark() : undefined;
          const ranges = appended ? api.mapRanges(prevRanges, tr.mapping) : api.rangesFor(tr.mapping.maps);
          return new api.HistoryState(done.addTransform(tr, selection, options, api.mustPreserveItems(state)),
            api.Branch.empty, ranges, tr.time, composition ?? prevComposition);
        }
        case 6:
          return new api.HistoryState(done.rebased(tr, rebased), undone.rebased(tr, rebased),
            api.mapRanges(prevRanges, tr.mapping), prevTime, prevComposition);
        default:
          return new api.HistoryState(done.addMaps(tr.mapping.maps), undone.addMaps(tr.mapping.maps),
            api.mapRanges(prevRanges, tr.mapping), prevTime, prevComposition);
      }
    },
    pop(api, branch, state, preserve) {
      if (!branch.eventCount) return null;
      const transform = state.tr;
      const before = [], after = [];
      let remap, mapFrom, result;
      const popped = withHost((action, index, extra) => {
        if (action === 2) {
          remap = branch.remapping(index, extra);
          mapFrom = remap.maps.length;
          return;
        }
        const item = branch.items.get(index);
        switch (action) {
          case 0: return Number(!!item.selection);
          case 1: return Number(!!item.step);
          case 3:
            mapFrom--;
            before.push(item);
            break;
          case 4: {
            before.push(new api.Item(item.map));
            const step = item.step.map(remap.slice(mapFrom));
            let map;
            if (step && transform.maybeStep(step).doc) {
              map = transform.mapping.maps.at(-1);
              after.push(new api.Item(map, undefined, undefined, after.length + before.length));
            }
            mapFrom--;
            if (map) remap.appendMap(map, mapFrom);
            break;
          }
          case 5: transform.maybeStep(item.step); break;
          case 6: {
            const selection = extra ? item.selection.map(remap.slice(mapFrom)) : item.selection;
            const remaining = new api.Branch(branch.items.slice(0, index).append(before.reverse().concat(after)), branch.eventCount - 1);
            result = { remaining, transform, selection };
            break;
          }
        }
      }, wasm => wasm.history_pop(branch.items.length, preserve));
      if (!popped) return api.original.pop.call(branch, state, preserve);
      replayed++;
      return result;
    },
    add(api, branch, tr, selection, options, preserve) {
      const added = [];
      let old = branch.items;
      let last = !preserve && old.length ? old.get(old.length - 1) : null;
      const count = withHost((action, index, extra) => {
        if (action === 1) {
          old = api.cutOffEvents(old, index);
          return;
        }
        const inverted = tr.steps[index].invert(tr.docs[index]);
        let item = new api.Item(tr.mapping.maps[index], inverted, extra ? selection : undefined);
        const merged = last?.merge(item);
        if (merged) {
          item = merged;
          if (index) added.pop();
          else old = old.slice(0, old.length - 1);
        }
        added.push(item);
        if (!preserve) last = item;
      }, wasm => wasm.history_add(tr.steps.length, branch.eventCount, options.depth, !!selection));
      recorded += tr.steps.length;
      return new api.Branch(old.append(added), count);
    },
  };
}
