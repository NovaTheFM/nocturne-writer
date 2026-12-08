export function createVisualFrames(
  requestFrame = callback => requestAnimationFrame(callback),
  cancelFrame = id => cancelAnimationFrame(id),
) {
  const pending = new Map();
  let scheduled = null;
  let nextId = 0;
  let refreshRate = null;
  let interval = 0;
  let nextFrame = null;

  function schedule() {
    if (scheduled === null && pending.size) scheduled = requestFrame(flush);
  }

  function flush(time) {
    scheduled = null;
    if (nextFrame !== null && time + .25 < nextFrame) {
      schedule();
      return;
    }
    // Keep the display cadence across small timestamp variations instead of dropping alternate frames.
    if (interval) nextFrame = nextFrame === null || time >= nextFrame + interval ? time + interval : nextFrame + interval;
    for (const id of [...pending.keys()]) {
      const callback = pending.get(id);
      pending.delete(id);
      if (!callback) continue;
      try { callback(time); }
      catch (error) { queueMicrotask(() => { throw error; }); }
    }
    schedule();
  }

  return {
    get refreshRate() { return refreshRate; },
    setRefreshRate(rate) {
      const next = Number.isFinite(rate) && rate > 0 ? rate : null;
      if (next === refreshRate) return;
      refreshRate = next;
      interval = refreshRate ? 1000 / refreshRate : 0;
      nextFrame = null;
    },
    request(callback) {
      const id = ++nextId;
      pending.set(id, callback);
      schedule();
      return id;
    },
    cancel(id) {
      pending.delete(id);
      if (pending.size === 0 && scheduled !== null) {
        cancelFrame(scheduled);
        scheduled = null;
      }
    },
  };
}

export const visualFrames = createVisualFrames();
