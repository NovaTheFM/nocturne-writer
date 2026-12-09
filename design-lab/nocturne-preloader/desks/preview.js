import { createInkRenderer } from '../../../src/ui/ink-preloader-renderer.js';
import { desks, height, paintDesk, width } from './desk-art.js';

const list = document.getElementById('desks');
const template = document.getElementById('desk');
const nav = document.querySelector('nav');
const reduced = matchMedia('(prefers-reduced-motion: reduce)');

for (const design of desks) {
  const section = template.content.firstElementChild.cloneNode(true);
  section.id = design.id;
  section.querySelector('h2').textContent = design.title;
  list.append(section);
  const link = document.createElement('a');
  link.textContent = design.title;
  link.href = `#${design.id}`;
  nav.append(link);

  const [plain, backed, ink] = section.querySelectorAll('canvas');
  paintDesk(plain, design);
  backed.width = width;
  backed.height = height;
  backed.getContext('2d', { alpha: false }).drawImage(plain, 0, 0);
  const { scale, x, y } = design.pose;
  const left = width * (1 - scale) / 2 + x;
  const top = height * (1 - scale) / 2 + y;
  Object.assign(ink.style, {
    left: `${100 * left / width}%`, top: `${100 * top / height}%`,
    width: `${100 * scale}%`, height: `${100 * scale}%`,
  });
  const button = section.querySelector('button');
  const renderer = createInkRenderer(ink, {
    startup: false, archiveMode: false,
    inkFoot: { x: (design.ink[0] - left) / scale, y: (design.ink[1] - top) / scale },
    createCanvas: () => document.createElement('canvas'),
    onFinish: () => { section.dataset.animation = 'finished'; },
    onCanvasLost: () => { button.disabled = true; },
  });
  renderer.resize({
    width, height, ratio: 1,
    status: {
      label: 'Готовим ваше рабочее место…', font: `500 ${14 / scale}px system-ui`, color: '#c5b8d4',
      lineHeight: 21 / scale, x: (width / 2 - left) / scale, y: (design.ink[1] + 15 - top) / scale,
    },
  });
  renderer.finish();
  button.addEventListener('click', () => {
    section.dataset.animation = 'running';
    renderer.play(reduced.matches);
  });
}
