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

// What's New is four short cards for users; the detail lives in the changelog. The beta adds a
// fifth, first: "Only in the beta".
const CARDS = 5;
const fs = require('fs');
const path = require('path');
const SIZES = [[320, 568], [360, 740], [390, 844], [1440, 900]];

async function openDocs(page) {
  await page.route(/fonts\.(googleapis|gstatic)\.com/, r => r.fulfill({ status: 200, contentType: 'text/css', body: '' }));
  await page.goto('/docs/index.html');
}

test('docs: What\'s New has the four cards plus the beta\'s, each with a title and a short list', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chrome', 'does not depend on screen size');
  await openDocs(page);
  const cards = page.locator('#whats-new article.wipe-card');
  await expect(cards).toHaveCount(CARDS);
  await expect(cards.first().locator('h3')).toHaveText('Only in the beta');
  for (let i = 0; i < CARDS; i++) {
    await expect(cards.nth(i).locator('h3')).not.toBeEmpty();
    const bullets = await cards.nth(i).locator('li').count();
    expect(bullets).toBeGreaterThan(0);
    expect(bullets).toBeLessThanOrEqual(6);
  }
});

for (const [w, h] of SIZES) {
  test(`docs: all five What's New cards become visible after scrolling at ${w}x${h}`, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop-chrome', 'sets its own screen size');
    await page.setViewportSize({ width: w, height: h });
    await openDocs(page);
    const cards = page.locator('#whats-new article.wipe-card');
    await expect(cards).toHaveCount(CARDS);
    const end = await page.evaluate(() => document.documentElement.scrollHeight);
    for (let y = 0; y < end; y += h / 2) {
      await page.evaluate(y => window.scrollTo({ top: y, behavior: 'instant' }), y);
      await page.waitForTimeout(100);
    }
    for (let i = 0; i < CARDS; i++) {
      await cards.nth(i).evaluate(c => c.scrollIntoView({ block: 'center', behavior: 'instant' }));
      await expect.poll(() => cards.nth(i).evaluate(c => {
        const r = c.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, Math.max(r.top, 0) + Math.min(r.height, innerHeight) / 2);
        return !!hit && c.contains(hit);
      }), { message: `card ${i + 1} is visible` }).toBe(true);
    }
  });
}

test('docs: the What\'s New version label matches the app and the changelog link works', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chrome', 'does not depend on screen size');
  const app = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const version = app.match(/Version (20\d\d-\d\d-\d\d\.\d+)/)[1];
  await openDocs(page);
  await expect(page.locator('#whats-new .version-badge')).toContainText(`v${version}`);
  const link = page.locator('#whats-new a.whats-new__changelog-link');
  await expect(link).toHaveAttribute('href', 'changelog.html');
  const res = await page.request.get(new URL('changelog.html', page.url()).href);
  expect(res.ok()).toBe(true);
  expect(await res.text()).toContain(`v${version}`);
});
