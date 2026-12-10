import { createStarPulseRenderer } from './night-sky-pulses.js';

let renderer;
self.onmessage = ({ data }) => {
  const { method, args } = data;
  try {
    if (method === 'init') {
      if (!self.requestAnimationFrame) throw new Error('Animation frame API unavailable');
      const surface = args[0];
      surface.addEventListener('contextlost', () => postMessage('unavailable'));
      renderer = createStarPulseRenderer(surface, () => new OffscreenCanvas(1, 1));
    } else {
      renderer[method](...args);
    }
  } catch {
    renderer?.dispose();
    postMessage('unavailable');
  }
};
