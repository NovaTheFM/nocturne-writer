import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright';

const port = 5357, url = `http://localhost:${port}`;
const output = process.env.NOCTURNE_QA_DIR || 'release/qa/luna-tutorial';
await mkdir(output, { recursive: true });
const server = spawn(process.execPath, ['server.mjs'], { env: { ...process.env, PORT: String(port) }, windowsHide: true, stdio: 'ignore' });
const results = [];
let browser;

async function choose(page, locale) {
  await page.locator('#language-onboarding.active').waitFor();
  assert.equal(await page.locator('#luna-tutorial').count(), 0, 'Language choice must come first');
  await page.locator(`[data-choose-language="${locale}"]`).click();
  await page.locator('[data-confirm-language]').click();
  await page.locator('#language-onboarding').waitFor({ state: 'detached' });
  await page.locator('#luna-tutorial[data-step="welcome"]').waitFor({ timeout: 8000 });
}

async function scenario(name, mobile, action, options = {}) {
  if (process.env.NOCTURNE_TUTORIAL_DEVICE && (process.env.NOCTURNE_TUTORIAL_DEVICE === 'mobile') !== mobile) {
    results.push({ name, mobile, status: 'SKIP', reason: 'Filtered by NOCTURNE_TUTORIAL_DEVICE' }); return;
  }
  if (process.env.NOCTURNE_TUTORIAL_CASE && !process.env.NOCTURNE_TUTORIAL_CASE.split(',').some(filter => name.includes(filter.trim()))) {
    results.push({ name, mobile, status: 'SKIP', reason: 'Filtered by NOCTURNE_TUTORIAL_CASE' }); return;
  }
  const context = await browser.newContext({ viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 1000 }, isMobile: mobile, hasTouch: mobile, ...options });
  const page = await context.newPage(), errors = [];
  page.setDefaultTimeout(10_000);
  page.on('pageerror', error => errors.push(error.message));
  try {
    await action(page);
    assert.deepEqual(errors, [], 'No uncaught application errors');
    results.push({ name, mobile, status: 'PASS' });
    console.log(`PASS ${name} (${mobile ? 'mobile' : 'desktop'})`);
  } catch (error) {
    await page.screenshot({ path: `${output}/failure-${results.length}.png` }).catch(() => {});
    results.push({ name, mobile, status: 'FAIL', error: error.stack, errors });
    console.error(`FAIL ${name}: ${error.message}`);
  } finally { await context.close(); await writeFile(`${output}/results.json`, JSON.stringify(results, null, 2)); }
}

async function step(page, name) {
  await page.locator(`#luna-tutorial[data-step="${name}"]`).waitFor();
  await page.waitForFunction(() => !window.nocturneApp.lunaTutorial.changing && getComputedStyle(document.querySelector('.luna-dialog')).opacity > .99);
  await page.waitForFunction(() => !document.querySelector('.luna-companion').getAnimations().some(animation => animation.playState === 'running'));
  if (name !== 'settings-apology') await page.waitForFunction(() => !document.querySelector('body.luna-dock-surfaces [data-luna-dock="opening"], body.luna-dock-surfaces [data-luna-dock="moving"]'));
  if (name === 'create-form') await page.waitForFunction(() => {
    const form = document.getElementById('doc-form');
    return form && (!window.nocturneApp.lunaTutorial.windowDock.enabled || form.dataset.lunaDock === 'settled') && !form.getAnimations().some(animation => animation.playState === 'running');
  });
  const geometry = await page.evaluate(() => {
    const dialog = document.querySelector('.luna-dialog').getBoundingClientRect(), mascot = document.querySelector('[data-luna-mascot]').getBoundingClientRect();
    return { x: dialog.x, y: dialog.y, right: dialog.right, bottom: dialog.bottom, mascotX: mascot.x, width: innerWidth, height: innerHeight, overflow: document.documentElement.scrollWidth > innerWidth, titles: document.querySelectorAll('#luna-tutorial h1, #luna-tutorial h2, .luna-dialog-header').length };
  });
  assert.ok(geometry.x >= 20 && geometry.right <= geometry.width - 20 && geometry.y >= 0 && geometry.bottom <= geometry.height, JSON.stringify(geometry));
  assert.ok(geometry.mascotX > geometry.right, 'Luna must be to the right of her speech');
  assert.equal(geometry.overflow, false); assert.equal(geometry.titles, 0);
  return page.locator('[data-luna-target]');
}

async function reachForm(page) {
  await page.locator('[data-luna-choice="yes"]').click();
  if (await page.evaluate(() => window.nocturneApp.lunaTutorial.step === 'open-docs')) {
    await (await step(page, 'open-docs')).click();
  }
  await (await step(page, 'create')).click();
  await step(page, 'create-form');
}

async function practiceView(page) {
  await page.locator('.luna-practice-host.is-ready iframe').waitFor();
  const frame = page.frames().find(frame => frame.parentFrame() === page.mainFrame());
  assert.ok(frame, 'The isolated practice app is present');
  frame.keyboard = page.keyboard; frame.screenshot = page.screenshot.bind(page);
  return frame;
}

