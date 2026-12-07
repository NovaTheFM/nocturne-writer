import { createInkRenderer } from './ink-preloader-renderer.js';

let renderer;
const unavailable = () => postMessage({ type: 'unavailable' });
const resize = layout => postMessage({ type: 'layout', statusPainted: renderer.resize(layout) });

self.onmessage = ({ data }) => {
  try {
    if (data.method === 'init') {
      if (!self.requestAnimationFrame) {
        unavailable();
        return;
      }
      renderer = createInkRenderer(data.surface, {
        archiveMode: false, startup: data.startup,
        createCanvas: () => new OffscreenCanvas(1, 1),
        onFinish: () => postMessage({ type: 'finish' }),
        onCanvasLost: unavailable,
      });
      if (!renderer) {
        unavailable();
        return;
      }
      resize(data.layout);
      if (data.reduce) renderer.setReducedMotion(true);
      else renderer.play(data.still);
    } else if (renderer) {
      if (data.method === 'resize') resize(data.args[0]);
      else renderer[data.method](...data.args);
    }
  } catch {
    renderer?.dispose();
    unavailable();
  }
};
