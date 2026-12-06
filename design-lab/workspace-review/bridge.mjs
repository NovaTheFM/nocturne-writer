import { Database } from '/src/core/db.js';
import { saveLocalePreference } from '/src/core/i18n.js';
import { seed, targetTitle } from './fixtures.mjs';
import { install } from './improvements.mjs';

const params = new URLSearchParams(location.search);
const scene = params.get('scene') || 'search';
const improved = params.get('edition') === 'after';
const standalone = params.has('standalone');
const themes = new Set(['dark', 'paper']);
const parentOrigin = params.get('review');
const signal = (type, extra = {}) => {
  if (parent !== window && parentOrigin) parent.postMessage({ type, ...extra }, parentOrigin);
};
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

function demoDrag(view) {
  const node = view.elements.get('drag-card');
  const folder = view.elements.get('case');
  if (!node || !folder || view.board.nodes.find(item => item.id === 'drag-card')?.parentId) return;
  const source = node.getBoundingClientRect();
  const target = folder.getBoundingClientRect();
  const x = source.left + 70;
  const y = source.top + 54;
  const event = { target: node, pointerId: 10001, pointerType: 'mouse', button: 0, preventDefault() {} };
  const originalCapture = view.viewport.setPointerCapture;
  const originalFocus = view.root.focus;
  view.viewport.setPointerCapture = () => {};
  view.root.focus = () => {};
  try { view.pointerDown({ ...event, clientX: x, clientY: y }); }
  finally {
    view.viewport.setPointerCapture = originalCapture;
    view.root.focus = originalFocus;
  }
  const id = view.gesture?.id;
  if (!id) return;
  const reduced = view.app.shouldReduceSurfaceMotion();
  const duration = reduced ? 0 : 465;
  const end = { x: target.left + 84, y: target.top + 107 };
  const start = performance.now();
  function tick(now) {
    if (view.gesture?.id !== id || view.abort.signal.aborted) return;
    const t = duration ? Math.min(1, (now - start) / duration) : 1;
    const eased = t * t * (3 - 2 * t);
    view.pointerMove({ ...event, clientX: x + (end.x - x) * eased, clientY: y + (end.y - y) * eased });
    if (t < 1) requestAnimationFrame(tick);
    else setTimeout(() => {
      if (view.gesture?.id === id) view.pointerUp(event);
    }, reduced ? 30 : 950);
  }
  requestAnimationFrame(tick);
}

async function main() {
  const nativeOpen = indexedDB.open.bind(indexedDB);
  indexedDB.open = (name, ...args) => nativeOpen(`workspace-review-${standalone ? 'full' : 'compare'}-${scene}-${name}`, ...args);
  const db = new Database();
  await db.open();
  await saveLocalePreference(db, 'ru');
  await db.put('settings', { id: 'luna-tutorial', version: 1, status: 'skipped' });
  db.db.close();
  await import('/src/main.js?v=1.2.3');
  const app = window.nocturneApp;
  const deadline = performance.now() + 20_000;
  while (!app?.startupInteractionReady) {
    if (performance.now() > deadline) throw new Error('Приложение не закончило запуск.');
    await wait(30);
  }
  const controller = app.knowledgeWorkspace;
  if (app.state.workspace.mode === 'split') app.closeSecondaryPane({ workspaceFlushed: true });
  await controller.leavePane('primary');
  app.openInPane('primary', { type: null }, { workspaceFlushed: true });
  const { board, document: chapter } = await seed(app, scene);
  const initialCamera = { ...board.camera };
  const activeView = () => [...controller.views.values()].find(view => view.board.id === board.id);
  if (improved) {
    const attach = install(app, scene);
    const wired = new WeakSet();
    const mount = controller.mountAll.bind(controller);
    controller.mountAll = () => {
      mount();
      for (const view of controller.views.values()) {
        if (wired.has(view)) continue;
        wired.add(view);
        attach(view);
      }
    };
  }
  function theme(name) {
    if (!themes.has(name)) return;
    app.state.settings.theme = name;
    app.applySettings();
  }
  theme(params.get('theme') || 'dark');
  let narrow = true;
  if (scene === 'transition') {
    app.openKb('workspaces');
  } else if (scene === 'split') {
    app.openInPane('primary', { type: 'document', docId: chapter.id });
    app.state.workspace.splitRatio = .69;
    await controller.openBoard(board.id, 'secondary');
  } else {
    await controller.openBoard(board.id, 'primary');
  }
  const find = async view => {
    controller.findObject(view);
    const picker = document.querySelector('#form-overlay .kw-picker');
    const input = picker?.querySelector('[data-kw-picker-search]');
    if (!input) return;
    input.value = targetTitle;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await wait(460);
    if (picker.isConnected) picker.querySelector('.kw-material-row')?.click();
  };
  let transitional;
  async function run() {
    const view = activeView();
    if (scene === 'transition') {
      if (transitional) return;
      transitional = view ? controller.exit(view) : controller.openBoard(board.id, 'primary');
      try { await transitional; }
      finally { transitional = null; }
      signal('review-state', { open: !!activeView() });
      return;
    }
    if (!view) return;
    switch (scene) {
      case 'search':
        await find(view);
        break;
      case 'hierarchy':
        view.toggleFolder(view.board.nodes.find(node => node.id === 'case'));
        break;
      case 'drag':
        demoDrag(view);
        break;
      case 'zoom': {
        const zoom = view.camera.target.zoom < .6 ? 1 : .39;
        view.camera.zoom({ x: view.viewport.clientWidth / 2, y: view.viewport.clientHeight / 2 }, zoom / view.camera.target.zoom);
        break;
      }
      case 'split': {
        narrow = !narrow;
        app.state.workspace.splitRatio = narrow ? .69 : .36;
        const stage = document.getElementById('workspace-stage');
        stage.style.setProperty('--split-primary', `${app.state.workspace.splitRatio * 100}%`);
        stage.style.setProperty('--split-secondary', `${(1 - app.state.workspace.splitRatio) * 100}%`);
        break;
      }
      case 'minimap':
        if (improved) view.root.querySelector('[data-review-action=minimap]')?.click();
        else view.fit();
        break;
    }
  }
  function selectCard() {
    const view = activeView();
    if (!view?.elements.has('drag-card')) return;
    view.selection = new Set(['drag-card']);
    view.render();
  }
  addEventListener('message', event => {
    if (event.origin !== parentOrigin || event.source !== parent) return;
    if (event.data?.type === 'review-run') void run().catch(error => signal('review-error', { message: error.message }));
    if (event.data?.type === 'review-theme') theme(event.data.theme);
    if (event.data?.type === 'review-select') selectCard();
  });
  window.workspaceReview = { run, selectCard, view: activeView };
  await document.fonts.ready;
  await wait(380);
  const view = activeView();
  if (view) {
    view.camera.set(initialCamera);
    view.render();
  }
  signal('review-ready');
}

main().catch(error => {
  signal('review-error', { message: error.message });
  console.error(error);
});
