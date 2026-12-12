import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { availablePort, killOwnedProcess } from './qa/runner.mjs';

const directory = resolve(process.env.NOCTURNE_QA_DIR || 'release/qa/review-mode-ui');
const port = await availablePort(), url = `http://127.0.0.1:${port}`;
await mkdir(directory, { recursive: true });
const server = spawn(process.execPath, ['server.mjs'], { env: { ...process.env, PORT: String(port) }, stdio: 'ignore', windowsHide: true });
const results = [];
let browser;
async function check(name, run, options = {}) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, ...options });
  const page = await context.newPage(), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await page.goto(url); await page.waitForSelector('.app-shell.ready');
    const measurements = await run(page);
    assert.deepEqual(errors, [], 'No uncaught application errors');
    results.push({ name, passed: true, measurements });
  } catch (error) {
    results.push({ name, passed: false, error: error.stack });
    await page.screenshot({ path: join(directory, `failure-${results.length}.png`) }).catch(() => {});
  } finally {
    await context.close();
    await writeFile(join(directory, 'results.json'), JSON.stringify(results, null, 2));
    console.log(`${results.at(-1).passed ? 'PASS' : 'FAIL'} ${name}${results.at(-1).error ? '\n' + results.at(-1).error : ''}`);
  }
}
async function createManuscript(page) {
  await page.evaluate(async () => {
    const a = window.nocturneApp;
    a.state.settings.automaticBackups = false;
    await a.createDoc(a.defaultFolderId(), 'Mode regression', '');
    const editor = a.nocturneEditor.get('primary');
    editor.commands.setContent('<p>Рукопись для проверки режимов и сохранения текста.</p>');
    await a.saveActiveDoc({ silent: true });
    window.modeOriginalEditor = editor;
  });
}
async function settleModeTrigger(page) {
  await page.waitForFunction(() => {
    const trigger = document.querySelector('.review-mode-trigger');
    return !trigger.style.width && !trigger.querySelector('.review-mode-trigger-content').__reviewModeTransition
      && !trigger.getAnimations({ subtree: true }).some(animation => animation.playState === 'running');
  });
}
try {
  for (let i = 0; i < 60; i++) { try { if ((await fetch(url)).ok) break; } catch {} await new Promise(resolve => setTimeout(resolve, 100)); }
  browser = await chromium.launch({ headless: true });
  await check('mode icon stays centered, named and reachable across widths and themes', async page => {
    await createManuscript(page);
    const samples = [];
    for (const theme of ['nocturne', 'paper']) {
      await page.evaluate(theme => { const a = window.nocturneApp; a.state.settings.theme = theme; a.applySettings(); }, theme);
      for (const width of [1024, 1280, 1440, 1601, 1760, 1920]) {
        await page.setViewportSize({ width, height: 900 });
        const toolbarHeight = 76;
        await page.waitForFunction(height => document.querySelector('.toolbar').getBoundingClientRect().height === height, toolbarHeight);
        for (const mode of ['write', 'editor', 'finalization']) {
          await page.evaluate(mode => window.nocturneApp.setReviewMode(mode), mode);
          await settleModeTrigger(page);
          const sample = await page.evaluate(() => {
            const button = document.querySelector('.review-mode-trigger'), label = button.querySelector('.review-mode-trigger-label');
            const icon = button.querySelector('.review-mode-trigger-icon').getBoundingClientRect();
            const b = button.getBoundingClientRect();
            const toolbar = document.querySelector('.toolbar');
            const section = name => toolbar.querySelector(name).getBoundingClientRect();
            const tools = section('.toolbar-tools'), navigation = section('.toolbar-left'), actions = section('.toolbar-right');
            return { left: icon.left - b.left, right: b.right - icon.right, width: b.width, icon: icon.width,
              label: label.textContent, accessible: button.getAttribute('aria-label'), tooltip: button.title,
              reachable: button.contains(document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2)),
              overflow: document.documentElement.scrollWidth > innerWidth + 1, height: toolbar.getBoundingClientRect().height,
              gaps: [navigation.left - tools.right, actions.left - navigation.right] };
          });
          assert.ok(sample.label && sample.accessible.includes(sample.label) && sample.tooltip === sample.accessible, JSON.stringify(sample));
          assert.ok(sample.reachable && sample.width >= 32 && sample.icon > 0 && Math.abs(sample.left - sample.right) < 1, JSON.stringify(sample));
          assert.equal(sample.overflow, false); assert.equal(sample.height, toolbarHeight);
          assert.ok(sample.gaps.every(gap => gap > 0), JSON.stringify(sample));
          samples.push({ theme, width, mode, ...sample });
        }
      }
      await page.screenshot({ path: join(directory, `desktop-${theme}-finalization.png`) });
    }
    return samples;
  });
  await check('compact toolbar retains equal mode insets and its compact height', async page => {
    await page.evaluate(() => document.body.classList.add('compact-toolbar'));
    await page.setViewportSize({ width: 1760, height: 900 });
    await page.waitForFunction(() => document.querySelector('.toolbar').getBoundingClientRect().height === 60);
    const samples = [];
    for (const mode of ['editor', 'finalization', 'write']) {
      await page.evaluate(mode => window.nocturneApp.setReviewMode(mode), mode);
      await settleModeTrigger(page);
      const result = await page.evaluate(() => {
        const trigger = document.querySelector('.review-mode-trigger'), rect = trigger.getBoundingClientRect(), icons = trigger.querySelectorAll('i');
        return { left: icons[0].getBoundingClientRect().left - rect.left, right: rect.right - icons[0].getBoundingClientRect().right, height: document.querySelector('.toolbar').offsetHeight };
      });
      assert.ok(result.left > 0 && Math.abs(result.left - result.right) < 1, JSON.stringify(result));
      assert.equal(result.height, 60); samples.push(result);
    }
    return samples;
  });
  await check('rendered row divider stays visible through every mode fade in both themes and toolbar sizes', async page => {
    await createManuscript(page);
    await page.waitForFunction(() => getComputedStyle(document.querySelector('.app-shell')).opacity === '1');
    const samples = [];
    for (const theme of ['nocturne', 'paper']) {
      for (const compact of [false, true]) {
        await page.evaluate(({ theme, compact }) => {
          const a = window.nocturneApp; a.state.settings.theme = theme; a.applySettings();
          document.body.classList.toggle('compact-toolbar', compact);
        }, { theme, compact });
        await page.waitForFunction(height => document.querySelector('.toolbar').getBoundingClientRect().height === height, compact ? 60 : 76);
        const clip = await page.evaluate(() => {
          const toolbar = document.querySelector('.toolbar'), rect = toolbar.getBoundingClientRect(), style = getComputedStyle(toolbar);
          const inset = parseFloat(getComputedStyle(toolbar, '::before').bottom);
          return { x: Math.ceil(rect.left + parseFloat(style.paddingLeft) + 4), y: rect.bottom - inset - 1, width: 48, height: 1 };
        });
        const baseline = await page.screenshot({ clip });
        const background = await page.screenshot({ clip: { ...clip, y: clip.y - 2 } });
        assert.ok(!baseline.equals(background), `${theme}/${compact}: divider is not visibly different from the toolbar background`);
        for (const mode of ['editor', 'finalization', 'write']) {
          await page.evaluate(mode => {
            window.nocturneApp.setReviewMode(mode);
            document.querySelector('.toolbar-center').__reviewModeTransition.motion.animation.finish();
          }, mode);
          await page.waitForFunction(() => document.querySelector('.toolbar-center').__reviewModeTransition?.phase === 'in');
          await page.evaluate(() => {
            const animation = document.querySelector('.toolbar-center').__reviewModeTransition.motion.animation;
            animation.pause(); animation.currentTime = 0;
          });
          assert.equal(await page.locator('.toolbar-center').evaluate(el => Number(getComputedStyle(el).opacity)), 0);
          await page.screenshot({ path: join(directory, `divider-${theme}-${compact ? 'compact' : 'normal'}-${mode}.png`), clip: { x: 260, y: 0, width: 1180, height: 90 } });
          for (const time of [0, 110, 219]) {
            await page.evaluate(time => document.querySelector('.toolbar-center').__reviewModeTransition.motion.animation.currentTime = time, time);
            const rendered = await page.screenshot({ clip });
            assert.ok(baseline.equals(rendered), `${theme}/${compact}/${mode}/${time}: rendered divider changes during the fade`);
          }
          await page.evaluate(() => document.querySelector('.toolbar-center').__reviewModeTransition.motion.animation.finish());
          await page.waitForTimeout(350);
          samples.push({ theme, compact, mode, clip, unchangedPixels: true });
        }
      }
    }
    return samples;
  });
  await check('keyboard mode selection keeps editor identity and text, enforces readonly and restores focus', async page => {
    await createManuscript(page);
    const samples = [];
    for (const mode of ['editor', 'finalization', 'write']) {
      await page.locator('.review-mode-trigger').focus(); await page.keyboard.press('Enter');
      await page.locator(`#review-mode-menu [data-review-mode="${mode}"]`).focus(); await page.keyboard.press('Enter');
      await page.waitForTimeout(450);
      const result = await page.evaluate(() => {
        const a = window.nocturneApp, editor = a.nocturneEditor.get('primary');
        return { mode: a.state.reviewMode, same: editor === window.modeOriginalEditor, text: editor.getText(), editable: editor.isEditable, focus: document.activeElement === document.querySelector('.review-mode-trigger'), expanded: document.querySelector('.review-mode-trigger').getAttribute('aria-expanded'), hiddenInert: [...document.querySelectorAll('.toolbar-history,.toolbar-formatting')].every(el => el.inert), checked: document.querySelector('#review-mode-menu [aria-checked="true"]')?.dataset.reviewMode };
      });
      assert.equal(result.mode, mode); assert.equal(result.checked, mode); assert.equal(result.same, true);
      assert.equal(result.text, 'Рукопись для проверки режимов и сохранения текста.');
      assert.equal(result.editable, mode !== 'editor'); assert.equal(result.hiddenInert, mode === 'editor');
      assert.equal(result.focus, true); assert.equal(result.expanded, 'false'); samples.push(result);
      await page.screenshot({ path: join(directory, `desktop-${mode}.png`) });
    }
    return samples;
  });
  await check('toolbar changes layout only while invisible, with one coordinated fade and no flying copies', async page => {
    await createManuscript(page);
    await page.waitForTimeout(450);
    const samples = [];
    for (const mode of ['editor', 'finalization', 'write', 'finalization', 'editor', 'write']) {
      const sample = await page.evaluate(async mode => {
        const button = document.querySelector('#search-menu-wrap button'), a = window.nocturneApp, toolbar = document.querySelector('.toolbar-center');
        const start = button.getBoundingClientRect().left;
        const swaps = [], observer = new MutationObserver(() => swaps.push({ mode: toolbar.dataset.toolbarReviewMode, opacity: Number(getComputedStyle(toolbar).opacity) }));
        observer.observe(toolbar, { attributes: true, attributeFilter: ['data-toolbar-review-mode'] });
        a.setReviewMode(mode);
        const immediate = button.getBoundingClientRect().left, frames = [], time = performance.now();
        while (performance.now() - time < 450) {
          await new Promise(resolve => requestAnimationFrame(resolve));
          const alpha = Number(getComputedStyle(toolbar).opacity), content = document.querySelector('.review-mode-trigger-content'), label = content.querySelector('.review-mode-trigger-label');
          const ghosts = [...document.querySelectorAll('.surface-exit-ghost')].filter(el => el.getBoundingClientRect().top < 90).length;
          frames.push({ time: performance.now() - time, x: button.getBoundingClientRect().left, alpha, mode: toolbar.dataset.toolbarReviewMode, ghosts, childMotions: [...toolbar.querySelectorAll('*')].reduce((sum, el) => sum + el.getAnimations().length, 0), labelAlpha: Number(getComputedStyle(content).opacity), clipped: Math.max(0, label.getBoundingClientRect().right - content.getBoundingClientRect().right) });
        }
        observer.disconnect();
        return { start, immediate, end: button.getBoundingClientRect().left, frames, swaps, mode: toolbar.dataset.toolbarReviewMode, inert: toolbar.inert };
      }, mode);
      assert.ok(Math.abs(sample.start - sample.immediate) < 2, `${mode}: ${JSON.stringify(sample)}`);
      assert.ok(sample.swaps.length > 0 && sample.swaps.every(frame => frame.opacity < .01), `${mode}: layout changed while visible`);
      assert.ok(sample.frames.some(frame => frame.alpha > .05 && frame.alpha < .95), `${mode}: fade has no intermediate opacity`);
      assert.ok(sample.frames.every(frame => Math.min(Math.abs(frame.x - sample.start), Math.abs(frame.x - sample.end)) < 1), `${mode}: controls slide across the row`);
      assert.ok(sample.frames.every(frame => frame.ghosts === 0 && frame.childMotions === 0), `${mode}: independent child motion or overlapping copies`);
      assert.ok(sample.frames.every(frame => frame.labelAlpha < .1 || frame.clipped < 1), `${mode}: visible label gets clipped: ${JSON.stringify(sample.frames)}`);
      await page.waitForFunction(() => !document.querySelector('.toolbar-center').inert);
      const settledInert = await page.locator('.toolbar-center').evaluate(element => element.inert);
      assert.equal(sample.mode, mode); assert.equal(settledInert, false); samples.push({ mode, ...sample, settledInert });
    }
    return samples;
  }, { recordVideo: { dir: join(directory, 'motion-video'), size: { width: 1440, height: 900 } } });
  await check('rendered transition storyboard contains one soft fade without overlaps', async page => {
    await createManuscript(page); await page.waitForTimeout(450);
    const samples = [];
    for (const mode of ['editor', 'finalization', 'write']) {
      await page.evaluate(mode => {
        window.nocturneApp.setReviewMode(mode);
        for (const el of [document.querySelector('.toolbar-center'), document.querySelector('.review-mode-trigger-content')]) el.__reviewModeTransition.motion.animation.pause();
      }, mode);
      for (const time of [0, 45, 89]) {
        await page.evaluate(time => {
          for (const el of [document.querySelector('.toolbar-center'), document.querySelector('.review-mode-trigger-content')]) el.__reviewModeTransition.motion.animation.currentTime = time;
        }, time);
        await page.screenshot({ path: join(directory, `${mode}-out-${time}.png`), clip: { x: 260, y: 0, width: 1180, height: 90 } });
      }
      await page.evaluate(() => {
        for (const el of [document.querySelector('.toolbar-center'), document.querySelector('.review-mode-trigger-content')]) el.__reviewModeTransition.motion.animation.finish();
      });
      await page.waitForFunction(() => document.querySelector('.toolbar-center').__reviewModeTransition?.phase === 'in');
      await page.evaluate(() => {
        for (const el of [document.querySelector('.toolbar-center'), document.querySelector('.review-mode-trigger-content')]) el.__reviewModeTransition.motion.animation.pause();
      });
      for (const time of [0, 55, 110, 165, 219]) {
        const sample = await page.evaluate(time => {
          for (const el of [document.querySelector('.toolbar-center'), document.querySelector('.review-mode-trigger-content')]) el.__reviewModeTransition.motion.animation.currentTime = time;
          for (const animation of document.querySelector('.review-mode-trigger').getAnimations()) if (animation.transitionProperty === 'width') { animation.pause(); animation.currentTime = Math.min(180, time); }
          return { opacity: Number(getComputedStyle(document.querySelector('.toolbar-center')).opacity), mode: document.querySelector('.toolbar-center').dataset.toolbarReviewMode };
        }, time);
        await page.screenshot({ path: join(directory, `${mode}-in-${time}.png`), clip: { x: 260, y: 0, width: 1180, height: 90 } });
        samples.push({ time, ...sample });
      }
      await page.evaluate(() => {
        for (const el of [document.querySelector('.toolbar-center'), document.querySelector('.review-mode-trigger-content')]) el.__reviewModeTransition.motion.animation.finish();
        for (const animation of document.querySelector('.review-mode-trigger').getAnimations()) if (animation.transitionProperty === 'width') animation.finish();
      });
      await page.waitForTimeout(450);
    }
    return samples;
  });
  await check('rapid changes retarget without jumping and clear animation state', async page => {
    await createManuscript(page);
    const result = await page.evaluate(async () => {
      const a = window.nocturneApp, search = document.querySelector('#search-menu-wrap button'), jumps = [];
      for (const mode of ['editor', 'write', 'finalization', 'editor', 'finalization', 'write']) {
        const before = search.getBoundingClientRect().left; a.setReviewMode(mode);
        jumps.push(Math.abs(before - search.getBoundingClientRect().left));
        await new Promise(resolve => setTimeout(resolve, 70));
      }
      const slot = document.getElementById('review-toolbar-slot'), trigger = document.querySelector('.review-mode-trigger');
      const toolbar = document.querySelector('.toolbar-center');
      const end = performance.now() + 1000;
      while ((toolbar.__reviewModeTransition || trigger.querySelector('.review-mode-trigger-content').__reviewModeTransition) && performance.now() < end) {
        await new Promise(requestAnimationFrame);
      }
      return { jumps, mode: a.state.reviewMode, ghosts: document.querySelectorAll('.surface-exit-ghost').length, flipping: document.querySelectorAll('.toolbar .is-flipping').length, width: trigger.style.width, height: trigger.style.height, empty: slot.children.length === 0 && slot.offsetWidth === 0, text: a.nocturneEditor.get('primary').getText(), same: a.nocturneEditor.get('primary') === window.modeOriginalEditor, visualMode: toolbar.dataset.toolbarReviewMode, label: trigger.querySelector('.review-mode-trigger-label').textContent, inert: toolbar.inert, retained: !!toolbar.__reviewModeTransition || !!trigger.querySelector('.review-mode-trigger-content').__reviewModeTransition };
    });
    assert.ok(result.jumps.every(jump => jump < 2), JSON.stringify(result));
    assert.equal(result.mode, 'write'); assert.equal(result.ghosts, 0); assert.equal(result.flipping, 0);
    assert.equal(result.width, ''); assert.equal(result.height, ''); assert.equal(result.empty, true); assert.equal(result.same, true);
    assert.equal(result.visualMode, 'write'); assert.equal(result.label, 'Письмо'); assert.equal(result.inert, false); assert.equal(result.retained, false);
    assert.equal(result.text, 'Рукопись для проверки режимов и сохранения текста.'); return result;
  });
  await check('reduced motion applies correct modes without retained layout or ghost animations', async page => {
    const result = await page.evaluate(() => {
      const a = window.nocturneApp;
      for (const mode of ['editor', 'finalization', 'write', 'editor']) a.setReviewMode(mode);
      return { mode: a.state.reviewMode, ghosts: document.querySelectorAll('.surface-exit-ghost').length, flipping: document.querySelectorAll('.toolbar .is-flipping').length, width: document.querySelector('.review-mode-trigger').style.width, tools: document.querySelectorAll('#review-toolbar-slot button').length, format: getComputedStyle(document.querySelector('.toolbar-formatting')).display, motions: [...document.querySelectorAll('.toolbar,.toolbar *')].reduce((total, el) => total + (el.__nocturneMotions?.size || 0), 0) };
    });
    assert.equal(result.mode, 'editor'); assert.equal(result.ghosts, 0); assert.equal(result.flipping, 0); assert.equal(result.width, '');
    assert.equal(result.tools, 4); assert.equal(result.format, 'none'); assert.equal(result.motions, 0); return result;
  }, { reducedMotion: 'reduce' });
  await check('touch mode controls preserve the manuscript and mobile formatting after returning to writing', async page => {
    await createManuscript(page);
    for (const mode of ['editor', 'finalization', 'write']) {
      await page.locator('.mobile-topbar [data-action="mobile-open-actions"]').tap();
      await page.locator(`#mobile-panel [data-review-mode="${mode}"]`).tap(); await page.waitForTimeout(450);
      assert.equal(await page.evaluate(() => window.nocturneApp.state.reviewMode), mode);
      assert.equal(await page.evaluate(() => window.nocturneApp.nocturneEditor.get('primary').isEditable), mode !== 'editor');
    }
    const result = await page.evaluate(() => ({ same: window.modeOriginalEditor === window.nocturneApp.nocturneEditor.get('primary'), text: window.modeOriginalEditor.getText(), overflow: document.documentElement.scrollWidth > innerWidth + 1, panelOpen: document.getElementById('mobile-panel').classList.contains('active') }));
    assert.equal(result.same, true); assert.equal(result.overflow, false); assert.equal(result.panelOpen, false);
    assert.equal(result.text, 'Рукопись для проверки режимов и сохранения текста.');
    await page.screenshot({ path: join(directory, 'mobile-write.png') }); return result;
  }, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
} finally { await browser?.close(); killOwnedProcess(server); }
if (results.some(result => !result.passed)) process.exitCode = 1;
