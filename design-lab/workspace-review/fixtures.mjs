import { createNode, createWorkspace } from '/src/features/knowledge-workspace/model.js';

export const fixtureTitle = 'Ночной архив';
export const targetTitle = 'След на воде';

function folder(id, title, values = {}) {
  return createNode('folder', { id, title, ...values });
}

function group(id, title, values = {}) {
  return createNode('group', { id, title, ...values });
}

function text(id, value, values = {}) {
  return createNode('text', { id, text: value, ...values });
}

function reference(id, type, sourceId, values = {}) {
  return createNode('reference', { id, ref: { type, id: sourceId, worldId: 'world' }, ...values });
}

const doc = (id, docId, values) => reference(id, 'docs', docId, { width: 236, height: 152, ...values });
const location = (id, values) => reference(id, 'locations', 'review-location', { width: 280, height: 140, ...values });
const character = (id, values) => reference(id, 'characters', 'review-character', { width: 220, height: 306, ...values });
const note = (id, sourceId, values) => reference(id, 'notes', sourceId, { width: 220, height: 252, ...values });

export async function seed(app, scene) {
  const settings = app.state.settings;
  settings.timeMachine = false;
  settings.automaticBackups = false;
  const lore = app.state.lore;
  if (!lore.characters.some(item => item.id === 'review-character')) {
    lore.characters.push(app.normalizeCharacter({ id: 'review-character', firstName: 'Мира', lastName: 'Рейн', body: 'Картограф северного залива.' }));
    lore.locations.push(app.normalizeLocation({ id: 'review-location', name: 'Старый маяк', body: 'Башня у входа в северный залив.' }));
    lore.notes.push(
      app.normalizeNote({ id: 'review-clue', title: targetTitle, body: 'В журнале дозора отмечено, что лодка вернулась до рассвета.' }),
      app.normalizeNote({ id: 'review-letter', title: 'Письмо Миры', body: 'На полях стоит знак маяка.' }),
      app.normalizeNote({ id: 'review-plan', title: 'Схема причала', body: 'Западный помост закрыт с начала осени.' }),
    );
    await app.saveLore();
  }
  const document = app.state.docs.find(item => item.title === 'Глава 4. Маяк')
    || await app.createDoc(app.defaultFolderId(), { title: 'Глава 4. Маяк' }, '', { open: false });
  const repository = app.knowledgeWorkspace.repository;
  for (const board of repository.list()) await repository.delete(board.id);
  const source = createWorkspace(fixtureTitle);
  source.camera = { x: 38, y: 10, zoom: 1 };
  switch (scene) {
    case 'search':
      source.nodes = [
        character('keeper', { x: 80, y: 170 }),
        location('tower', { x: 333, y: 190 }),
        folder('case', 'Дело маяка', { x: 680, y: 190, expandedWidth: 380 }),
        folder('evidence', 'Улики', { parentId: 'case', expandedWidth: 328, order: 1 }),
        ...Array.from({ length: 22 }, (_, i) => text(`record-${i}`, `Запись дозора ${i + 1}\nУ северного залива туман.`, { parentId: 'evidence', order: i, fontSize: 18 })),
        note('search-target', 'review-clue', { parentId: 'evidence', order: 24 }),
      ];
      break;
    case 'hierarchy':
      source.nodes = [
        group('bay', 'Северный залив', { x: 90, y: 128, width: 610 }),
        location('tower', { parentId: 'bay', order: 0 }),
        group('watch', 'Дозорные', { parentId: 'bay', width: 550, order: 1, z: 2 }),
        doc('chapter', document.id, { parentId: 'watch', order: 0 }),
        doc('chapter-copy', document.id, { parentId: 'watch', order: 1 }),
        folder('case', 'Дело маяка', { x: 786, y: 150, expandedWidth: 340 }),
        ...['review-clue', 'review-letter', 'review-plan'].map((id, order) => note(id, id, { parentId: 'case', order })),
      ];
      break;
    case 'drag':
      source.nodes = [
        doc('drag-card', document.id, { x: 149, y: 205 }),
        folder('case', 'Дело маяка', { x: 552, y: 128, expandedWidth: 360, expanded: true }),
        note('plan', 'review-plan', { parentId: 'case', order: 0, width: 250, height: 185 }),
      ];
      source.magnet = true;
      break;
    case 'minimap':
      source.nodes = [
        ...[[68, 124, 'Северный залив'], [1080, 645, 'Улики'], [1890, 170, 'Дозорные']].flatMap(([x, y, title], i) => [
          group(`section-${i}`, title, { x, y, width: 560 }),
          location(`map-tower-${i}`, { parentId: `section-${i}`, order: 0 }),
          doc(`map-doc-${i}`, document.id, { parentId: `section-${i}`, order: 1 }),
        ]),
      ];
      break;
    case 'split':
      source.camera = { x: 10, y: 5, zoom: .88 };
      source.nodes = [doc('chapter', document.id, { x: 45, y: 190 })];
      break;
    default:
      source.nodes = [
        location('tower', { x: 102, y: 137 }),
        doc('chapter', document.id, { x: 149, y: 325 }),
        group('watch', 'Дозорные', { x: 521, y: 166, width: 470 }),
        character('keeper', { parentId: 'watch', order: 0 }),
        note('letter', 'review-letter', { parentId: 'watch', order: 1, height: 260 }),
      ];
  }
  let second = null;
  if (scene === 'transition') {
    const other = createWorkspace('Черновики');
    other.nodes = [location('draft-tower', { x: 34, y: 102 }), doc('draft-chapter', document.id, { x: 382, y: 259 })];
    second = await repository.create(other.title, other);
  }
  const board = await repository.create(fixtureTitle, source);
  return { board, document, second };
}