async function discoverFeatures(page, mobile, { stopAt, keyboardPalette = false } = {}) {
  const click = async name => (await step(page, name)).click();
  const next = async name => { await step(page, name); await page.locator('[data-luna-choice="next"]').click(); };
  const shot = async name => page.screenshot({ path: `${output}/${mobile ? 'mobile' : 'desktop'}-${name}.png` });
  await next('write'); await step(page, 'name-links');
  const previewExpected = await page.locator('.page-content-prosemirror .entity-link').count();
  if (previewExpected) await page.evaluate(() => {
    window.__characterPreviewFrames = new Promise(resolve => {
      const frames = [], until = performance.now() + 2000;
      const sample = () => {
        const element = document.querySelector('#entity-hover-card.active');
        if (element?.checkVisibility() && Number(getComputedStyle(element).opacity) > .1) {
          const coach = document.querySelector('.luna-companion').getBoundingClientRect(), card = element.getBoundingClientRect();
          frames.push({ clear: coach.right <= card.left - 8 || coach.left >= card.right + 8 || coach.bottom <= card.top - 8 || coach.top >= card.bottom + 8, coach: coach.toJSON(), card: card.toJSON() });
        }
        if (performance.now() < until) requestAnimationFrame(sample); else resolve(frames);
      }; sample();
    });
  });
  await next('name-links'); await step(page, 'name-card'); await shot('name-links');
  if (await page.locator('#entity-hover-card.active').count()) {
    const clear = await page.evaluate(() => {
      const coach = document.querySelector('.luna-companion').getBoundingClientRect(), card = document.querySelector('#entity-hover-card').getBoundingClientRect();
      return coach.right <= card.left - 8 || coach.left >= card.right + 8 || coach.bottom <= card.top - 8 || coach.top >= card.bottom + 8;
    });
    assert.equal(clear, true, 'The real character preview remains readable beside Luna');
  }
  if (previewExpected) {
    const frames = await page.evaluate(() => window.__characterPreviewFrames);
    if (!mobile) assert.ok(frames.length > 3, 'The native character preview is actually shown');
    if (mobile) assert.ok(frames.every(frame => frame.clear), `The preview appears after Luna clears it: ${JSON.stringify(frames.find(frame => !frame.clear))}`);
    else assert.ok(frames.at(-1)?.clear, 'The preview settles beside Luna after gliding right');
  }
  await next('name-card');
  if (mobile) await click('bookmarks-actions');
  await click('open-bookmarks'); await step(page, 'bookmarks'); await shot('bookmarks');
  await page.locator('[data-luna-choice="back"]').click(); await step(page, 'write');
  await next('write'); await next('name-links'); await next('name-card');
  if (mobile) await click('bookmarks-actions');
  await click('open-bookmarks'); await next('bookmarks');
  await click('more-notes');
  await step(page, 'open-notes');
  const notesCue = await page.evaluate(() => {
    const target = document.querySelector('[data-luna-target]').getBoundingClientRect();
    const ring = document.querySelector('.luna-spotlight').getBoundingClientRect();
    return { target: { x: target.x, y: target.y, right: target.right, bottom: target.bottom }, ring: { x: ring.x, y: ring.y, right: ring.right, bottom: ring.bottom }, width: innerWidth };
  });
  await page.waitForTimeout(320);
  await shot('notes-button');
  assert.ok(notesCue.ring.x <= notesCue.target.x && notesCue.ring.right >= Math.min(notesCue.width - 5, notesCue.target.right));
  assert.ok(notesCue.ring.y <= notesCue.target.y && notesCue.ring.bottom >= notesCue.target.bottom);
  await click('open-notes'); await next('notes'); await shot('notes-checklist'); await next('notes-checklist');
  await click('open-floating'); await step(page, 'floating');
  const floatingLayout = await page.evaluate(() => {
    const coach = document.querySelector('.luna-companion').getBoundingClientRect(), panel = document.querySelector('.floating-notes-modal-panel').getBoundingClientRect();
    return { clear: coach.right <= panel.left - 8 || coach.left >= panel.right + 8 || coach.bottom <= panel.top - 8 || coach.top >= panel.bottom + 8, center: (panel.left + panel.right) / 2, width: innerWidth };
  });
  assert.equal(floatingLayout.clear, true, 'Luna leaves the whole All Notes window clear');
  if (mobile) assert.ok(Math.abs(floatingLayout.center - floatingLayout.width / 2) < 2);
  else assert.ok(floatingLayout.center > floatingLayout.width / 2);
  await shot('floating'); await next('floating');
  if (mobile) await click('open-kb');
  else { await (await step(page, 'open-kb')).focus(); await page.keyboard.press('Enter'); }
  await next('kb'); await next('character-aliases'); await click('open-world-search'); await step(page, 'world-search');
  await page.locator('[data-knowledge-query]:visible').fill('A real story');
  await shot('world-search'); await next('world-search');
  if (!mobile) await click('tools-commands');
  if (keyboardPalette && !mobile) { await step(page, 'open-commands'); await page.keyboard.press('Control+k'); }
  else await click('open-commands');
  await step(page, 'commands');
  await page.locator('[data-command-palette-input]').fill('history');
  await click('command-history'); await step(page, 'history');
  if (!mobile) assert.ok(await page.locator('.history-modal').evaluate(element => Math.abs(innerWidth - element.getBoundingClientRect().right - 32) < 2));
  await shot('history'); await next('history');
  await click('open-modes'); await click('choose-editor'); await step(page, 'editor-mode');
  assert.equal(await page.locator('.page-content-prosemirror').first().getAttribute('contenteditable'), 'false');
  await next('editor-mode'); await click('open-finalization'); await click('choose-finalization');
  await step(page, 'finalization'); await shot('review'); await next('finalization');
  const zenButton = mobile || await page.evaluate(() => window.nocturneApp.state.settings.showZenButton);
  if (zenButton) {
    await click('focus-actions');
    await click('enter-focus'); await step(page, 'focus');
    assert.equal(await page.evaluate(() => window.nocturneApp.state.zenActive), true);
  } else {
    await click('focus-settings'); await click('focus-tab'); await step(page, 'focus-options');
  }
  await shot('focus');
  if (stopAt === 'focus') return;
  await next(zenButton ? 'focus' : 'focus-options');
  if (!mobile) { await click('split-actions'); await click('open-split'); await step(page, 'split'); await shot('split'); await next('split'); }
  if (mobile) await click('more-search'); else await click('open-search-menu');
  await click('open-search'); await click('choose-project-search'); await step(page, 'project-search');
  await page.locator('#global-search-query').fill('A real story');
  await page.waitForFunction(() => document.querySelector('#global-search-results')?.textContent.includes('A real story'));
  await shot('manuscript-search'); await next('project-search');
  await click(mobile ? 'more-book' : 'tools-book'); await click('open-book');
  await step(page, 'book'); assert.equal(await page.locator('[data-export-chapter]').count(), 1);
  assert.ok(await page.locator('.book-export-modal').evaluate((element, mobile) => { const r = element.getBoundingClientRect(); return mobile ? Math.abs((r.left + r.right) / 2 - innerWidth / 2) < 2 : r.left >= document.querySelector('.luna-companion').getBoundingClientRect().right + 20; }, mobile));
  await page.locator('label:has([data-export-chapter])').click();
  assert.equal(await page.locator('[data-export-chapter]').isChecked(), false);
  assert.equal(await page.locator('[data-export-selected-book]').isDisabled(), true);
  await page.locator('label:has([data-export-chapter])').click();
  assert.equal(await page.locator('[data-export-chapter]').isChecked(), true);
  await shot('book'); await next('book');
  await click(mobile ? 'more-backups' : 'tools-backups'); await click('open-backups');
  await step(page, 'backups'); await shot('backups'); await next('backups');
  await click(mobile ? 'more-trash' : 'tools-trash'); await click('open-trash');
  await step(page, 'trash'); await shot('trash'); await next('trash');
  if (mobile) await click('more-settings');
  await click('open-settings'); await step(page, 'settings');
  if (mobile) {
    await page.evaluate(async () => await window.nocturneApp.interfaceLanguage.change('en'));
    await page.waitForFunction(() => document.querySelector('#luna-tutorial-text')?.textContent.startsWith('Change your language'));
  }
  await next('settings'); await click('open-macros'); await step(page, 'macros'); await shot('macros');
  await next('macros'); await click('open-formatting'); await step(page, 'formatting'); await shot('formatting');
  await next('formatting'); await step(page, 'done');
  await page.locator('[data-luna-choice="back"]').click(); await next('formatting');
  assert.equal(await page.evaluate(() => window.nocturneApp.state.reviewMode), 'write');
  assert.equal(await page.evaluate(() => window.nocturneApp.state.zenActive), false);
  assert.equal(await page.evaluate(() => window.nocturneApp.state.workspace.mode), 'single');
  assert.deepEqual(await page.evaluate(async () => (await import('/src/core/i18n.js')).getMissingTranslations()), []);
}

