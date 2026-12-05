// Docs page (docs/index.html): every What's New card must still show once the list is long.
const { test, expect } = require('playwright/test');

test('docs: all What\'s New cards are revealed when there are at least 20 of them', async ({ page }) => {
  await page.route(/fonts\.(googleapis|gstatic)\.com/, r => r.fulfill({ status: 200, contentType: 'text/css', body: '' }));
  // Serve the page with its cards copied up to at least 20, before its script runs
  await page.route('**/docs/index.html', async route => {
    const html = await (await route.fetch()).text();
    const cards = html.match(/<article class="wipe-card"[\s\S]*?<\/article>/g);
    const more = Array.from({ length: Math.max(0, 20 - cards.length) }, (_, i) => cards[i % cards.length]).join('\n');
    const last = cards[cards.length - 1];
    await route.fulfill({ status: 200, contentType: 'text/html', body: html.replace(last, last + '\n' + more) });
  });
  await page.goto('/docs/index.html');
  const cards = page.locator('.wipe-card');
  const n = await cards.count();
  expect(n).toBeGreaterThanOrEqual(20);

  // Scroll down the page half a screen at a time, as a reader would
  const { height, end } = await page.evaluate(() => ({ height: innerHeight, end: document.documentElement.scrollHeight }));
  for (let y = 0; y < end; y += height / 2) {
    await page.evaluate(y => window.scrollTo({ top: y, behavior: 'instant' }), y);
    await page.waitForTimeout(100);
  }

  // Each card ends up on screen and on top (a clipped card does not receive hit tests)
  for (let i = 0; i < n; i++) {
    await cards.nth(i).evaluate(c => c.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await expect.poll(() => cards.nth(i).evaluate(c => {
      const r = c.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, Math.max(r.top, 0) + Math.min(r.height, innerHeight) / 2);
      return !!hit && c.contains(hit);
    }), { message: `card ${i + 1} is visible` }).toBe(true);
  }
});
