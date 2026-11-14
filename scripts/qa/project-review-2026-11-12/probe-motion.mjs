import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';

const output = process.env.NOCTURNE_AUDIT_OUTPUT || 'reports/audit-2026-11-12/motion-evidence';
await mkdir(output, { recursive: true });
const port = 5374, url = `http://localhost:${port}`;
const server = spawn(process.execPath, ['server.mjs'], { env: { ...process.env, PORT: String(port) }, windowsHide: true, stdio: 'ignore' });
let browser;
const observations = [];
try {
  for (let n = 0; n < 100; n++) { try { if ((await fetch(url)).ok) break; } catch {} await new Promise(resolve => setTimeout(resolve, 100)); }
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  for (const width of [1440, 390]) {
    const context = await browser.newContext({ viewport: { width, height: 1000 }, isMobile: width < 900, hasTouch: width < 900 });
    const page = await context.newPage();
    await page.goto(url); await page.locator('[data-choose-language="ru"]').click(); await page.locator('[data-confirm-language]').click();
    await page.locator('#luna-tutorial[data-step="welcome"]').waitFor();
    await page.evaluate(async () => { const a = window.nocturneApp; await a.createDoc(a.defaultFolderId(), 'Проверка движения'); await a.lunaTutorial.show('write'); });
    const frames = await page.evaluate(async () => {
      const frames = [], started = performance.now(), tour = window.nocturneApp.lunaTutorial;
      const sample = () => {
        const actions = document.querySelector('.luna-dialog-actions'), bounds = actions.getBoundingClientRect(), progress = document.querySelector('.luna-progress'), back = actions.querySelector('.luna-back:not([hidden])');
        frames.push({ time: performance.now() - started, step: tour.step, progressLeft: progress.getBoundingClientRect().left - bounds.left, backOpacity: back ? getComputedStyle(back).opacity : null, animations: actions.getAnimations({ subtree: true }).filter(animation => animation.playState === 'running').map(animation => ({ type: animation.constructor.name, frames: animation.effect.getKeyframes() })) });
        if (performance.now() - started < 1600) requestAnimationFrame(sample);
      };
      sample(); void tour.reviewTopic('formatting');
      await new Promise(resolve => setTimeout(resolve, 1700)); return frames;
    });
    const first = frames.find(frame => frame.backOpacity !== null), before = frames.filter(frame => frame.backOpacity === null).at(-1);
    const evidence = { width, firstBack: first, before, largestProgressJump: Math.max(...frames.slice(1).map((frame, index) => Math.abs(frame.progressLeft - frames[index].progressLeft))), animatedControlFrames: frames.filter(frame => frame.animations.length).length };
    observations.push(evidence); console.log(JSON.stringify(evidence));
    await writeFile(`${output}/navigation-frames-${width}.json`, JSON.stringify(frames, null, 2));
    await page.screenshot({ path: `${output}/navigation-${width}.png` });
    await context.close();
  }
} finally {
  await browser?.close(); server.kill(); await writeFile(`${output}/observations.json`, JSON.stringify(observations, null, 2));
}
