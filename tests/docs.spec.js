// Docs page (docs/index.html): every What's New card must still show once the list is long.
const { test, expect } = require('playwright/test');

test('docs: all What\'s New cards are revealed when there are at least 20 of them', async ({ page }) => {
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
    // One computer per engine: the cards' scroll animation differs between Chrome, Safari and Firefox
    test.skip(!['desktop-chrome', 'desktop-safari', 'desktop-firefox'].includes(testInfo.project.name), 'sets its own screen size');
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

// ─── One shell on every docs page: header with the Guides menu, breadcrumb, footer, Related guides ───
const DOCS_DIR = path.join(__dirname, '..', 'docs');
const DOC_PAGES = fs.readdirSync(DOCS_DIR).filter(f => f.endsWith('.html')).sort();
const GUIDE_PAGES = DOC_PAGES.filter(f => f !== 'index.html' && f !== 'changelog.html');
// Every guide, in the order the Guides menu lists them, with the name the menu, breadcrumb and <title> use
const GUIDES = [
  ['today.html', 'Today, targets and history'],
  ['custom-foods.html', 'Custom foods'],
  ['barcode-scanner.html', 'Barcode scanner'],
  ['nutrition-label.html', 'Nutrition labels'],
  ['recipes.html', 'Recipes'],
  ['trends.html', 'Graphs and trends'],
  ['fasting.html', 'Fasting'],
  ['backup.html', 'Backing up your data'],
  ['install.html', 'Installing'],
  ['appearance.html', 'Appearance'],
  ['developer.html', 'Developer and AI'],
];
const PAGE_NAME = Object.fromEntries([...GUIDES, ['changelog.html', 'Changelog']]);
// The beta's docs are read on the beta site, so the footer links to the main app instead of to the beta.
// Its text is the address itself, which the beta build keeps pointing at the main app, while the
// build points "Open App" at the beta app (see the "on the beta site" test below).
const FOOTER_LINKS = [
  ['Docs', 'index.html'],
  ['Guides', 'index.html#features'],
  ['Changelog', 'changelog.html'],
  ['Open App', 'https://macroslog.co.uk/'],
  ['macroslog.co.uk', 'https://macroslog.co.uk/'],
  ['GitHub', 'https://github.com/Oliver-Johnson/macro-tracker'],
];
const linksOf = locator => locator.evaluateAll(as => as.map(a => [a.textContent.trim(), a.getAttribute('href')]));

test('docs: every page has the same header, Guides menu, breadcrumb and footer', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chrome', 'does not depend on screen size');
  expect(GUIDE_PAGES.length).toBeGreaterThanOrEqual(8);
  for (const f of DOC_PAGES) {
    await page.goto('/docs/' + f);
    const header = page.locator('body > header.site-header');
    await expect(header, f).toHaveCount(1);
    await expect(header.locator('a.site-logo'), f).toHaveAttribute('href', 'index.html');
    // The menu: a button that controls a list of every guide, in the same order on every page
    const toggle = header.getByRole('button', { name: 'Guides' });
    await expect(toggle, f).toHaveAttribute('aria-expanded', 'false');
    const panelId = await toggle.getAttribute('aria-controls');
    expect(panelId, f).toBeTruthy();
    expect(await linksOf(page.locator(`#${panelId} .site-menu__list a`)), f).toEqual(GUIDES.map(([h, t]) => [t, h]));
    expect(await linksOf(header.locator('a.site-nav__link')), f).toEqual([['Changelog', 'changelog.html']]);
    await expect(header.locator('a.site-nav__cta'), f).toHaveAttribute('href', 'https://macroslog.co.uk/');
    await expect(header.locator('a.site-nav__cta'), f).toHaveText('Open App →');
    // Footer
    const footer = page.locator('body > footer.site-footer');
    await expect(footer, f).toHaveCount(1);
    expect(await linksOf(footer.locator('.site-footer__links a')), f).toEqual(FOOTER_LINKS);
    await expect(footer.locator('.site-footer__note'), f).toHaveText('Macrolog is free and open source (GPL-3.0). No account, no tracking.');
    await expect(footer.locator('.site-footer__note a'), f).toHaveAttribute('href', 'https://www.gnu.org/licenses/gpl-3.0.html');
    // Breadcrumb and title on the guides and the changelog
    if (f !== 'index.html') {
      const crumb = page.getByRole('navigation', { name: 'Breadcrumb' });
      expect(await linksOf(crumb.locator('a')), f).toEqual([['Docs', 'index.html']]);
      await expect(crumb.locator('[aria-current="page"]'), f).toHaveText(PAGE_NAME[f]);
      await expect(page, f).toHaveTitle(`${PAGE_NAME[f]} — Macrolog`);
    }
  }
});

// On the beta site, .github/beta/build.sh points every link to the live app's front page at the beta
// app ("../"), except a link whose text is the address itself. Applies the build's own pattern to each page.
test('docs: on the beta site, Open App opens the beta app and the macroslog.co.uk link the main app', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chrome', 'does not depend on screen size');
  const build = fs.readFileSync(path.join(__dirname, '..', '.github', 'beta', 'build.sh'), 'utf8');
  const live = new RegExp(build.match(/LIVE_APP_LINK='([^']+)'/)[1], 'g');
  for (const f of DOC_PAGES) {
    const html = fs.readFileSync(path.join(DOCS_DIR, f), 'utf8').replace(live, 'href="../"');
    await page.route('**/docs/' + f, route => route.fulfill({ status: 200, contentType: 'text/html', body: html }));
    await page.goto('/docs/' + f);
    await expect(page.locator('header.site-header a.site-nav__cta'), f).toHaveAttribute('href', '../');
    expect(await linksOf(page.locator('footer.site-footer .site-footer__links a')), f)
      .toEqual(FOOTER_LINKS.map(([t, h]) => [t, t === 'Open App' ? '../' : h]));
    // Every link left pointing at the main app's front page says so
    const mainApp = await page.locator('a').evaluateAll(as => as
      .filter(a => /^https:\/\/macroslog\.co\.uk\/?$/.test(a.getAttribute('href') || '')).map(a => a.textContent.trim()));
    for (const text of mainApp) expect(text, `${f}: a link to the main app shows its address`).toMatch(/^macroslog\.co\.uk\/?$/);
    await page.unroute('**/docs/' + f);
  }
});

