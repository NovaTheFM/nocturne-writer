import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';

const output = process.env.NOCTURNE_AUDIT_OUTPUT || 'reports/audit-2026-11-12/tutorial-evidence';
await mkdir(output, { recursive: true });
const port = 5372, url = `http://localhost:${port}`;
const server = spawn(process.execPath, ['server.mjs'], { env: { ...process.env, PORT: String(port) }, windowsHide: true, stdio: 'ignore' });
let browser;
const observations = [];
const record = (id, evidence) => { observations.push({ id, evidence }); console.log(JSON.stringify({ id, evidence })); };
try {
  for (let n = 0; n < 100; n++) { try { if ((await fetch(url)).ok) break; } catch {} await new Promise(resolve => setTimeout(resolve, 100)); }
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  {
    const context = await browser.newContext();
    await context.addInitScript(() => {
      const getContext = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function(type, ...options) { return /^webgl|experimental-webgl/.test(type) ? null : getContext.call(this, type, ...options); };
    });
    const page = await context.newPage(); await page.goto(url);
    await page.locator('.luna-startup-retry').waitFor(); await page.waitForTimeout(1500);
    record('no-webgl-startup', await page.evaluate(() => ({ startupReady: window.nocturneApp.startupInteractionReady || false, preloaderVisible: document.getElementById('preloader').checkVisibility(), retry: document.querySelector('.luna-startup-retry')?.textContent, tutorialVisible: !!document.getElementById('luna-tutorial'), languageVisible: !!document.getElementById('language-onboarding'), visibleButtons: [...document.querySelectorAll('#preloader button')].filter(button => button.checkVisibility()).map(button => button.textContent) })));
    await page.screenshot({ path: `${output}/no-webgl-startup.png` }); await context.close();
  }
  for (const fixture of [{ width: 320, height: 740 }, { width: 360, height: 640 }, { width: 568, height: 320 }, { width: 1024, height: 600 }]) {
    const context = await browser.newContext({ viewport: fixture, hasTouch: fixture.width < 900, isMobile: fixture.width < 900 });
    const page = await context.newPage(); page.setDefaultTimeout(15000);
    await page.goto(url); await page.locator('[data-choose-language="ru"]').click(); await page.locator('[data-confirm-language]').click();
    await page.locator('#luna-tutorial[data-step="welcome"]').waitFor();
    await page.evaluate(async () => { const a = window.nocturneApp; await a.createDoc(a.defaultFolderId(), 'Проверочная глава'); });
    await page.locator('[data-luna-choice="yes"]').click();
    await page.waitForFunction(() => window.nocturneApp.lunaTutorial.step === 'write' && !window.nocturneApp.lunaTutorial.changing);
    await page.evaluate(async () => { await window.nocturneApp.lunaTutorial.reviewTopic('formatting'); await window.nocturneApp.lunaTutorial.show('done'); });
    await page.waitForTimeout(2200);
    record(`tutorial-layout-${fixture.width}x${fixture.height}`, await page.evaluate(() => {
      const dialog = document.querySelector('.luna-dialog'), bounds = dialog.getBoundingClientRect();
      const controls = [...dialog.querySelectorAll('button, .luna-progress')].filter(el => el.checkVisibility()).map(el => ({ label: el.textContent.trim(), rect: el.getBoundingClientRect().toJSON(), overflow: el.getBoundingClientRect().left < bounds.left - 1 || el.getBoundingClientRect().right > bounds.right + 1 }));
      return { dialog: bounds.toJSON(), controls, viewport: { width: innerWidth, height: innerHeight }, dialogScrollWidth: dialog.scrollWidth, clientWidth: dialog.clientWidth, pageOverflow: document.documentElement.scrollWidth - innerWidth };
    }));
    await page.screenshot({ path: `${output}/tutorial-${fixture.width}x${fixture.height}.png` });
    if (fixture.width === 1024) {
      await page.evaluate(async () => {
        const t = window.nocturneApp.lunaTutorial, rig = t.mascot.rig;
        t.dialog.style.display = 'none'; t.root.querySelector('.luna-dialog-tail').style.display = 'none';
        rig.setPaused(true); await rig.setPose(0, true); rig.render();
        void rig.setPose(1); await Promise.resolve();
        rig.stateSprites.animation?.pause();
      });
      for (const progress of [0, .25, .5, .75, 1]) {
        await page.evaluate(progress => window.nocturneApp.lunaTutorial.mascot.rig.stateSprites.renderMix(progress), progress);
        await page.locator('.luna-mascot canvas').screenshot({ path: `${output}/pose-blend-${progress}.png` });
      }
    }
    await context.close();
  }
} finally {
  await browser?.close(); server.kill(); await writeFile(`${output}/observations.json`, JSON.stringify(observations, null, 2));
}
