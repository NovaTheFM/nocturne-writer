const sampleCount = 36;
const sampleDelay = 3000;

export function estimateBrowserRefreshRate(intervals) {
  const sorted = intervals.filter(interval => interval > 0).sort((a, b) => a - b);
  if (sorted.length < sampleCount / 2) return null;
  // Prefer the faster cadence when a few frames were missed during the sample.
  const reference = sorted[Math.floor(sorted.length / 4)];
  const consistent = sorted.filter(interval => Math.abs(interval - reference) <= reference * 0.1);
  if (consistent.length < sampleCount / 2) return null;
  const mean = consistent.reduce((sum, interval) => sum + interval, 0) / consistent.length;
  return Math.round(1000 / mean) || null;
}

export function bindBrowserRefreshRate(applyRate) {
  let enabled = false;
  let frame = null;
  let timer = null;
  let previous = null;
  const intervals = [];

  function sample(time) {
    if (previous !== null) intervals.push(time - previous);
    previous = time;
    if (intervals.length < sampleCount) {
      frame = requestAnimationFrame(sample);
      return;
    }
    frame = null;
    applyRate(estimateBrowserRefreshRate(intervals));
    intervals.length = 0;
    previous = null;
    timer = setTimeout(startSample, sampleDelay);
  }

  function startSample() {
    if (enabled && !document.hidden) frame = requestAnimationFrame(sample);
  }

  function restart() {
    if (frame !== null) cancelAnimationFrame(frame);
    if (timer !== null) clearTimeout(timer);
    frame = timer = previous = null;
    intervals.length = 0;
    applyRate(null);
    startSample();
  }

  return next => {
    if (enabled === next) return;
    enabled = next;
    if (enabled) document.addEventListener('visibilitychange', restart);
    else document.removeEventListener('visibilitychange', restart);
    restart();
  };
}