test('docs: every guide ends with Related guides, and no guide skips a heading level', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chrome', 'does not depend on screen size');
  for (const f of GUIDE_PAGES) {
    await page.goto('/docs/' + f);
    const related = page.locator('main > section.related-guides');
    await expect(related, f).toHaveCount(1);
    expect(await page.locator('main > *').last().evaluate(e => e.classList.contains('related-guides')), `${f}: Related guides is last in <main>`).toBe(true);
    await expect(related.getByRole('heading', { level: 2 }), f).toHaveText('Related guides');
    const links = await linksOf(related.locator('a.related-guides__link'));
    expect(links.length, f).toBeGreaterThanOrEqual(2);
    expect(links.length, f).toBeLessThanOrEqual(3);
    for (const [text, href] of links) {
      expect(href, f).not.toBe(f);
      expect([text, href], f).toEqual([PAGE_NAME[href], href]);
    }
    for (const d of await related.locator('.related-guides__desc').allTextContents()) expect(d.trim().length, f).toBeGreaterThan(10);
    await expect(related.locator('.related-guides__desc'), f).toHaveCount(links.length);
    const levels = await page.locator('h1, h2, h3, h4, h5, h6').evaluateAll(hs => hs.map(h => +h.tagName[1]));
    expect(levels[0], `${f}: starts with an h1`).toBe(1);
    levels.forEach((l, i) => { if (i) expect(l, `${f}: heading level ${l} after ${levels[i - 1]}`).toBeLessThanOrEqual(levels[i - 1] + 1); });
  }
});