try {
  for (let i = 0; i < 70; i++) { try { if ((await fetch(url)).ok) break; } catch {} await new Promise(resolve => setTimeout(resolve, 100)); }
  browser = await chromium.launch({ headless: true, channel: 'chrome', args: ['--enable-webgl', '--renderer-process-limit=1'] });
  for (const fixture of [
    { width: 1440, height: 1000, locale: 'en' },
    { width: 1180, height: 820, locale: 'ru' },
    { width: 390, height: 844, locale: 'uk', mobile: true },
    { width: 1440, height: 1000, locale: 'en', reduced: true },
  ]) await scenario(`speech bubble resizes smoothly with next and back: ${fixture.width}${fixture.reduced ? ' reduced' : ''}`, !!fixture.mobile, async page => {
    await page.goto(url); await choose(page, fixture.locale); await step(page, 'welcome');
    await page.evaluate(async () => { const a = window.nocturneApp; await a.createDoc(a.defaultFolderId(), 'Speech practice'); await a.lunaTutorial.show('write'); });
    await step(page, 'write'); await page.waitForTimeout(550);
    const capture = async (choice, label) => {
      await page.evaluate(() => {
        window.__speechFrames = [];
        const started = performance.now();
        const sample = () => {
          const d = document.querySelector('.luna-dialog'), r = d.getBoundingClientRect();
          const resize = d.__surfaceSizeTransition;
          const footer = d.querySelector('.luna-dialog-actions').getBoundingClientRect(), style = getComputedStyle(d);
          window.__speechFrames.push({ time: performance.now() - started, height: r.height, top: r.top, footerGap: r.bottom - footer.bottom, paddingBottom: parseFloat(style.paddingBottom), step: window.nocturneApp.lunaTutorial.step, target: resize?.targetHeight, resizeAge: resize ? performance.now() - resize.startedAt : null, duration: resize?.duration, inline: d.style.height, transition: style.transition });
          if (performance.now() - started < 1250) window.__speechSampler = requestAnimationFrame(sample);
        }; sample();
      });
      await page.locator(`[data-luna-choice="${choice}"]`).click();
      await page.waitForTimeout(1300);
      await page.waitForFunction(() => !window.nocturneApp.lunaTutorial.changing);
      const frames = await page.evaluate(() => window.__speechFrames);
      await writeFile(`${output}/speech-${fixture.width}-${fixture.locale}-${label}${fixture.reduced ? '-reduced' : ''}.json`, JSON.stringify(frames, null, 2));
      const start = frames[0].height, end = frames.at(-1).height, distance = Math.abs(end - start);
      assert.ok(frames.every(f => Math.abs(f.footerGap - f.paddingBottom - 1) < 2), `The buttons stay inside the bubble and follow its bottom edge: ${JSON.stringify(frames.find(f => Math.abs(f.footerGap - f.paddingBottom - 1) >= 2))}`);
      if (fixture.reduced || distance < 6) return;
      const middle = frames.filter(f => Math.abs(f.height - start) > 1 && Math.abs(f.height - end) > 1);
      assert.ok(middle.length >= 5, `The bubble interpolates its height: ${JSON.stringify({ start, end, middle: middle.length })}`);
      const jumps = frames.slice(1).map((f, i) => Math.abs(f.height - frames[i].height));
      assert.ok(Math.max(...jumps) < Math.max(5, distance * .4), `No instant size jump: ${JSON.stringify({ start, end, jump: Math.max(...jumps) })}`);
      assert.ok(frames.every(f => f.height >= Math.min(start, end) - 2 && f.height <= Math.max(start, end) + 2), 'The bubble never overshoots its natural height');
      const quarter = frames.filter(f => f.resizeAge !== null).sort((a, b) => Math.abs(a.resizeAge / a.duration - .25) - Math.abs(b.resizeAge / b.duration - .25))[0];
      assert.ok(quarter && Math.abs(quarter.height - start) / distance < .5, `The resize starts gently instead of spending most of its distance immediately: ${JSON.stringify({ start, end, quarter })}`);
    };
    await capture('next', 'next'); await step(page, 'name-links');
    await capture('next', 'next-card'); await step(page, 'name-card');
    await capture('next', 'next-short'); await step(page, fixture.mobile ? 'bookmarks-actions' : 'open-bookmarks');
    await page.evaluate(async () => { await window.nocturneApp.lunaTutorial.reviewTopic('formatting'); });
    await step(page, 'formatting'); await page.waitForTimeout(550);
    await capture('back', 'back'); await step(page, 'bookmarks');
    await capture('back', 'back-write'); await step(page, 'write');
    await page.screenshot({ path: `${output}/speech-${fixture.width}-${fixture.locale}${fixture.reduced ? '-reduced' : ''}.png` });
    await page.keyboard.press('Escape'); await page.locator('#luna-tutorial').waitFor({ state: 'detached' });
    assert.equal(await page.locator('.luna-dialog').count(), 0);
  }, { viewport: { width: fixture.width, height: fixture.height }, reducedMotion: fixture.reduced ? 'reduce' : 'no-preference' });
  for (const viewport of [{ width: 1919, height: 950 }, { width: 1440, height: 1000 }]) await scenario(`settings make room after Luna apologizes: ${viewport.width}`, false, async page => {
    await page.goto(url); await choose(page, 'en'); await step(page, 'welcome');
    await page.evaluate(async () => await window.nocturneApp.lunaTutorial.show('open-settings'));
    await (await step(page, 'open-settings')).click(); await step(page, 'settings-apology');
    assert.match(await page.locator('#luna-tutorial-text').textContent(), /sorry/i);
    assert.ok(await page.locator('#settings-overlay .settings-modal').evaluate(panel => Math.abs((panel.getBoundingClientRect().left + panel.getBoundingClientRect().right) / 2 - innerWidth / 2) < 2), 'Settings start in their ordinary centered position');
    const positions = await page.evaluate(() => new Promise(resolve => {
      const positions = [], started = performance.now(), panel = document.querySelector('#settings-overlay .settings-modal');
      const sample = () => {
        positions.push(panel.getBoundingClientRect().left);
        const guide = window.nocturneApp.lunaTutorial;
        if (guide.step === 'settings' && !guide.changing || performance.now() - started > 6000) resolve(positions);
        else requestAnimationFrame(sample);
      };
      sample();
    }));
    await step(page, 'settings');
    const layout = await page.evaluate(() => {
      const panel = document.querySelector('#settings-overlay .settings-modal').getBoundingClientRect(), coach = document.querySelector('.luna-companion').getBoundingClientRect();
      return { left: panel.left, right: panel.right, coachRight: coach.right, width: innerWidth };
    });
    assert.ok(layout.left >= layout.coachRight + 20);
    assert.ok(layout.right <= layout.width - 30);
    assert.ok(positions.some(left => left > positions[0] + 3 && left < layout.left - 3), 'Settings slide through intermediate positions');
    await page.screenshot({ path: `${output}/settings-clear-${viewport.width}.png` });
    await page.locator('[data-luna-choice="next"]').click();
    await (await step(page, 'open-macros')).click(); await step(page, 'macros');
    await page.keyboard.press('Escape'); await page.locator('#luna-tutorial').waitFor({ state: 'detached' });
    await page.waitForTimeout(600);
    await page.waitForFunction(() => !document.querySelector('#settings-overlay .settings-modal').classList.contains('is-flipping'));
    assert.ok(await page.locator('#settings-overlay .settings-modal').evaluate(panel => Math.abs((panel.getBoundingClientRect().left + panel.getBoundingClientRect().right) / 2 - innerWidth / 2) < 2), 'Leaving the tutorial returns settings to the center');
  }, { viewport });
  for (const phase of ['apology', 'moving']) await scenario(`settings make room can be skipped while ${phase}`, false, async page => {
    await page.goto(url); await choose(page, 'en'); await step(page, 'welcome');
    await page.evaluate(async () => await window.nocturneApp.lunaTutorial.show('open-settings'));
    await (await step(page, 'open-settings')).click(); await step(page, 'settings-apology');
    if (phase === 'moving') await page.waitForFunction(() => document.querySelector('#settings-overlay .settings-modal').dataset.lunaDock === 'moving');
    await page.keyboard.press('Escape'); await page.locator('#luna-tutorial').waitFor({ state: 'detached' });
    await page.waitForTimeout(600);
    await page.waitForFunction(() => !document.querySelector('#settings-overlay .settings-modal').classList.contains('is-flipping'));
    assert.equal(await page.locator('body.luna-settings-aside').count(), 0);
    assert.ok(await page.locator('#settings-overlay .settings-modal').evaluate(panel => Math.abs((panel.getBoundingClientRect().left + panel.getBoundingClientRect().right) / 2 - innerWidth / 2) < 2));
  });
  await scenario('settings make room respect reduced motion', false, async page => {
    await page.goto(url); await choose(page, 'uk'); await step(page, 'welcome');
    await page.evaluate(async () => await window.nocturneApp.lunaTutorial.show('open-settings'));
    await (await step(page, 'open-settings')).click(); await step(page, 'settings-apology');
    assert.match(await page.locator('#luna-tutorial-text').textContent(), /вибач/);
    await step(page, 'settings');
    assert.equal(await page.locator('#settings-overlay .settings-modal.is-flipping').count(), 0);
    assert.ok(await page.locator('#settings-overlay .settings-modal').evaluate(panel => panel.getBoundingClientRect().left >= document.querySelector('.luna-companion').getBoundingClientRect().right + 20));
    await page.keyboard.press('Escape'); await page.locator('#luna-tutorial').waitFor({ state: 'detached' });
  }, { reducedMotion: 'reduce' });
  await scenario('settings glide beside Luna on a narrow desktop window', false, async page => {
    await page.goto(url); await choose(page, 'en'); await step(page, 'welcome');
    await page.evaluate(async () => await window.nocturneApp.lunaTutorial.show('open-settings'));
    await (await step(page, 'open-settings')).click(); await step(page, 'settings');
    const layout = await page.evaluate(() => {
      const panel = document.querySelector('#settings-overlay .settings-modal').getBoundingClientRect(), coach = document.querySelector('.luna-companion').getBoundingClientRect();
      return { clear: coach.bottom <= panel.top - 14 || coach.top >= panel.bottom + 14 || coach.right <= panel.left - 14 || coach.left >= panel.right + 14, width: panel.width, centered: Math.abs((panel.left + panel.right) / 2 - innerWidth / 2) < 2 };
    });
    assert.equal(layout.clear, true); assert.equal(layout.centered, false); assert.ok(layout.width >= 500);
    await page.screenshot({ path: `${output}/settings-clear-narrow.png` });
    await page.keyboard.press('Escape'); await page.locator('#luna-tutorial').waitFor({ state: 'detached' });
    assert.equal(await page.locator('.luna-reserved-surface').count(), 0);
  }, { viewport: { width: 1180, height: 800 } });
  for (const viewport of [{ width: 1919, height: 950 }, { width: 1440, height: 1000 }, { width: 390, height: 844 }]) {
    const mobile = viewport.width < 768;
    await scenario(`knowledge overview leaves character cards visible: ${viewport.width}`, mobile, async page => {
      await page.goto(url); await choose(page, 'ru'); await step(page, 'welcome');
      await page.locator('[data-luna-choice="yes"]').click(); await step(page, 'create');
      await page.evaluate(async () => {
        const app = window.nocturneApp;
        if (app.isMobileLayout()) { app.state.mobile.kbTab = 'characters'; app.switchMobileTab('lore'); }
        else app.openKb('characters');
        await app.lunaTutorial.show('kb');
      });
      await step(page, 'kb');
      const card = page.locator(mobile ? '#mobile-tab-surface.active .mobile-kb-list > .empty-card' : '#kb-modal.active .kb-section.active .character-grid > .empty-card').first();
      await card.waitFor();
      const geometry = await page.evaluate(selector => {
        const c = document.querySelector('.luna-companion').getBoundingClientRect(), content = document.querySelector(selector).getBoundingClientRect();
        return { coach: { x: c.x, y: c.y, right: c.right, bottom: c.bottom }, content: { x: content.x, y: content.y, right: content.right, bottom: content.bottom }, height: innerHeight };
      }, mobile ? '#mobile-tab-surface.active .mobile-kb-list > .empty-card' : '#kb-modal.active .kb-section.active .character-grid > .empty-card');
      assert.ok(geometry.coach.y >= geometry.content.bottom + 20 || geometry.coach.bottom <= geometry.content.y - 20 || geometry.coach.x >= geometry.content.right + 20 || geometry.coach.right <= geometry.content.x - 20, `Luna must leave the character card clear: ${JSON.stringify(geometry)}`);
      assert.ok(geometry.coach.bottom <= geometry.height - 12);
      await page.screenshot({ path: `${output}/knowledge-clear-${viewport.width}.png` });
      await page.locator('[data-luna-choice="next"]').click(); await step(page, 'character-aliases');
      await page.locator('[data-luna-choice="next"]').click(); await step(page, 'open-world-search');
      const stillClear = mobile || await page.evaluate(selector => {
        const c = document.querySelector('.luna-companion').getBoundingClientRect(), content = document.querySelector(selector).getBoundingClientRect();
        return c.bottom <= content.top - 16 || c.top >= content.bottom + 16 || c.right <= content.left - 16 || c.left >= content.right + 16;
      }, mobile ? '#mobile-tab-surface.active .mobile-kb-list > .empty-card' : '#kb-modal.active .kb-section.active .character-grid > .empty-card');
      assert.ok(stillClear, 'The following action keeps the character card clear');
      if (!mobile) {
        const clipped = await page.locator('#kb-modal .kb-sidebar :is(.settings-tab, .kb-exit, .kb-sidebar-dump-btn)').evaluateAll(buttons =>
          buttons.filter(button => button.clientHeight && (button.scrollWidth > button.clientWidth + 1 || button.scrollHeight > button.clientHeight + 1)).map(button => button.textContent.trim()));
        assert.deepEqual(clipped, [], 'Tutorial library buttons must contain their labels');
        const overlaps = await page.locator('#kb-modal .kb-nav-row .settings-tab').evaluateAll(buttons => buttons.flatMap(button => {
          const badge = button.querySelector('.kb-total, kbd');
          if (!badge || !button.clientWidth) return [];
          const text = [...button.childNodes].find(node => node.nodeType === Node.TEXT_NODE && node.textContent.trim());
          if (!text) return [];
          const range = document.createRange();
          range.selectNodeContents(text);
          return range.getBoundingClientRect().right > badge.getBoundingClientRect().left ? [text.textContent.trim()] : [];
        }));
        assert.deepEqual(overlaps, [], 'Chapter counts and shortcut labels must not cover navigation text');
        await page.screenshot({ path: `${output}/knowledge-search-${viewport.width}.png` });
      }
      await page.keyboard.press('Escape'); await page.locator('#luna-tutorial').waitFor({ state: 'detached' });
      assert.equal(await page.evaluate(() => window.nocturneApp.state.lore.characters.length), 0);
    }, { viewport });
  }
  for (const mobile of [false, true]) await scenario('quick refusal works during the welcome animation', mobile, async page => {
    await page.addInitScript(() => {
      const observer = new MutationObserver(() => {
        const button = document.querySelector('[data-luna-choice="no"]');
        if (!button || !window.nocturneApp?.lunaTutorial?.active) return;
        window.__quickRefusal = { changing: window.nocturneApp.lunaTutorial.changing };
        observer.disconnect(); button.click();
      });
      observer.observe(document, { childList: true, subtree: true });
    });
    await page.goto(url); await page.locator('#language-onboarding.active').waitFor();
    await page.locator('[data-choose-language="en"]').click(); await page.locator('[data-confirm-language]').click();
    await page.waitForFunction(() => window.nocturneApp?.startupInteractionReady);
    assert.equal(await page.evaluate(() => window.__quickRefusal.changing), true);
    assert.equal(await page.locator('#luna-tutorial').count(), 0);
    assert.equal(await page.evaluate(async () => (await window.nocturneApp.db.get('settings', 'luna-tutorial')).status), 'skipped');
  });
  for (const fixture of [
    { width: 1440, height: 1000 }, { width: 1920, height: 1080 },
    { width: 1280, height: 720 }, { width: 390, height: 844, mobile: true },
    { width: 1440, height: 1000, reduced: true },
  ]) await scenario(`creation form appears then glides beside Luna: ${fixture.width}x${fixture.height}${fixture.reduced ? ' reduced' : ''}`, !!fixture.mobile, async page => {
    await page.goto(url); await choose(page, 'en'); await page.locator('[data-luna-choice="yes"]').click();
    if (await page.evaluate(() => window.nocturneApp.lunaTutorial.step === 'open-docs')) await (await step(page, 'open-docs')).click();
    const target = await step(page, 'create');
    await page.evaluate(() => {
      window.__creationFrames = [];
      const until = performance.now() + 12000;
      let settledFrames = 0;
      const sample = () => {
        const companion = document.querySelector('.luna-companion');
        if (!companion) return;
        const coach = companion.getBoundingClientRect();
        const overlay = document.getElementById('form-overlay'), form = document.getElementById('doc-form');
        const f = form?.getBoundingClientRect();
        window.__creationFrames.push({ active: overlay.classList.contains('active'), phase: form?.dataset.lunaDock, x: coach.x, y: coach.y, right: coach.right, bottom: coach.bottom, form: f ? { x: f.x, y: f.y, right: f.right, bottom: f.bottom } : null });
        settledFrames = overlay.classList.contains('active') && form?.dataset.lunaDock === 'settled' ? settledFrames + 1 : 0;
        if (performance.now() < until && settledFrames < 3) requestAnimationFrame(sample);
      };
      sample();
    });
    if (fixture.width === 1920) { await target.focus(); await page.keyboard.press('Enter'); } else await target.click();
    await page.locator('#form-overlay.active #doc-form').waitFor(); await step(page, 'create-form');
    await page.waitForTimeout(400);
    const state = await page.evaluate(() => {
      const form = document.querySelector('#doc-form').getBoundingClientRect();
      return { form: { x: form.x, y: form.y, right: form.right, bottom: form.bottom }, width: innerWidth, height: innerHeight, frames: window.__creationFrames };
    });
    await writeFile(`${output}/creation-frames-${fixture.width}-${fixture.height}${fixture.reduced ? '-reduced' : ''}.json`, JSON.stringify(state));
    if (fixture.mobile) assert.ok(Math.abs((state.form.x + state.form.right) / 2 - state.width / 2) < 2, 'The mobile document form keeps its horizontal center');
    else assert.ok(await page.locator('#doc-form').evaluate(form => form.getBoundingClientRect().left >= document.querySelector('.luna-companion').getBoundingClientRect().right + 20), 'The desktop form settles beside Luna');
    if (fixture.mobile) assert.ok(await page.locator('#doc-form button[type="submit"]').evaluate(button => button.getBoundingClientRect().bottom <= button.closest('form').getBoundingClientRect().bottom - 4), 'The mobile form shows Create without unnecessary scrolling');
    if (fixture.height >= 900) assert.ok(Math.abs((state.form.y + state.form.bottom) / 2 - state.height / 2) < 2, 'A normal desktop form keeps its vertical center');
    const opened = state.frames.find(sample => sample.active);
    assert.ok(opened?.form, 'Opening the real native form was observed');
    if (fixture.mobile) assert.ok(opened.right <= opened.form.x - 8 || opened.x >= opened.form.right + 8 || opened.bottom <= opened.form.y - 8 || opened.y >= opened.form.bottom + 8, `Luna must clear the mobile form before it opens: ${JSON.stringify(opened)}`);
    else {
      assert.ok(Math.abs((opened.form.x + opened.form.right) / 2 - state.width / 2) < 2, 'The desktop form first appears centered');
      if (!fixture.reduced) assert.ok(state.frames.filter(sample => sample.phase === 'moving' && sample.form.x > opened.form.x + 4 && sample.form.x < state.form.x - 4).length > 2, 'The visible form glides right after opening');
    }
    await page.locator('#doc-form input[name="title"]').fill('Centered without losing input');
    await page.screenshot({ path: `${output}/centered-form-${fixture.width}-${fixture.height}${fixture.reduced ? '-reduced' : ''}.png` });
    await page.locator('#doc-form [data-close-form]').click(); await step(page, 'create');
    await (await step(page, 'create')).click(); await page.locator('#form-overlay.active #doc-form').waitFor(); await step(page, 'create-form');
    await page.locator('#doc-form input[name="title"]').fill('Second opening survives skip');
    await page.keyboard.press('Escape'); await page.locator('#luna-tutorial').waitFor({ state: 'detached' });
    assert.equal(await page.locator('#doc-form input[name="title"]').inputValue(), 'Second opening survives skip');
    await page.locator('#doc-form button[type="submit"]').click(); await page.waitForFunction(() => window.nocturneApp.state.docs.length === 1);
  }, { viewport: { width: fixture.width, height: fixture.height }, reducedMotion: fixture.reduced ? 'reduce' : 'no-preference' });
  for (const mobile of [false, true]) for (const motion of ['normal', 'reduced', ...(mobile ? ['application'] : [])]) {
    await scenario(`spotlight motion remains aligned and usable: ${motion}`, mobile, async page => {
      await page.goto(url); await choose(page, 'en'); await step(page, 'welcome');
      const speech = await page.evaluate(async () => {
        void window.nocturneApp.lunaTutorial.show('welcome', false);
        const samples = [];
        for (let index = 0; index < 12; index++) {
          await new Promise(resolve => requestAnimationFrame(resolve));
          const values = [...document.querySelectorAll('.luna-letter')].map(node => Number(getComputedStyle(node).opacity));
          samples.push({ count: values.length, min: Math.min(...values), max: Math.max(...values) });
        }
        return samples;
      });
      assert.ok(speech.every(sample => sample.count > 10));
      if (motion === 'normal') assert.ok(speech.some(sample => sample.max - sample.min > .2), 'Text gently reveals one letter after another');
      await page.evaluate(reduce => { window.nocturneApp.state.settings.reduceMobileAnimations = reduce; }, motion === 'application');
      if (!mobile) await page.evaluate(() => { document.body.classList.add('theme-paper'); });
      await page.locator('[data-luna-choice="yes"]').click();
      if (await page.evaluate(() => window.nocturneApp.lunaTutorial.step === 'open-docs')) await (await step(page, 'open-docs')).click();
      await step(page, 'create');
      await page.waitForFunction(() => {
        const spot = document.querySelector('.luna-spotlight');
        return spot.dataset.kind === 'action' && Number(getComputedStyle(spot).opacity) > .99;
      });
      const createTarget = page.locator('[data-luna-target]');
      await page.evaluate(() => {
        window.__spotlightFrames = [];
        const until = performance.now() + 12000;
        let settledFrames = 0;
        const sample = () => {
          const ring = document.querySelector('.luna-spotlight'), hole = document.querySelector('.luna-cutout');
          const r = ring.getBoundingClientRect(), d = document.querySelector('.luna-dialog');
          window.__spotlightFrames.push({ x: r.x, y: r.y, width: r.width, height: r.height, opacity: Number(getComputedStyle(ring).opacity), holeOpacity: Number(getComputedStyle(hole).opacity), hole: ['x', 'y', 'width', 'height'].map(key => Number(hole.getAttribute(key))), shellOpacity: Number(getComputedStyle(d).opacity), tailVisible: document.querySelector('.luna-dialog-tail').checkVisibility() });
          const tour = window.nocturneApp.lunaTutorial, form = document.getElementById('doc-form');
          settledFrames = ring.dataset.kind === 'panel' && !tour.changing && Number(getComputedStyle(ring).opacity) > .99 && (!tour.windowDock.enabled || form?.dataset.lunaDock === 'settled') ? settledFrames + 1 : 0;
          if (performance.now() < until && settledFrames < 3) requestAnimationFrame(sample);
        };
        sample();
      });
      await createTarget.click(); await step(page, 'create-form');
      await page.locator('#doc-form input[name="title"]').fill('Motion preserves this title');
      await page.waitForTimeout(850);
      const state = await page.evaluate(() => {
        const spot = document.querySelector('.luna-spotlight'), hole = document.querySelector('.luna-cutout');
        const ring = spot.getBoundingClientRect(), target = document.querySelector('[data-luna-target]').getBoundingClientRect();
        return { kind: spot.dataset.kind, ring: { x: ring.x, y: ring.y, width: ring.width, height: ring.height }, target: { x: target.x, y: target.y, right: target.right, bottom: target.bottom }, hole: ['x', 'y', 'width', 'height'].map(key => Number(hole.getAttribute(key))), samples: window.__spotlightFrames, animations: document.querySelector('#luna-tutorial').getAnimations({ subtree: true }).filter(a => a.playState === 'running' && a.animationName !== 'luna-letter-in').length, reduced: document.querySelector('#luna-tutorial').classList.contains('luna-reduced'), pointerEvents: getComputedStyle(spot).pointerEvents, width: innerWidth, height: innerHeight };
      });
      await writeFile(`${output}/${mobile ? 'mobile' : 'desktop'}-spotlight-${motion}-frames.json`, JSON.stringify(state));
      assert.equal(state.kind, 'panel');
      assert.equal(state.pointerEvents, 'none');
      assert.ok(state.samples.length > 3);
      for (const sample of state.samples) {
        for (const [index, key] of ['x', 'y', 'width', 'height'].entries()) assert.ok(Math.abs(sample[key] - sample.hole[index]) < 1, `Mask and ring diverged: ${JSON.stringify(sample)}`);
        assert.ok(Math.abs(sample.opacity - sample.holeOpacity) < .01, 'The mask and border fade together');
        assert.equal(sample.shellOpacity, 1, 'The speech surface stays present between messages');
        assert.equal(sample.tailVisible, true, 'The speech tail remains visible during resizing');
      }
      assert.ok(Math.abs(state.ring.x - Math.max(5, state.target.x - 6)) < 2);
      assert.ok(Math.abs(state.ring.y - Math.max(5, state.target.y - 6)) < 2);
      assert.ok(state.ring.x + state.ring.width <= state.width && state.ring.y + state.ring.height <= state.height);
      assert.equal(state.animations, 0, 'The guide settles instead of pulsing forever');
      assert.equal(state.reduced, motion !== 'normal');
      if (motion === 'normal') {
        assert.ok(state.samples.some(sample => sample.opacity > .15 && sample.opacity < .85), 'The highlight fades through intermediate opacity');
        const fromWidth = state.samples[0].width, toWidth = state.ring.width;
        assert.ok(state.samples.filter(sample => sample.opacity > .1).every(sample => Math.abs(sample.width - fromWidth) < 12 || Math.abs(sample.width - toWidth) < 25), 'The highlight fades at its targets instead of travelling across the screen');
      }
      await page.screenshot({ path: `${output}/${mobile ? 'mobile' : 'desktop'}-spotlight-${motion}.png` });
      await page.keyboard.press('Escape'); await page.locator('#luna-tutorial').waitFor({ state: 'detached' });
      assert.equal(await page.locator('#doc-form input[name="title"]').inputValue(), 'Motion preserves this title');
      assert.equal(await page.locator('[data-luna-target]').count(), 0);
    }, { reducedMotion: motion === 'reduced' ? 'reduce' : 'no-preference' });
  }
  for (const mobile of [false, true]) await scenario('spotlight motion can be interrupted without stale overlays', mobile, async page => {
    await page.goto(url); await choose(page, 'en'); await page.locator('[data-luna-choice="yes"]').click();
    if (await page.evaluate(() => window.nocturneApp.lunaTutorial.step === 'open-docs')) await (await step(page, 'open-docs')).click();
    await (await step(page, 'create')).click();
    await page.waitForFunction(() => window.nocturneApp.lunaTutorial.changing);
    await page.keyboard.press('Escape'); await page.locator('#luna-tutorial').waitFor({ state: 'detached' });
    assert.equal(await page.locator('[data-luna-target], .luna-tutorial-active, .luna-form-preview').count(), 0);
    await page.locator('#doc-form input[name="title"]').fill('Continue after skipping');
    await page.locator('#doc-form button[type="submit"]').click();
    await page.waitForFunction(() => window.nocturneApp.nocturneEditor?.get('primary'));
    await page.locator('.page-content-prosemirror').first().fill('Typing still works.');
    assert.match(await page.locator('.page-content-prosemirror').first().textContent(), /Typing still works\./);
  });
  for (const mobile of [false, true]) for (const locale of ['ru', 'uk', 'en']) {
    await scenario(`localized greeting and persistent No: ${locale}`, mobile, async page => {
      await page.goto(url); await choose(page, locale);
      const title = await page.locator('#luna-tutorial-text').textContent();
      assert.match(title, { ru: /Я Луна/, uk: /Я Луна/, en: /I’m Luna/ }[locale]);
      assert.equal(await page.locator('[data-luna-mascot]').count(), 1);
      assert.equal(await page.locator('[data-luna-choice="yes"]').count(), 1);
      assert.equal((await page.locator('[data-luna-choice="yes"]').textContent()).trim(), { ru: 'Да', uk: 'Так', en: 'Yes' }[locale]);
      assert.equal((await page.locator('[data-luna-choice="no"]').textContent()).trim(), { ru: 'Нет', uk: 'Ні', en: 'No' }[locale]);
      await step(page, 'welcome');
      await page.waitForFunction(() => getComputedStyle(document.querySelector('.luna-mascot canvas')).opacity === '1');
      await page.locator('.luna-dialog').focus();
      await page.keyboard.press('Shift+Tab');
      assert.equal(await page.evaluate(() => document.activeElement.matches('.luna-mascot canvas')), true, 'Reverse Tab reaches the interactive model');
      await page.keyboard.press('Tab');
      assert.equal(await page.evaluate(() => document.activeElement.dataset.lunaChoice), 'no', 'Tab wraps from the model to the first choice');
      await page.keyboard.press('Tab');
      assert.equal(await page.evaluate(() => document.activeElement.dataset.lunaChoice), 'yes');
      await page.keyboard.press('Tab');
      assert.equal(await page.evaluate(() => document.activeElement.matches('.luna-mascot canvas')), true);
      await page.screenshot({ path: `${output}/${mobile ? 'mobile' : 'desktop'}-${locale}-welcome.png` });
      await page.locator('[data-luna-choice="no"]').click();
      await page.locator('#luna-tutorial').waitFor({ state: 'detached' });
      assert.equal(await page.evaluate(async () => (await window.nocturneApp.db.get('settings', 'luna-tutorial')).status), 'skipped');
      assert.equal(await page.evaluate(() => window.nocturneApp.state.docs.length), 0, 'Declining must not create manuscripts');
      await page.reload(); await page.waitForFunction(() => window.nocturneApp?.startupInteractionReady);
      assert.equal(await page.locator('#luna-tutorial, #language-onboarding').count(), 0);
    });
  }
  for (const mobile of [false, true]) {
    await scenario('complete tour uses real controls and preserves written text', mobile, async page => {
      await page.goto(url); await choose(page, mobile ? 'uk' : 'en');
      await reachForm(page);
      await page.locator('#doc-form input[name="title"]').fill('My story — Моя історія');
      await page.locator('#doc-form button[type="submit"]').click();
      await step(page, 'write');
      const editor = page.locator('.page-content-prosemirror').first();
      await editor.press('Control+Home'); await page.keyboard.type('A real story.');
      await page.evaluate(() => {
        const a = window.nocturneApp;
        window.__tutorialEditor = a.nocturneEditor.get('primary');
        window.__tutorialJson = window.__tutorialEditor.getJSON();
      });
      await page.screenshot({ path: `${output}/${mobile ? 'mobile' : 'desktop'}-writing.png` });
      await discoverFeatures(page, mobile);
      assert.equal(await page.evaluate(() => window.nocturneApp.nocturneEditor.get('primary') === window.__tutorialEditor), true, 'Tour must retain the live editor');
      assert.deepEqual(await page.evaluate(() => window.__tutorialEditor.getJSON()), await page.evaluate(() => window.__tutorialJson));
      await page.evaluate(() => window.__tutorialEditor.commands.undo());
      assert.notDeepEqual(await page.evaluate(() => window.__tutorialEditor.getJSON()), await page.evaluate(() => window.__tutorialJson), 'Undo must survive every preview');
      await page.evaluate(() => window.__tutorialEditor.commands.redo());
      assert.deepEqual(await page.evaluate(() => window.__tutorialEditor.getJSON()), await page.evaluate(() => window.__tutorialJson));
      await step(page, 'done');
      assert.equal(await page.locator('[data-luna-choice="skip"]').count(), 1);
      await page.locator('[data-luna-choice="done"]').click();
      await page.locator('#luna-tutorial').waitFor({ state: 'detached' });
      await page.waitForFunction(() => window.nocturneApp.startupInteractionReady);
      if (!mobile) {
        await page.evaluate(async () => await window.nocturneApp.showHistory());
        await page.waitForTimeout(350);
        assert.ok(await page.locator('.history-modal').evaluate(element => Math.abs(innerWidth - element.getBoundingClientRect().right - 32) < 2), 'History keeps its right-hand position outside the tour');
        await page.evaluate(() => document.getElementById('form-overlay').classList.remove('active'));
      }
      assert.equal(await page.evaluate(async () => (await window.nocturneApp.db.get('settings', 'luna-tutorial')).status), 'completed');
      assert.equal(await page.evaluate(() => window.nocturneApp.state.docs.length), 1);
      assert.match(await editor.textContent(), /A real story\./);
      await page.evaluate(async () => { await window.nocturneApp.flushOpenDocuments(); });
      const before = await page.evaluate(async () => await window.nocturneApp.db.getAllRaw('docs'));
      const dumped = await page.evaluate(async () => {
        const a = window.nocturneApp, dump = await a.buildNocturneDump();
        window.__tutorialDump = dump;
        return JSON.stringify(dump).includes('"id":"luna-tutorial"');
      });
      assert.equal(dumped, false, 'Tutorial state is local and must not travel with manuscripts');
      await page.evaluate(async () => {
        const a = window.nocturneApp;
        window.__tutorialPreference = await a.db.getRaw('settings', 'luna-tutorial');
        window.__tutorialDump.payload.settingsRecords.push({ id: 'luna-tutorial', version: 1, status: 'skipped', updatedAt: 1 });
        await a.persistImportedProject(window.__tutorialDump.payload);
      });
      assert.deepEqual(await page.evaluate(async () => await window.nocturneApp.db.getRaw('settings', 'luna-tutorial')), await page.evaluate(() => window.__tutorialPreference), 'Replacing a project must preserve this device’s tutorial preference');
      assert.deepEqual(await page.evaluate(async () => await window.nocturneApp.db.getAllRaw('docs')), before);
      await page.reload(); await page.waitForFunction(() => window.nocturneApp?.startupInteractionReady);
      assert.equal(await page.locator('#luna-tutorial').count(), 0);
      assert.deepEqual(await page.evaluate(async () => await window.nocturneApp.db.getAllRaw('docs')), before, 'Reload must preserve the document exactly');
      await page.evaluate(() => { const a = window.nocturneApp; if (a.isMobileLayout()) a.openMobilePanel('settings', 'more', { settingsTab: 'misc' }); else a.openSettingsTab('misc'); });
      await page.locator('[data-action="start-tutorial"]:visible').click();
      const practice = await practiceView(page);
      await step(practice, 'welcome');
      await page.keyboard.press('Tab');
      assert.equal(await practice.evaluate(() => document.activeElement.closest('#luna-tutorial') !== null), true);
      await page.keyboard.press('Escape');
      await page.locator('iframe[data-luna-practice]').waitFor({ state: 'detached' });
      assert.deepEqual(await page.evaluate(async () => await window.nocturneApp.db.getAllRaw('docs')), before, 'Replaying and skipping must preserve manuscripts');
    });
    await scenario('skip keeps an unfinished form and restores modal focus', mobile, async page => {
      await page.goto(url); await choose(page, 'ru'); await reachForm(page);
      await page.locator('#doc-form input[name="title"]').fill('Не потерять введённое');
      await page.screenshot({ path: `${output}/${mobile ? 'mobile' : 'desktop'}-form.png` });
      await page.locator('[data-luna-choice="skip"]').click();
      await page.locator('#luna-tutorial').waitFor({ state: 'detached' });
      assert.equal(await page.locator('#doc-form input[name="title"]').inputValue(), 'Не потерять введённое');
      assert.equal(await page.evaluate(() => document.activeElement?.closest('#doc-form') !== null), true);
      assert.equal(await page.evaluate(() => window.nocturneApp.state.docs.length), 0);
      assert.equal(await page.locator('[data-luna-target]').count(), 0);
      await page.locator('#doc-form button[type="submit"]').click();
      await page.waitForFunction(() => window.nocturneApp.state.docs.length === 1);
    }, { reducedMotion: mobile ? 'reduce' : 'no-preference' });
  }
  for (const mobile of [false, true]) await scenario('skip restores the original mode and hidden focus controls stay reachable', mobile, async page => {
    await page.goto(url); await choose(page, 'en');
    await page.locator('[data-luna-choice="no"]').click();
    await page.waitForFunction(() => window.nocturneApp.startupInteractionReady);
    const before = await page.evaluate(async mobile => {
      const a = window.nocturneApp;
      await a.createDoc(a.defaultFolderId(), 'Existing chapter', '');
      a.nocturneEditor.get('primary').commands.setContent('<p>A real story.</p>');
      await a.flushOpenDocuments();
      a.state.settings.showZenButton = false; a.applySettings();
      a.setReviewMode('finalization'); await a.toggleZen(mobile);
      a.openSettingsTab('misc');
      return await a.db.getAllRaw('docs');
    }, mobile);
    await page.locator('[data-action="start-tutorial"]:visible').click();
    const practice = await practiceView(page);
    await step(practice, 'welcome'); await practice.locator('[data-luna-choice="yes"]').click();
    await discoverFeatures(practice, mobile, { stopAt: 'focus', keyboardPalette: true });
    await page.keyboard.press('Escape'); await page.locator('iframe[data-luna-practice]').waitFor({ state: 'detached' });
    assert.equal(await page.evaluate(() => window.nocturneApp.state.reviewMode), 'finalization');
    assert.equal(await page.evaluate(() => !!window.nocturneApp.state.zenActive), mobile);
    assert.equal(await page.evaluate(() => window.nocturneApp.state.settings.showZenButton), false);
    assert.deepEqual(await page.evaluate(async () => await window.nocturneApp.db.getAllRaw('docs')), before);
  }, { reducedMotion: 'reduce' });
  for (const mobile of [false, true]) await scenario('complete tour in isolated practice preserves every author store and editor', mobile, async page => {
    await page.goto(url); await choose(page, 'en'); await page.locator('[data-luna-choice="no"]').click();
    await page.waitForFunction(() => window.nocturneApp.startupInteractionReady);
    const before = await page.evaluate(async () => {
      const a = window.nocturneApp;
      await a.createDoc(a.defaultFolderId(), 'Private original');
      a.nocturneEditor.get('primary').commands.setContent('<p>This is the author’s original work.</p>'); await a.flushOpenDocuments();
      await a.databaseSync.work; await a.history.work;
      window.__originalEditor = a.nocturneEditor.get('primary');
      const { DATABASE_STORES } = await import('/src/core/db.js');
      window.__rawAuthorStores = async () => Object.fromEntries(await Promise.all(DATABASE_STORES.map(async store => [store, (await a.db.getAllRaw(store)).filter(record => store !== 'settings' || record.id !== 'luna-tutorial')])));
      return window.__rawAuthorStores();
    });
    await page.evaluate(() => { void window.nocturneApp.lunaTutorial.start(); });
    const practice = await practiceView(page);
    await step(practice, 'welcome'); await practice.locator('[data-luna-choice="yes"]').click(); await step(practice, 'write');
    await practice.evaluate(() => { window.nocturneApp.nocturneEditor.get('primary').commands.insertContent('<p>A real story.</p>'); });
    await discoverFeatures(practice, mobile);
    await practice.locator('[data-luna-choice="done"]').click();
    await page.locator('iframe[data-luna-practice]').waitFor({ state: 'detached' });
    assert.deepEqual(await page.evaluate(() => window.__rawAuthorStores()), before);
    assert.ok(await page.evaluate(() => window.nocturneApp.nocturneEditor.get('primary') === window.__originalEditor && !window.__originalEditor.isDestroyed));
  });
  await scenario('existing profile, resizing, locale changes and Android Back leave manuscripts intact', false, async page => {
    await page.goto(url); await choose(page, 'ru');
    await page.locator('[data-luna-choice="no"]').click();
    await page.waitForFunction(() => window.nocturneApp.startupInteractionReady);
    await page.evaluate(async () => {
      const a = window.nocturneApp;
      await a.createDoc(a.defaultFolderId(), 'Авторский документ', '');
      a.nocturneEditor.get('primary').commands.setContent('<p>Existing manuscript. Авторский текст.</p>');
      await a.flushOpenDocuments();
      window.__existingRows = await a.db.getAllRaw('docs');
      await a.db.delete('settings', 'luna-tutorial');
    });
    const before = await page.evaluate(() => window.__existingRows);
    await page.reload(); const practice = await practiceView(page); await step(practice, 'welcome');
    assert.equal(await page.locator('#language-onboarding').count(), 0);
    await page.setViewportSize({ width: 390, height: 844 });
    await step(practice, 'welcome');
    await practice.locator('[data-luna-choice="yes"]').click(); await step(practice, 'write');
    assert.equal(await practice.evaluate(() => window.nocturneApp.getFocusedDoc().id), 'luna-practice-document');
    for (const name of ['write', 'name-links', 'name-card']) { await step(practice, name); await practice.locator('[data-luna-choice="next"]').click(); }
    await (await step(practice, 'bookmarks-actions')).click();
    await (await step(practice, 'open-bookmarks')).click(); await step(practice, 'bookmarks');
    await practice.locator('[data-luna-choice="next"]').click();
    await (await step(practice, 'more-notes')).click();
    await (await step(practice, 'open-notes')).click(); await step(practice, 'notes');
    await page.setViewportSize({ width: 1280, height: 900 }); await step(practice, 'notes');
    await practice.locator('[data-luna-choice="next"]').click(); await step(practice, 'notes-checklist');
    await practice.locator('[data-luna-choice="next"]').click();
    await (await step(practice, 'open-floating')).click(); await step(practice, 'floating');
    await practice.locator('[data-luna-choice="next"]').click();
    await (await step(practice, 'open-kb')).click(); await step(practice, 'kb');
    await page.setViewportSize({ width: 390, height: 844 }); await step(practice, 'world-search');
    await practice.evaluate(async () => await window.nocturneApp.interfaceLanguage.change('en'));
    await practice.waitForFunction(() => document.querySelector('#luna-tutorial-text')?.textContent.startsWith('Find characters'));
    await step(practice, 'world-search');
    await page.evaluate(() => window.nocturneApp.closeTopMobileOverlay());
    await page.locator('iframe[data-luna-practice]').waitFor({ state: 'detached' });
    assert.deepEqual(await page.evaluate(async () => await window.nocturneApp.db.getAllRaw('docs')), before);
    assert.equal(await page.locator('.luna-tutorial-active').count(), 0);
  });
  await scenario('preference write failure exits safely and offers the tutorial again', true, async page => {
    await page.goto(url); await choose(page, 'en');
    await page.evaluate(() => {
      const db = window.nocturneApp.db, put = db.put.bind(db);
      db.put = (store, record, ...args) => record.id === 'luna-tutorial' ? Promise.reject(new Error('Simulated quota failure')) : put(store, record, ...args);
    });
    await page.locator('[data-luna-choice="no"]').click();
    await page.locator('#luna-tutorial').waitFor({ state: 'detached' });
    await page.waitForFunction(() => window.nocturneApp.startupInteractionReady);
    assert.equal(await page.evaluate(async () => !!await window.nocturneApp.db.get('settings', 'luna-tutorial')), false);
    assert.equal(await page.evaluate(() => document.getElementById('app').inert), false);
    await page.reload(); await step(page, 'welcome');
    await page.keyboard.press('Escape');
    await page.locator('#luna-tutorial').waitFor({ state: 'detached' });
  }, { reducedMotion: 'reduce' });
} finally {
  await browser?.close(); server.kill();
  await writeFile(`${output}/results.json`, JSON.stringify({ results }, null, 2));
}
if (results.some(result => result.status === 'FAIL')) process.exitCode = 1;
