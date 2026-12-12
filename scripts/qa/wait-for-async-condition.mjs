import { setTimeout as delay } from 'node:timers/promises';

// Playwright tests the truthiness of the predicate before resolving its Promise.
export async function waitForAsyncCondition(page, predicate, arg, { timeout = 15_000 } = {}) {
  const deadline = performance.now() + timeout;
  while (!await page.evaluate(predicate, arg)) {
    if (performance.now() >= deadline) throw new Error(`Condition not met within ${timeout} ms: ${predicate}`);
    await delay(50);
  }
}