test('docs: every link, stylesheet and script within the site points at a file that exists, and every #anchor at an id', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chrome', 'does not depend on screen size');
  const root = path.join(__dirname, '..');
  const ids = {};    // docs page -> ids on it
  const uses = [];   // [from page, url]
  for (const f of DOC_PAGES) {
    await page.goto('/docs/' + f);
    ids['/docs/' + f] = await page.locator('[id]').evaluateAll(es => es.map(e => e.id));
    const urls = await page.locator('a[href], link[href], script[src], img[src]').evaluateAll(es => es.map(e => e.href || e.src));
    for (const u of urls) uses.push([f, u]);
  }
  const origin = new URL(page.url()).origin;
  let checked = 0;
  for (const [from, u] of uses) {
    const url = new URL(u);
    if (url.origin !== origin) continue;
    let file = decodeURIComponent(url.pathname);
    if (file.endsWith('/')) file += 'index.html';
    expect(fs.existsSync(path.join(root, file)), `${from} links to ${u}`).toBe(true);
    if (url.hash.length > 1) {
      expect(file in ids, `${from} links to ${u}, an anchor on a page outside the docs`).toBe(true);
      expect(ids[file], `${from} links to ${u}`).toContain(decodeURIComponent(url.hash.slice(1)));
    }
    checked++;
  }
  expect(checked).toBeGreaterThan(100);
});

test('docs: no page loads anything from another site', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chrome', 'does not depend on screen size');
  const outside = [], errors = [];
  page.on('request', r => { const h = new URL(r.url()).hostname; if (h !== '127.0.0.1' && h !== 'localhost') outside.push(r.url()); });
  // A load the page's policy refuses never becomes a request, but it is reported as an error
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', e => errors.push(e.message));
  for (const f of DOC_PAGES) {
    await page.goto('/docs/' + f, { waitUntil: 'networkidle' });
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await page.getByRole('button', { name: 'Guides' }).click();
    await page.waitForLoadState('networkidle');
    expect(await page.evaluate(() => document.fonts.check('16px "DM Sans"')), `${f}: DM Sans is available`).toBe(true);
  }
  expect(outside).toEqual([]);
  expect(errors).toEqual([]);
});

