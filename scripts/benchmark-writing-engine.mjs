import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { chooseDefaultInterfaceLanguage } from './qa/first-run-language.mjs';

const port = 5368, url = `http://localhost:${port}`;
const diverse = process.argv.includes('--diverse');
const freshWidths = process.argv.includes('--fresh-widths');
const canvas = process.argv.includes('--canvas');
const output = resolve(process.env.NOCTURNE_QA_OUTPUT || 'release/qa/writing-engine-performance');
await mkdir(output, { recursive: true });
const server = spawn(process.execPath, ['server.mjs'], {
  env: { ...process.env, PORT: String(port) }, windowsHide: true, stdio: 'ignore',
});
let browser;
const results = [];
try {
  for (let attempt = 0; ; attempt++) {
    try { if ((await fetch(url)).ok) break; } catch {}
    if (attempt >= 60) throw Error('Development server did not start');
    await delay(100);
  }
  browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, reducedMotion: 'reduce' });
  await page.goto(url);
  await chooseDefaultInterfaceLanguage(page);
  await page.waitForFunction(() => window.nocturneApp?.startupInteractionReady);
  const report = await page.evaluate(async ({ diverse, freshWidths, canvas }) => {
    const app = window.nocturneApp;
    const { configureWritingEngine, writingHistoryStatus, writingLayout } = await import('./src/editor/rust-writing-engine.js');
    const { closeHistory } = await import('./src/vendor/tiptap/nocturne-tiptap.bundle.js');
    const { paginationPluginKey } = await import('./src/editor/pagination-state.js');
    Object.assign(app.state.settings, { automaticBackups: false, writerSyntax: false, timeMachine: false, autoPaginate: true });
    app.applySettings();
    await app.createDoc(app.defaultFolderId(), 'Writing engine performance', '');
    const { editor, pageShell } = app.nocturneEditor.instances.get('primary');
    await document.fonts.ready;
    const blocks = [
      'The clock struck six, and Mara left her notebook beside the window.',
      'In the garden, a thin ribbon of mist hung over the rosemary and thyme.',
      'Nobody had heard from the ferryman since the night of the storm.',
      'Через вузькі вікна лягали тихі смуги ранкового світла.',
      'На полке осталась тетрадь с картой и ключом от мастерской.',
      'Before crossing the bridge they stopped to count the boats in the harbor.',
      'Water dripped from the eaves, and the lanterns flickered as the door opened.',
      'Она закрыла книгу и прислушалась к шагам за стеной.',
    ];
    const text = 'Nocturne keeps the chapter text readable when the page width changes. '.repeat(5);
    const content = { type: 'doc', content: Array.from({ length: 70 }, (_, index) => ({
      type: 'paragraph', attrs: { blockId: 'benchmark-' + index }, content: [{ type: 'text', text: diverse
        ? [0, 1, 2, 3, 4].map(part => blocks[(index + part * (1 + Math.floor(index / blocks.length))) % blocks.length]).join(' ') + ` (${index + 1})`
        : text }],
    })) };
    const rounds = 7, inserts = 100, historyActions = 24;
    const widths = [710, 770, 735];
    const testedWidths = [];
    const modes = canvas ? ['js', 'rust', 'canvas'] : ['js', 'rust'];
    const samples = Object.fromEntries(modes.map(mode => [mode, []]));
    const snapshots = {};
    let rustPagePlans = 0;
    const liveMeasurements = canvas ? new MutationObserver(() => {}) : null;
    liveMeasurements?.observe(editor.view.dom, { attributes: true, attributeFilter: ['data-canvas-measuring'] });

    for (let round = -2; round < rounds; round++) {
      const roundWidths = freshWidths ? widths.map(width => width + (round + 2) * 3) : widths;
      if (round >= 0) testedWidths.push(roundWidths);
      const order = canvas ? [...modes.slice((round + 2) % modes.length), ...modes.slice(0, (round + 2) % modes.length)]
        : round % 2 ? ['rust', 'js'] : ['js', 'rust'];
      for (const mode of order) {
        const enabled = mode !== 'js';
        app.state.settings.experimentalRustWritingEngine = enabled;
        app.state.settings.experimentalCanvasManuscript = mode === 'canvas';
        if (!await configureWritingEngine(enabled)) throw Error('Could not load writing engine');
        editor.chain().command(({ tr }) => { tr.setMeta('addToHistory', false); return true; }).setContent(content).run();
        const scroll = pageShell.closest('.editor-scroll-area');
        scroll.scrollTop = 0;
        const from = editor.state.doc.firstChild.nodeSize + 45;
        const startTyping = performance.now();
        for (let index = 0; index < inserts; index++) {
          const tr = editor.state.tr.insertText('т', from + index);
          if (index % 4 === 0) closeHistory(tr);
          editor.view.dispatch(tr);
        }
        const typing = performance.now() - startTyping;
        const startHistory = performance.now();
        for (let index = 0; index < historyActions / 2; index++) {
          if (!editor.commands.undo()) throw Error('Undo history is empty');
        }
        for (let index = 0; index < historyActions / 2; index++) {
          if (!editor.commands.redo()) throw Error('Redo history is empty');
        }
        const undoRedo = performance.now() - startHistory;

        let explicitBreaks = 0;
        let painted = 0;
        let liveLayouts = 0;
        const pagePositions = [];
        const layoutAtWidths = positions => {
          const startLayout = performance.now();
          for (const width of roundWidths) {
            pageShell.style.setProperty('width', width + 'px', 'important');
            app.nocturneEditor.flushVisualPages('primary');
            if (liveMeasurements?.takeRecords().length) liveLayouts++;
            const state = paginationPluginKey.getState(editor.state);
            positions.push(state.pageBreaks.map(({ pos, height }) => [pos, Math.round(height * 64) / 64]));
            explicitBreaks = Math.max(explicitBreaks, editor.view.dom.querySelectorAll('[data-rust-wrap-break]').length);
            if (pageShell.querySelector('.canvas-manuscript:not([hidden])')) painted++;
          }
          return performance.now() - startLayout;
        };
        const layout = layoutAtWidths(pagePositions);
        const repeatedPositions = [];
        const repeatedLayout = layoutAtWidths(repeatedPositions);
        if (JSON.stringify(repeatedPositions) !== JSON.stringify(pagePositions)) throw Error('The same widths produced different page breaks');
        if (mode === 'canvas' && painted !== roundWidths.length * 2) throw Error('Canvas missed a measured width');
        if (mode === 'canvas' && !liveLayouts) throw Error('The benchmark did not use the live Canvas page layout');
        snapshots[mode] = { text: editor.getText(), pagePositions };
        if (enabled) {
          const state = writingHistoryStatus();
          rustPagePlans += writingLayout().status().pagePlans;
          if (!state.replayed || !state.transactions || !state.mapped || (mode === 'rust' && !explicitBreaks)) {
            throw Error('The experimental engine did not handle the benchmark workloads');
          }
        }
        if (round >= 0) samples[mode].push({ typing, undoRedo, layout, repeatedLayout, explicitBreaks, painted, liveLayouts });
        await new Promise(requestAnimationFrame);
      }
      if (modes.some(mode => JSON.stringify(snapshots.js) !== JSON.stringify(snapshots[mode]))) {
        throw Error('The compared engines produced different content or pages');
      }
    }
    liveMeasurements?.disconnect();
    if (!rustPagePlans) throw Error('Rust did not calculate any page plans');
    const median = values => values.slice().sort((a, b) => a - b)[Math.floor(values.length / 2)];
    const medianMs = Object.fromEntries(Object.entries(samples).map(([mode, runs]) => [
      mode, Object.fromEntries(['typing', 'undoRedo', 'layout', 'repeatedLayout'].map(key => [key, median(runs.map(run => run[key]))])),
    ]));
    return {
      runtime: navigator.userAgent, rounds, inserts, historyActions, paragraphs: content.content.length,
      widths: freshWidths ? testedWidths : widths, freshWidths, rustPagePlans, medianMs, samples,
      corpus: diverse ? 'distinct-paragraphs' : 'repeated-paragraphs',
    };
  }, { diverse, freshWidths, canvas });
  assert.ok(report.medianMs.js.typing > 0 && report.medianMs.rust.typing > 0);
  results.push({ status: 'PASS', name: 'Matched Chromium editor workloads', ...report });
  console.log(JSON.stringify(report.medianMs, null, 2));
} catch (error) {
  results.push({ status: 'FAIL', name: 'Matched Chromium editor workloads', error: error.stack });
  throw error;
} finally {
  await browser?.close();
  server.kill();
  await writeFile(resolve(output, 'results.json'), JSON.stringify(results, null, 2));
}
