import { inkDeskPlacement } from './ink-preloader-layout.js';

function addBackdropGrain(scene) {
  const tile = document.createElement('canvas');
  tile.width = tile.height = 144;
  const texture = tile.getContext('2d');
  if (!texture) return;
  const pixels = texture.createImageData(tile.width, tile.height);
  let seed = 284131;
  for (let index = 0; index < pixels.data.length; index += 4) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const pale = seed >>> 31;
    pixels.data[index] = pale * 201;
    pixels.data[index + 1] = pale * 182;
    pixels.data[index + 2] = pale * 221;
    pixels.data[index + 3] = (seed >>> 24) & 31;
  }
  texture.putImageData(pixels, 0, 0);
  scene.style.setProperty('--surface-grain', `url("${tile.toDataURL()}")`);
}

export function mountInkPreloader(scene, { archiveMode = false, startup = false } = {}) {
  let canvas = scene.querySelector('.ink-preloader-canvas');
  const backdrop = scene.querySelector('.ink-preloader-backdrop');
  const fallback = scene.querySelector('.ink-preloader-title');
  const statusLabel = scene.querySelector('.ink-preloader-status');
  const replay = scene.querySelector('.ink-preloader-replay');
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const listeners = new AbortController();
  const { signal } = listeners;
  let complete;
  const finished = new Promise(resolve => { complete = resolve; });
  let worker, renderer, layout;
  let workerStartupTimer;
  let transferred = false;
  let finishRequested = false;
  let refreshRate = null;

  function placeDesk(width, height) {
    if (!backdrop || !width || !height) return;
    const desk = inkDeskPlacement(width, height);
    const edge = (direction, start, end) => `linear-gradient(${direction}, ${start ? 'transparent, #000 5%' : '#000'}, ${end ? '#000 95%, transparent' : '#000'})`;
    Object.assign(backdrop.style, {
      left: `${desk.left}px`, top: `${desk.top}px`, width: `${desk.width}px`, height: `${desk.height}px`,
      maskImage: `${edge('90deg', desk.left > .5, desk.left + desk.width < width - .5)}, ${edge('180deg', desk.top > .5, desk.top + desk.height < height - .5)}`,
    });
    backdrop.hidden = false;
  }

  function readLayout() {
    const bounds = statusLabel.getBoundingClientRect();
    const viewport = canvas.getBoundingClientRect();
    const style = getComputedStyle(statusLabel);
    return {
      width: canvas.clientWidth,
      height: canvas.clientHeight,
      ratio: Math.min(devicePixelRatio || 1, 2),
      status: {
        label: statusLabel.textContent.trim(),
        font: `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`,
        color: style.getPropertyValue('--status-ink').trim(),
        lineHeight: bounds.height,
        x: bounds.left - viewport.left + bounds.width / 2,
        y: bounds.top - viewport.top + bounds.height / 2,
      },
    };
  }

  function onLayout(statusPainted) {
    clearTimeout(workerStartupTimer);
    fallback.classList.add('ink-preloader-title-painted');
    statusLabel.classList.toggle('painted', statusPainted);
    scene.classList.remove('ink-preloader-pending');
  }

  function refresh() {
    if (signal.aborted || (!renderer && !worker)) return;
    const next = readLayout();
    if (layout && next.width === layout.width && next.height === layout.height && next.ratio === layout.ratio &&
        Object.keys(next.status).every(key => next.status[key] === layout.status[key])) return;
    if (!layout || next.width !== layout.width || next.height !== layout.height) placeDesk(next.width, next.height);
    layout = next;
    if (worker) worker.postMessage({ method: 'resize', args: [layout] });
    else onLayout(renderer.resize(layout));
  }

  function send(method, ...args) {
    if (worker) worker.postMessage({ method, args });
    else renderer?.[method](...args);
  }

  function setRefreshRate(rate) {
    if (refreshRate === rate) return;
    refreshRate = rate;
    send('setRefreshRate', rate);
  }

  function onFinish() {
    complete();
    if (reducedMotion.matches || !replay || signal.aborted) return;
    replay.hidden = false;
    requestAnimationFrame(() => replay.classList.add('ready'));
  }

  function play() {
    if (replay) {
      replay.hidden = true;
      replay.classList.remove('ready');
    }
    send('play');
  }

  function finish() {
    finishRequested = true;
    send('finish');
  }

  function dispose() {
    listeners.abort();
    clearTimeout(workerStartupTimer);
    worker?.terminate();
    worker = undefined;
    renderer?.dispose();
    renderer = undefined;
    complete();
  }

  function showFallback() {
    dispose();
    canvas.hidden = true;
    fallback.classList.remove('ink-preloader-title-painted');
    statusLabel.classList.remove('painted');
    scene.classList.remove('ink-preloader-pending');
  }

  async function startLocalRenderer() {
    if (signal.aborted) return;
    clearTimeout(workerStartupTimer);
    worker?.terminate();
    worker = undefined;
    if (transferred) {
      const replacement = canvas.cloneNode();
      canvas.replaceWith(replacement);
      canvas = replacement;
      transferred = false;
    }
    try {
      const { createInkRenderer } = await import('./ink-preloader-renderer.js');
      if (signal.aborted) return;
      renderer = createInkRenderer(canvas, {
        archiveMode, startup, onFinish, onCanvasLost: showFallback,
        createCanvas: () => document.createElement('canvas'),
      });
    } catch {
      showFallback();
      return;
    }
    if (!renderer) {
      showFallback();
      return;
    }
    renderer.setRefreshRate(refreshRate);
    layout = undefined;
    refresh();
    if (reducedMotion.matches) renderer.setReducedMotion(true);
    else renderer.play(finishRequested || (startup && document.hidden));
  }

  function startWorkerRenderer() {
    if (archiveMode || !canvas.transferControlToOffscreen || typeof Worker !== 'function') return false;
    try {
      const candidate = new Worker(new URL('./ink-preloader-worker.js', import.meta.url), { type: 'module' });
      worker = candidate;
      candidate.addEventListener('error', () => {
        if (worker === candidate) startLocalRenderer();
      }, { signal });
      candidate.addEventListener('message', ({ data }) => {
        if (worker !== candidate) return;
        if (data.type === 'layout') onLayout(data.statusPainted);
        else if (data.type === 'finish') onFinish();
        else if (data.type === 'unavailable') startLocalRenderer();
      }, { signal });
      const surface = canvas.transferControlToOffscreen();
      transferred = true;
      layout = readLayout();
      candidate.postMessage({ method: 'init', surface, startup, layout, reduce: reducedMotion.matches, still: startup && document.hidden }, [surface]);
      workerStartupTimer = setTimeout(startLocalRenderer, 2500);
      return true;
    } catch {
      return false;
    }
  }

  canvas.hidden = false;
  if (backdrop) placeDesk(scene.clientWidth, scene.clientHeight);
  scene.classList.toggle('ink-atmosphere', !archiveMode);
  if (!archiveMode) {
    scene.style.setProperty('--playback-rate', 1.06);
    if (!backdrop) addBackdropGrain(scene);
    addEventListener('pointermove', event => {
      if (event.pointerType === 'mouse' && !reducedMotion.matches) send('moveBackdrop', event.clientX, event.clientY);
    }, { passive: true, signal });
    addEventListener('blur', () => send('resetBackdrop'), { signal });
    document.documentElement.addEventListener('pointerleave', () => send('resetBackdrop'), { signal });
  }
  addEventListener('resize', refresh, { signal });
  reducedMotion.addEventListener('change', () => {
    if (!startup && replay) {
      replay.hidden = true;
      replay.classList.remove('ready');
    }
    send('setReducedMotion', reducedMotion.matches);
  }, { signal });
  if (startup) document.addEventListener('visibilitychange', () => {
    if (document.hidden) finish();
  }, { signal });
  replay?.addEventListener('click', play, { signal });
  if (!startWorkerRenderer()) startLocalRenderer();
  return { finished, finish, refresh, dispose, setRefreshRate };
}