test('docs: the Guides menu opens and closes by mouse and keyboard, and gives focus back', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chrome', 'does not depend on screen size');
  await page.goto('/docs/recipes.html');
  const toggle = page.getByRole('button', { name: 'Guides' });
  const panel = page.locator('#' + await toggle.getAttribute('aria-controls'));
  await expect(panel).toBeHidden();
  // Mouse: opens, and a click elsewhere closes it
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(panel.getByRole('link', { name: 'Barcode scanner' })).toBeVisible();
  await expect(panel.getByRole('link', { name: 'Recipes' })).toHaveAttribute('aria-current', 'page');
  await page.locator('main h1').click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(panel).toBeHidden();
  // Keyboard: Enter opens, Tab goes into the list, Escape closes and puts focus back on the button
  await toggle.focus();
  await page.keyboard.press('Enter');
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Tab');
  await expect(panel.getByRole('link', { name: 'Today, targets and history' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(panel).toBeHidden();
  await expect(toggle).toBeFocused();
  // Tabbing past the last guide closes it
  await page.keyboard.press('Space');
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  for (let i = 0; i < GUIDES.length; i++) await page.keyboard.press('Tab');
  await expect(panel.getByRole('link', { name: 'Developer and AI' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  // A guide in the menu opens that guide
  await toggle.click();
  await panel.getByRole('link', { name: 'Installing' }).click();
  await expect(page).toHaveURL(/\/docs\/install\.html$/);
});

test('docs: with JavaScript off, the Guides menu still lists every guide', async ({ browser }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chrome', 'does not depend on screen size');
  const context = await browser.newContext({ javaScriptEnabled: false, baseURL: testInfo.project.use.baseURL });
  const page = await context.newPage();
  await page.goto('/docs/changelog.html');
  await page.locator('summary', { hasText: 'Guides' }).click();
  for (const [href, name] of GUIDES) await expect(page.getByRole('link', { name, exact: true }).first()).toHaveAttribute('href', href);
  await context.close();
});

test('docs: at 320x568 the header fits and the Guides menu can be used', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chrome', 'sets its own screen size');
  await page.setViewportSize({ width: 320, height: 568 });
  for (const f of ['index.html', 'barcode-scanner.html', 'changelog.html']) {
    await page.goto('/docs/' + f);
    // Everything in the header is on screen, in one row
    const boxes = await page.locator('.site-header').locator('.site-logo, .site-menu__toggle, .site-nav__cta').evaluateAll(es => es.map(e => e.getBoundingClientRect().toJSON()));
    for (const b of boxes) { expect(b.left, f).toBeGreaterThanOrEqual(0); expect(b.right, f).toBeLessThanOrEqual(320); expect(b.top, f).toBeLessThan(60); }
    await expect(page.locator('.site-nav__link'), f).toBeHidden(); // Changelog moves into the menu
    const toggle = page.getByRole('button', { name: 'Guides' });
    await toggle.click();
    const panel = page.locator('#' + await toggle.getAttribute('aria-controls'));
    const p = await panel.evaluate(e => e.getBoundingClientRect().toJSON());
    expect(p.left, f).toBeGreaterThanOrEqual(0);
    expect(p.right, f).toBeLessThanOrEqual(320);
    expect(p.bottom, f).toBeLessThanOrEqual(568);
    // Every entry can be reached and is not covered by anything
    for (const name of [...GUIDES.map(g => g[1]), 'Changelog']) {
      const link = panel.getByRole('link', { name, exact: true });
      await link.scrollIntoViewIfNeeded();
      expect(await link.evaluate(a => { const r = a.getBoundingClientRect(); return a.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)); }), `${f}: ${name}`).toBe(true);
    }
    await page.keyboard.press('Escape');
    await expect(panel).toBeHidden();
  }
});

// The guides name the app's own buttons and defaults. If the app renames one, this fails, so the
// guide that uses the old name gets updated in the same change.
test('docs: every button name and default the guides rely on is still in the app', async ({}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chrome', 'reads files only');
  const root = path.join(__dirname, '..');
  // The app without its comments, so a name left behind in a comment does not count
  const app = fs.readFileSync(path.join(root, 'index.html'), 'utf8')
    .replace(/<!--[\s\S]*?-->/g, '').replace(/^\s*\/\*[\s\S]*?\*\//gm, '').replace(/^\s*\/\/.*$/gm, '');
  // (a block comment counts only where it starts a line: "image/*" in an accept list is not one)
  const docs = fs.readdirSync(path.join(root, 'docs')).filter(f => f.endsWith('.html'))
    .map(f => fs.readFileSync(path.join(root, 'docs', f), 'utf8')).join('\n');
  const NAMES = [
    'Export JSON', 'Import JSON', 'Download food log (CSV)', 'Download weight log (CSV)', 'Clear All Data',
    'Ask browser to keep data', 'Restore pre-tour backup', 'Take the tour again', 'Jump to Today',
    'Recalculate targets', 'Enable IF Tracker', 'Start fast now', 'End fast', 'Add to Log',
    'Log &amp; save full details', 'Save to your foods', 'Use pan weight', 'Show as table',
    'Type a barcode number', 'Scan Label', 'Upload Label', 'Parse Text', 'Start Camera', 'Stop Camera',
    // Only in the beta
    'Barcode from Image', 'Save as Draft', 'Clear draft', 'Sync now', 'Add to Recipe',
  ];
  for (const name of NAMES) {
    expect(docs.includes(name), `the guides no longer mention "${name}": drop it from this list`).toBe(true);
    // As whole words outside the app's comments
    const at = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const shown = new RegExp('(^|\\W)' + at + '($|\\W)').test(app);
    expect(shown, `the app no longer shows "${name}", but the guides still name it`).toBe(true);
  }
  // The defaults sentence on today.html, built from the app's own values
  const d = Object.fromEntries([...app.match(/const DEFAULT_SETTINGS = \{([^}]*)\}/)[1].matchAll(/(\w+): (\d+)/g)].map(m => [m[1], m[2]]));
  const today = fs.readFileSync(path.join(root, 'docs', 'today.html'), 'utf8');
  for (const phrase of [`${d.kcal} kcal`, `${d.protein} g protein`, `${d.carbs} g carbs`, `${d.fat} g fat`,
    `${d.fibre} g fibre`, `sugar limit of ${d.sugarLimit} g`, `water target of ${d.waterTarget} ml`]) {
    expect(today, `today.html should say "${phrase}"`).toContain(phrase);
  }
  const floor = app.match(/const OB_MIN_KCAL = (\d+);/)[1];
  expect(today, 'today.html should give the wizard\'s lowest calorie target').toContain(`${floor} kcal`);
});
