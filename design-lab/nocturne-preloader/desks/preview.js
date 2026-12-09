import { desks, paintDesk } from './desk-art.js';

const list = document.getElementById('desks');
const template = document.getElementById('desk');
const nav = document.querySelector('nav');

for (const design of desks) {
  const section = template.content.firstElementChild.cloneNode(true);
  section.id = design.id;
  section.querySelector('h2').textContent = design.title;
  list.append(section);
  const link = document.createElement('a');
  link.textContent = design.title;
  link.href = `#${design.id}`;
  nav.append(link);

  paintDesk(section.querySelector('canvas'), design);
}
