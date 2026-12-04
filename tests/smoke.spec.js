// Smoke tests for Macrolog. They drive the real UI on every device in
// playwright.config.js and only need a static server (no camera, no network).
const fs = require('fs');
const { test: base, expect } = require('playwright/test');

// Targets for the "returning user" state. 2000 kcal makes "remaining" easy to check.
const TARGETS = { kcal: 2000, protein: 150, carbs: 200, fat: 70, fibre: 30, sugarLimit: 60 };
const SNACK = { name: 'Smoke test snack', kcal: 321, protein: 12, carbs: 34, fat: 5.6 };

// Bottom nav label -> view id and the title shown at the top of that view.
const VIEWS = [
  { nav: 'Today', view: 'today', title: 'Today' },
  { nav: 'Log Food', view: 'log', title: 'Log Food' },
  { nav: 'Recipes', view: 'recipes', title: 'Recipes' },
  { nav: 'Settings', view: 'settings', title: 'Settings' },
  { nav: 'Trends', view: 'trends', title: 'Trends' },
  { nav: 'Fasting', view: 'fasting', title: 'Intermittent Fasting' },
];

const test = base.extend({
  // Abort every request that is not to the local test server (CDNs, Open Food
  // Facts, USDA, AI providers) so runs behave the same locally and in CI.
  context: async ({ context }, use) => {
    await context.route(
      url => url.hostname !== '127.0.0.1' && url.hostname !== 'localhost',
      route => route.abort(),
    );
    await use(context);
  },
  // Every test fails if the page throws an uncaught error at any point.
  pageErrors: [async ({ page }, use) => {
    const errors = [];
    page.on('pageerror', err => errors.push(err.message));
    await use(errors);
    expect(errors, 'uncaught errors on the page').toEqual([]);
  }, { auto: true }],
});

// ─── Helpers ─────────────────────────────────────────────────────────────────

// A user who has finished the tour and has targets. Seeds storage once per tab
// (sessionStorage survives reloads), so a test can clear localStorage and reload
// to get a genuinely fresh user.
async function seedReturningUser(page) {
  await page.addInitScript(targets => {
    if (!location.protocol.startsWith('http') || sessionStorage.getItem('mt_test_seeded')) return;
    sessionStorage.setItem('mt_test_seeded', '1');
    localStorage.setItem('mt_tour_complete', '1');
    localStorage.setItem('mt_settings', JSON.stringify(targets));
  }, TARGETS);
}

function navButton(page, label) {
  return page.locator('nav').getByRole('button', { name: label, exact: true });
}

async function openView(page, label) {
  const v = VIEWS.find(x => x.nav === label);
  await navButton(page, label).click();
  await expect(page.locator(`#view-${v.view}`)).toHaveClass(/\bactive\b/);
}

async function expectNoHorizontalOverflow(page) {
  const m = await page.evaluate(() => {
    const view = document.querySelector('.view.active');
    return {
      page: document.documentElement.scrollWidth,
      viewport: window.innerWidth,
      // Views scroll internally (html/body are overflow:hidden), so a too-wide
      // child shows up here rather than on the document.
      view: view ? view.scrollWidth : 0,
      viewWidth: view ? view.clientWidth : 0,
    };
  });
  expect(m.page, 'page is wider than the viewport').toBeLessThanOrEqual(m.viewport);
  expect(m.view, 'active view scrolls sideways').toBeLessThanOrEqual(m.viewWidth);
}

async function expectInsideViewport(page, locator, what) {
  const box = await locator.boundingBox();
  expect(box, `${what} is not rendered`).not.toBeNull();
  const vp = await page.evaluate(() => ({ w: window.innerWidth, h: window.innerHeight }));
  const slack = 1; // sub-pixel rounding
  expect(box.x, `${what} starts left of the viewport`).toBeGreaterThanOrEqual(-slack);
  expect(box.y, `${what} starts above the viewport`).toBeGreaterThanOrEqual(-slack);
  expect(box.x + box.width, `${what} runs off the right edge`).toBeLessThanOrEqual(vp.w + slack);
  expect(box.y + box.height, `${what} runs off the bottom edge`).toBeLessThanOrEqual(vp.h + slack);
}

// Scrolls the button's sheet as far as a user could, then reports what is on
// top at the button's centre: null if it is the button itself, otherwise a
// description of whatever covers it.
async function whatCovers(button) {
  return button.evaluate(btn => {
    for (let el = btn.parentElement; el && el !== document.body; el = el.parentElement) {
      const oy = getComputedStyle(el).overflowY;
      if ((oy === 'auto' || oy === 'scroll') && el.scrollHeight > el.clientHeight) el.scrollTop = el.scrollHeight;
    }
    const b = btn.getBoundingClientRect();
    const x = b.left + b.width / 2, y = b.top + b.height / 2;
    const hit = document.elementFromPoint(x, y);
    let coveredBy = null;
    if (!hit) coveredBy = 'nothing (centre is off-screen)';
    else if (hit !== btn && !btn.contains(hit)) {
      coveredBy = hit.closest('nav')
        ? `the bottom nav ("${hit.closest('nav button')?.textContent.trim() ?? 'nav'}" button)`
        : `<${hit.tagName.toLowerCase()}${hit.id ? '#' + hit.id : ''}> "${hit.textContent.trim().slice(0, 30)}"`;
    }
    return { coveredBy, centre: [Math.round(x), Math.round(y)] };
  });
}

// The button must be the topmost element at its own centre. Catches buttons
// sitting behind the bottom nav (z-index 8001), like the scan-result Log button
// fixed on 7 Sep.
async function expectNotCovered(button, what) {
  await expect(button, `${what} is not visible`).toBeVisible();
  const r = await whatCovers(button);
  expect(r.coveredBy, `${what} at ${r.centre} is covered by ${r.coveredBy}`).toBeNull();
}

async function quickAdd(page, food) {
  await openView(page, 'Log Food');
  await page.locator('#view-log .tabs').getByRole('button', { name: /Quick/ }).click();
  await expect(page.locator('#log-quickadd')).toBeVisible();
  await page.fill('#qa-name', food.name);
  await page.fill('#qa-kcal', String(food.kcal));
  await page.fill('#qa-protein', String(food.protein));
  await page.fill('#qa-carbs', String(food.carbs));
  await page.fill('#qa-fat', String(food.fat));
  await page.locator('#qa-meal-pills').getByRole('button', { name: 'Snacks' }).click();
  await page.locator('#log-quickadd').getByRole('button', { name: 'Add to Log' }).click();
  await expect(page.locator('#toast')).toHaveText(`Added ${food.name}`);
}

async function expectLoggedToday(page, food) {
  const entry = page.locator('#food-log-list .log-entry').filter({ hasText: food.name });
  await expect(entry).toBeVisible();
  await expect(entry.locator('.log-kcal')).toHaveText(String(food.kcal));
  await expect(page.locator('#food-log-list .meal-header')).toHaveText(['Snacks']);
  await expect(page.locator('#kcal-val')).toHaveText(String(food.kcal));
  await expect(page.locator('#kcal-remaining')).toHaveText(String(TARGETS.kcal - food.kcal));
}

async function openDataSection(page) {
  await openView(page, 'Settings');
  await page.locator('#data-header').click();
  await expect(page.locator('#data-body')).toBeVisible();
}

// ─── Brand-new user ──────────────────────────────────────────────────────────

test('fresh load shows the welcome screen with nothing broken', async ({ page }) => {
  await page.goto('/');

  const welcome = page.locator('#tour-welcome-backdrop');
  await expect(welcome).toHaveClass(/\bopen\b/);
  await expect(welcome.getByText('Macro Tracker')).toBeVisible();
  for (const label of ['Start Tour', 'Skip Tutorial']) {
    const btn = welcome.getByRole('button', { name: label });
    await expect(btn).toBeVisible();
    await expectInsideViewport(page, btn, `"${label}" button`);
  }

  await expectNoHorizontalOverflow(page);
  await expectInsideViewport(page, page.locator('nav'), 'bottom nav');
  for (const btn of await page.locator('nav button').all()) {
    await expectInsideViewport(page, btn, `nav button "${(await btn.textContent()).trim()}"`);
  }
});

// Guards the CLAUDE.md data-safety rules: demo data only ever lives for the
// length of the tour, and a user's own data is never touched by it.
test('tour demo data is cleared afterwards and never replaces real data', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Start Tour' }).click();
  await expect(page.locator('#tour-overlay')).toHaveClass(/\bactive\b/);
  await expect(page.locator('#food-log-list')).toContainText('Porridge with Berries');
  await page.getByRole('button', { name: 'Exit Tour' }).click();
  await expect(page.locator('#tour-overlay')).not.toHaveClass(/\bactive\b/);
  await expect(page.locator('#food-log-list')).not.toContainText('Porridge with Berries');
  expect(await page.evaluate(() => ({
    logs: localStorage.getItem('mt_logs'),
    weights: localStorage.getItem('mt_weight_log'),
    water: localStorage.getItem('mt_water_log'),
    demoFlag: localStorage.getItem('mt_tour_demo_active'),
  }))).toEqual({ logs: null, weights: null, water: null, demoFlag: null });

  // The tour hands over to the targets wizard; close it.
  const wizard = page.locator('#onboarding-backdrop');
  await expect(wizard).toHaveClass(/\bopen\b/);
  await wizard.locator('.ob-close-btn').click();

  // Now a real user: log something, retake the tour, and the entry must survive.
  await quickAdd(page, SNACK);
  await openView(page, 'Settings');
  await page.getByRole('button', { name: /Take the tour again/ }).click();
  await expect(page.locator('#tour-overlay')).toHaveClass(/\bactive\b/);
  await expect(page.locator('#food-log-list')).toContainText(SNACK.name);
  await expect(page.locator('#food-log-list')).not.toContainText('Porridge with Berries');
  await page.getByRole('button', { name: 'Exit Tour' }).click();
  await openView(page, 'Today');
  await expect(page.locator('#food-log-list .log-entry')).toHaveCount(1);
  await expect(page.locator('#food-log-list')).toContainText(SNACK.name);
});

test('a new user is offered the targets wizard once', async ({ page }) => {
  await page.goto('/');
  await page.locator('#tour-welcome-backdrop').getByRole('button', { name: 'Skip Tutorial' }).click();
  const wizard = page.locator('#onboarding-backdrop');
  await expect(wizard).toHaveClass(/\bopen\b/);
  await expectInsideViewport(page, wizard.locator('.ob-close-btn'), 'wizard close button');
  await wizard.locator('.ob-close-btn').click();
  await expect(wizard).not.toHaveClass(/\bopen\b/);
  await page.reload();
  await expect(page.locator('#view-today')).toHaveClass(/\bactive\b/);
  await expect(wizard).not.toHaveClass(/\bopen\b/);
});

// Someone who finished the tour on an earlier version today, with nothing logged or saved,
// is offered the wizard as the app opens. Opening it there once threw and stopped the app loading.
test('the targets wizard can be offered as the app opens', async ({ page }) => {
  await page.addInitScript(() => {
    if (sessionStorage.getItem('mt_test_seeded')) return;
    sessionStorage.setItem('mt_test_seeded', '1');
    localStorage.setItem('mt_tour_complete', '1');
  });
  await page.goto('/');
  await expect(page.locator('#onboarding-backdrop')).toHaveClass(/\bopen\b/);
});

// ─── Returning user (tour done, targets set) ─────────────────────────────────

test.describe('returning user', () => {
  test.beforeEach(async ({ page }) => {
    await seedReturningUser(page);
    await page.goto('/');
    await expect(page.locator('#tour-welcome-backdrop')).not.toHaveClass(/\bopen\b/);
    await expect(page.locator('#onboarding-backdrop')).not.toHaveClass(/\bopen\b/);
  });

  test('every nav tab opens its view without overflow', async ({ page }) => {
    for (const v of VIEWS) {
      await test.step(v.nav, async () => {
        await openView(page, v.nav);
        const view = page.locator(`#view-${v.view}`);
        await expect(view).toBeVisible();
        await expect(view.locator('.section-title').first()).toHaveText(v.title);
        await expect(navButton(page, v.nav)).toHaveClass(/\bactive\b/);
        await expect(page.locator('.view.active')).toHaveCount(1);
        await expectNoHorizontalOverflow(page);
        await expectInsideViewport(page, page.locator('nav'), 'bottom nav');
      });
    }
    // The Log Food sub-tabs that work without a camera.
    await openView(page, 'Log Food');
    for (const [tab, panel] of [[/Search/, '#log-search'], [/Manual/, '#log-manual'], [/Quick/, '#log-quickadd']]) {
      await page.locator('#view-log .tabs').getByRole('button', { name: tab }).click();
      await expect(page.locator(panel)).toBeVisible();
      await expectNoHorizontalOverflow(page);
    }
  });

  test('quick add logs an entry that shows on Today and survives a reload', async ({ page }) => {
    await expect(page.locator('#kcal-val')).toHaveText('0');
    await quickAdd(page, SNACK);
    await openView(page, 'Today');
    await expectLoggedToday(page, SNACK);

    await page.reload();
    await expectLoggedToday(page, SNACK);
  });

  // Each sheet is opened the way a user would, then its main button must be
  // on screen, not under the nav, and must work when tapped.
  const SHEETS = [
    {
      name: 'Edit Targets',
      sheet: '#edit-targets-modal',
      action: 'Save',
      open: async page => page.locator('#view-today').getByRole('button', { name: /Targets/ }).click(),
    },
    {
      name: 'Log Exercise',
      sheet: '#exercise-modal',
      action: 'Add Exercise',
      open: async page => {
        await page.locator('#exercise-card').getByRole('button', { name: '+ Add' }).click();
        await page.fill('#ex-name', 'Walk');
        await page.fill('#ex-duration', '30');
        await page.fill('#ex-kcal', '120');
      },
    },
    {
      // The food result sheet (same one barcode scans and search results open).
      name: 'Log Food sheet',
      sheet: '#weight-modal',
      action: 'Add to Log',
      open: async page => {
        await openView(page, 'Log Food');
        await page.locator('#view-log .tabs').getByRole('button', { name: /Manual/ }).click();
        await page.fill('#manual-name', 'Smoke sheet food');
        await page.fill('#manual-kcal', '150');
        await page.locator('#log-manual').getByRole('button', { name: 'Log Only' }).click();
      },
    },
    {
      // An inline padding on this sheet once put "Jump to Today" behind the
      // bottom nav, so tapping it opened Settings (fixed in v2026-10-06.2).
      name: 'History calendar',
      sheet: '#date-modal',
      action: 'Jump to Today',
      open: async page => page.locator('#view-today').getByRole('button', { name: /History/ }).click(),
    },
    {
      name: 'Targets wizard (last step)',
      sheet: '#onboarding-backdrop',
      action: 'Set Targets',
      open: async page => {
        await openView(page, 'Settings');
        await page.getByRole('button', { name: 'Recalculate targets (TDEE)' }).click();
        await page.fill('#ob-weight', '80');
        await page.fill('#ob-height', '178');
        await page.fill('#ob-age', '30');
        for (const step of [1, 2, 3]) {
          const next = page.locator(`#ob-step-${step}`).getByRole('button', { name: 'Next' });
          await expectNotCovered(next, `wizard step ${step} "Next"`);
          await next.click();
        }
      },
    },
  ];

  for (const s of SHEETS) {
    test(`${s.name}: "${s.action}" button is reachable`, async ({ page }, testInfo) => {
      // Set knownBug to a description to mark a scenario that fails today.
      test.fail(!!s.knownBug, `Known bug: ${s.knownBug}`);
      await s.open(page);
      const sheet = page.locator(s.sheet);
      await expect(sheet).toHaveClass(/\bopen\b/);
      const button = sheet.getByRole('button', { name: s.action, exact: true });
      await expect(button).toBeVisible();
      const r = await whatCovers(button);
      const shot = testInfo.outputPath('sheet.png');
      await page.screenshot({ path: shot });
      await testInfo.attach('sheet', { path: shot, contentType: 'image/png' });
      expect(r.coveredBy, `"${s.action}" at ${r.centre} is covered by ${r.coveredBy}`).toBeNull();
      await button.click();
      await expect(sheet).not.toHaveClass(/\bopen\b/);
    });
  }

  test('export then import on a wiped device restores the log', async ({ page }, testInfo) => {
    await quickAdd(page, SNACK);

    // Export from Settings → Data.
    await openDataSection(page);
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'Export JSON' }).click(),
    ]);
    expect(download.suggestedFilename()).toMatch(/^macro-tracker-\d{4}-\d{2}-\d{2}\.json$/);
    const backupPath = testInfo.outputPath('backup.json');
    await download.saveAs(backupPath);
    const backup = JSON.parse(fs.readFileSync(backupPath, 'utf8'));
    const entries = backup.logs.flatMap(d => d.entries);
    expect(entries).toContainEqual(expect.objectContaining({
      name: SNACK.name, kcal: SNACK.kcal, protein: SNACK.protein, carbs: SNACK.carbs, fat: SNACK.fat, meal: 'Snacks',
    }));
    expect(backup.settings).toMatchObject({ kcal: TARGETS.kcal });

    // Wipe everything: the app should treat us as a brand-new user.
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await page.locator('#tour-welcome-backdrop').getByRole('button', { name: 'Skip Tutorial' }).click();
    // A brand-new user is offered the targets wizard; close it to restore a backup instead
    await expect(page.locator('#onboarding-backdrop')).toHaveClass(/\bopen\b/);
    await page.locator('#onboarding-backdrop .ob-close-btn').click();
    await expect(page.locator('#food-log-list')).toContainText('No foods logged yet');

    // Import through Settings → Data → Import JSON.
    await openDataSection(page);
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      page.getByRole('button', { name: 'Import JSON' }).click(),
    ]);
    let confirmText = '';
    page.once('dialog', dialog => { confirmText = dialog.message(); dialog.accept(); });
    const reloaded = page.waitForEvent('load');
    await chooser.setFiles(backupPath);
    await reloaded;
    expect(confirmText).toContain('overwrite');

    await expect(page.locator('#view-today')).toHaveClass(/\bactive\b/);
    await expectLoggedToday(page, SNACK);
  });
});

// ─── Updates, with the service worker allowed (the normal fixture blocks it) ──
test.describe('updates', () => {
  const path = require('path');
  const ROOT = path.join(__dirname, '..');
  const OLD = path.join(__dirname, 'fixtures', 'live-2026-10-08.1');
  const CURRENT = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8').match(/APP_VERSION = '([^']+)'/)[1];
  let browser, context, errors;
  test.beforeEach(async ({ playwright, browserName }, testInfo) => {
    test.skip(testInfo.project.name !== 'android-pixel-7' || browserName !== 'chromium', 'one engine is enough for these');
    process.env.PW_EXPERIMENTAL_SERVICE_WORKER_NETWORK_EVENTS = '1'; // lets context.route see the worker's requests
    browser = await playwright.chromium.launch();
    const { viewport, userAgent, deviceScaleFactor, isMobile, hasTouch } = testInfo.project.use;
    serve.files = null;
    context = await browser.newContext({ viewport, userAgent, deviceScaleFactor, isMobile, hasTouch, baseURL: 'http://127.0.0.1:' + server.address().port, serviceWorkers: 'allow' });
    errors = [];
    context.on('page', p => p.on('pageerror', err => errors.push(err.message)));
    await context.route(url => url.hostname !== '127.0.0.1' && url.hostname !== 'localhost', route => route.abort());
    await context.addInitScript(() => {
      if (location.origin === 'null' || localStorage.getItem('mt_logs')) return; // about:blank has no storage
      localStorage.setItem('mt_tour_complete', '1');
      localStorage.setItem('mt_onboarding_offered', '1');
      localStorage.setItem('mt_logs', JSON.stringify([{ date: '2025-01-02', entries: [{ id: 'a1', name: 'Porridge', meal: 'Breakfast', kcal: 300, protein: 10, carbs: 50, fat: 6 }] }]));
    });
  });
  test.afterEach(async () => {
    if (!browser) return;
    await browser.close();
    browser = null;
    expect(errors, 'uncaught errors on the page').toEqual([]);
  });
  const version = p => p.evaluate(() => (document.documentElement.innerHTML.match(/Version (\d{4}-\d\d-\d\d\.\d+)/) || [])[1]);
  const storage = p => p.evaluate(() => { const o = {}; for (let i = 0; i < localStorage.length; i++) o[localStorage.key(i)] = localStorage.getItem(localStorage.key(i)); return o; });
  // A small server of the app's files with GitHub Pages' headers. While `serve.files` is set it
  // serves those in place of the page and the worker (the browser's update check for a worker
  // does not go through context.route, so a test server of its own is needed).
  const serve = { files: null };
  let server;
  test.beforeAll(async () => {
    const TYPES = { '.html': 'text/html', '.js': 'application/javascript', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };
    server = require('http').createServer((req, res) => {
      const p = new URL(req.url, 'http://x').pathname;
      const file = p.endsWith('/') ? p + 'index.html' : p;
      let body;
      if (serve.files && (file === '/index.html' || file === '/sw.js')) body = serve.files[file === '/sw.js' ? 'sw' : 'page'];
      else { const f = path.join(ROOT, file); if (f.startsWith(ROOT + path.sep) && fs.existsSync(f) && fs.statSync(f).isFile()) body = fs.readFileSync(f); }
      if (body === undefined) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'max-age=600' });
      res.end(body);
    });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
  });
  test.afterAll(() => server && server.close());

  // The worker in charge answers with its version; none is left waiting; only its cache is left
  const inCharge = p => p.evaluate(async () => {
    const r = await navigator.serviceWorker.getRegistration();
    const c = navigator.serviceWorker.controller;
    const answer = c && await new Promise(res => {
      navigator.serviceWorker.addEventListener('message', e => res(e.data.version), { once: true });
      c.postMessage({ type: 'version' });
      setTimeout(() => res('no answer'), 1000);
    });
    return { waiting: !!r.waiting, worker: answer, caches: (await caches.keys()).filter(k => !k.includes('-lib-')) }; // library caches are kept
  });

  test('a first visit installs the app for offline use without reloading', async () => {
    const page = await context.newPage();
    let loads = 0;
    page.on('load', () => loads++);
    await page.goto('/');
    await page.waitForFunction(() => navigator.serviceWorker.controller);
    await page.waitForTimeout(1500);
    expect(loads).toBe(1);
    expect(await inCharge(page)).toEqual({ waiting: false, worker: CURRENT, caches: ['macro-tracker-' + CURRENT] });
  });

  // The live app before December 2026 reloads its page when a new worker installs and again when
  // one takes over. A new worker that took over at once made those reloads cut each other off:
  // the app froze, or the new worker was left waiting. The old page and worker come from
  // tests/fixtures (their update code, unchanged, stored as .txt).
  test('updating from the version live before December 2026 reloads once and the new version takes over', async () => {
    serve.files = { page: fs.readFileSync(path.join(OLD, 'index.html.txt')), sw: fs.readFileSync(path.join(OLD, 'sw.js.txt')) };
    const page = await context.newPage();
    await page.goto('/');
    await page.waitForFunction(() => navigator.serviceWorker.controller);
    await page.waitForTimeout(500); // the old page reloads itself once its first worker takes over
    await page.goto('/'); // the old app, opened again
    expect(await page.evaluate(() => caches.keys())).toEqual(['macro-tracker-2026-10-08.1']);
    const before = await storage(page);
    const kept = async p => { const now = await storage(p); return Object.fromEntries(Object.keys(before).map(k => [k, now[k]])); };
    let loads = 0;
    page.on('load', () => loads++);

    serve.files = null; // this version is published; the open app looks for it
    await page.evaluate(() => navigator.serviceWorker.getRegistration().then(r => r.update()));
    await expect.poll(() => version(page).catch(() => null), { timeout: 10000 }).toBe(CURRENT);
    await expect.poll(() => inCharge(page), { timeout: 10000 }).toEqual({ waiting: false, worker: CURRENT, caches: ['macro-tracker-' + CURRENT] });
    await page.waitForTimeout(1000);
    expect(loads).toBe(1);
    expect(await kept(page)).toEqual(before); // what was saved is untouched

    // Opening the app again is quick and gives this version
    await page.close();
    const again = await context.newPage();
    const t = Date.now();
    await again.goto('/', { waitUntil: 'domcontentloaded' });
    expect(Date.now() - t).toBeLessThan(2000);
    expect(await version(again)).toBe(CURRENT);
    expect(await kept(again)).toEqual(before);
  });

  test('the next update after this version reloads the open app once, by itself', async () => {
    const next = CURRENT.replace(/\.(\d+)$/, (m, n) => '.' + (Number(n) + 1));
    const bump = f => fs.readFileSync(path.join(ROOT, f), 'utf8').split(CURRENT).join(next);
    const page = await context.newPage();
    await page.goto('/');
    await page.waitForFunction(() => navigator.serviceWorker.controller);
    await page.goto('/');
    const before = await storage(page);
    let loads = 0;
    page.on('load', () => loads++);

    serve.files = { page: bump('index.html'), sw: bump('sw.js') };
    await page.evaluate(() => navigator.serviceWorker.getRegistration().then(r => r.update()));
    await expect.poll(() => version(page).catch(() => null), { timeout: 10000 }).toBe(next);
    await expect.poll(() => inCharge(page), { timeout: 10000 }).toEqual({ waiting: false, worker: next, caches: ['macro-tracker-' + next] });
    await page.waitForTimeout(4000); // past the moment a page asks a waiting worker to take over
    expect(loads).toBe(1);
    const now = await storage(page);
    expect(Object.fromEntries(Object.keys(before).map(k => [k, now[k]]))).toEqual(before);
  });

  // GitHub Pages' cache can serve the old page after the new worker. The page then reloads once
  // for the newer worker, gets the old page again, and must stop there rather than loop.
  test('an old copy of the page under a newer worker reloads once, not in a loop', async () => {
    const next = CURRENT.replace(/\.(\d+)$/, (m, n) => '.' + (Number(n) + 1));
    const page = await context.newPage();
    await page.goto('/');
    await page.waitForFunction(() => navigator.serviceWorker.controller);
    await page.goto('/');
    let loads = 0;
    page.on('load', () => loads++);

    serve.files = { page: fs.readFileSync(path.join(ROOT, 'index.html')), sw: fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8').split(CURRENT).join(next) };
    await page.evaluate(() => navigator.serviceWorker.getRegistration().then(r => r.update()));
    await expect.poll(() => loads, { timeout: 10000 }).toBe(1);
    await page.waitForLoadState();
    await page.evaluate(() => navigator.serviceWorker.getRegistration().then(r => r.update())); // later checks change nothing
    await page.waitForTimeout(5000);
    // (not inCharge: asking the version here would make this old page reload again, as it should)
    expect(await page.evaluate(async () => [!!(await navigator.serviceWorker.getRegistration()).waiting, await caches.keys()])).toEqual([false, ['macro-tracker-' + next]]);
    expect(loads).toBe(1);
    expect(await version(page)).toBe(CURRENT);
  });

  // A worker of this version can be left waiting behind the live one (the live page's reload got
  // the old page again). The next version must still wait while the live version is in charge,
  // even though the waiting worker's cache has the entry that says "safe to take over".
  test('the next version waits while the live version is in charge, even with this version left waiting', async () => {
    const OLD_PAGE = fs.readFileSync(path.join(OLD, 'index.html.txt'));
    const next = CURRENT.replace(/\.(\d+)$/, (m, n) => '.' + (Number(n) + 1));
    serve.files = { page: OLD_PAGE, sw: fs.readFileSync(path.join(OLD, 'sw.js.txt')) };
    const page = await context.newPage();
    await page.goto('/');
    await page.waitForFunction(() => navigator.serviceWorker.controller);
    await page.waitForTimeout(500);
    await page.goto('/');
    const state = p => p.evaluate(async () => { const r = await navigator.serviceWorker.getRegistration(); return { live: /2026-10-08\.1/.test(document.body.textContent), waiting: !!r.waiting, caches: (await caches.keys()).sort() }; });

    serve.files = { page: OLD_PAGE, sw: fs.readFileSync(path.join(ROOT, 'sw.js')) }; // this version's worker, the old page still served
    await page.evaluate(() => navigator.serviceWorker.getRegistration().then(r => r.update()));
    await expect.poll(() => state(page).catch(() => null), { timeout: 10000 }).toEqual({ live: true, waiting: true, caches: ['macro-tracker-2026-10-08.1', 'macro-tracker-' + CURRENT].sort() });

    serve.files = { page: OLD_PAGE, sw: fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8').split(CURRENT).join(next) };
    await page.evaluate(() => navigator.serviceWorker.getRegistration().then(r => r.update())).catch(() => {});
    await page.waitForTimeout(3000);
    expect(await state(page)).toEqual({ live: true, waiting: true, caches: ['macro-tracker-2026-10-08.1', 'macro-tracker-' + CURRENT, 'macro-tracker-' + next].sort() });
  });
});

// ─── Dates: the user's local calendar day (UK clock, faked time) ─────────────
// Not about screen size, so these run on one phone project only.

const DAY_PROJECT = 'android-pixel-7';

// Seeds storage once per tab, like seedReturningUser, plus any extra mt_* keys.
async function seedWith(page, extra) {
  await page.addInitScript(({ targets, extra }) => {
    if (!location.protocol.startsWith('http') || sessionStorage.getItem('mt_test_seeded')) return;
    sessionStorage.setItem('mt_test_seeded', '1');
    localStorage.setItem('mt_tour_complete', '1');
    localStorage.setItem('mt_settings', JSON.stringify(targets));
    for (const [k, v] of Object.entries(extra)) localStorage.setItem(k, JSON.stringify(v));
  }, { targets: TARGETS, extra });
}

function stored(page, key) {
  return page.evaluate(k => JSON.parse(localStorage.getItem(k)), key);
}

function dayWith(date, kcal) {
  return { date, notes: '', entries: [{ id: 'e' + date, name: 'Seeded ' + date, meal: 'Lunch', kcal, protein: 10, carbs: 10, fat: 10 }] };
}

test.describe('dates in Europe/London', () => {
  test.use({ timezoneId: 'Europe/London' });
  test.beforeEach(async ({}, testInfo) => {
    test.skip(testInfo.project.name !== DAY_PROJECT, 'date logic does not depend on screen size');
  });

  test('00:30 on a July day logs to that local day', async ({ page }) => {
    await page.clock.install({ time: new Date('2026-07-15T00:30:00+01:00') });
    await seedWith(page, {});
    await page.goto('/');
    await expect(page.locator('#today-date-label')).toHaveText('Today');
    await quickAdd(page, SNACK);
    await openView(page, 'Today');
    await page.locator('#water-card').getByRole('button', { name: '+250ml' }).click();
    expect((await stored(page, 'mt_logs')).map(d => d.date)).toEqual(['2026-07-15']);
    expect(await stored(page, 'mt_water_log')).toEqual({ '2026-07-15': 250 });
    expect(Object.keys(await stored(page, 'mt_daily_targets'))).toEqual(['2026-07-15']);
  });

  test('left open across midnight, logging lands on the new day', async ({ page }) => {
    await page.clock.install({ time: new Date('2026-12-01T23:50:00Z') });
    await seedWith(page, {});
    await page.goto('/');
    await expect(page.locator('#today-date-label')).toHaveText('Today');
    await page.clock.fastForward('08:20:00'); // 08:10 on 2 Dec, no reload
    await quickAdd(page, SNACK);
    await openView(page, 'Today');
    await expect(page.locator('#today-date-label')).toHaveText('Today');
    await expectLoggedToday(page, SNACK);
    expect((await stored(page, 'mt_logs')).map(d => d.date)).toEqual(['2026-12-02']);
    expect(await stored(page, 'mt_daily_targets')).toHaveProperty('2026-12-02');

    // Someone deliberately looking at another day is not moved at the next midnight.
    await page.evaluate(() => calSelectDate('2026-11-28'));
    const label = await page.locator('#today-date-label').textContent();
    await page.clock.fastForward('24:00:00');
    await openView(page, 'Today');
    await expect(page.locator('#today-date-label')).toHaveText(label);
    expect(await stored(page, 'mt_daily_targets')).toHaveProperty('2026-12-03');
  });

  test('midnight does not wipe a weight being typed, and it saves to the day shown', async ({ page }) => {
    await page.clock.install({ time: new Date('2026-12-01T23:58:00Z') });
    await seedWith(page, {});
    await page.goto('/');
    await page.locator('#weight-today-input').focus();
    await page.keyboard.type('72.5');
    await page.clock.runFor(180000); // past midnight while still typing
    await expect(page.locator('#weight-today-input')).toHaveValue('72.5');
    await page.keyboard.press('Tab');
    expect(await stored(page, 'mt_weight_log')).toEqual([{ date: '2026-12-01', weight: 72.5 }]);
    await page.clock.runFor(60000); // the next check, now nothing is being typed
    await expect(page.locator('#today-date-label')).toHaveText('Today');
    await expect(page.locator('#weight-today-input')).toHaveValue('');
  });

  test('7-day average includes today in July, and the streak survives an empty morning', async ({ page }) => {
    await page.clock.install({ time: new Date('2026-07-15T12:00:00+01:00') });
    await seedWith(page, { mt_logs: [dayWith('2026-07-08', 3000), dayWith('2026-07-15', 1000)] });
    await page.goto('/');
    await expect(page.locator('#weekly-summary-body')).toContainText('1 days logged this week');
    await expect(page.locator('#weekly-summary-body .week-val').first()).toHaveText('1000');

    await page.evaluate(() => {
      localStorage.setItem('mt_logs', JSON.stringify(['2026-07-12', '2026-07-13', '2026-07-14'].map(date => (
        { date, entries: [{ id: date, name: 'x', meal: 'Lunch', kcal: 500 }] }))));
      renderToday();
    });
    await expect(page.locator('#streak-badge')).toBeVisible();
    await expect(page.locator('#streak-badge')).toContainText('3 days');
  });

  test('Trends includes today on 10 April and keeps 25 October', async ({ page }) => {
    const oct = Array.from({ length: 22 }, (_, i) => dayWith(`2026-10-${String(10 + i).padStart(2, '0')}`, 1000 + i));
    await page.clock.install({ time: new Date('2026-04-10T12:00:00+01:00') });
    await seedWith(page, { mt_logs: oct });
    await page.goto('/');
    const april = await page.evaluate(() => getTrendsData().map(d => d.date));
    expect(april).toHaveLength(30);
    expect(april[0]).toBe('2026-03-12');
    expect(april[29]).toBe('2026-04-10');

    await page.clock.setSystemTime(new Date('2026-11-10T12:00:00Z'));
    const nov = await page.evaluate(() => getTrendsData());
    expect(nov).toHaveLength(30);
    expect(nov[0].date).toBe('2026-10-12');
    expect(nov[29].date).toBe('2026-11-10');
    expect(nov.find(d => d.date === '2026-10-25')).toMatchObject({ kcal: 1015 });
  });

  test('viewing yesterday shows and adds to yesterday\'s water and exercise', async ({ page }) => {
    await page.clock.install({ time: new Date('2026-12-01T12:00:00Z') });
    await seedWith(page, {
      mt_logs: [dayWith('2026-11-30', 1000)],
      mt_water_log: { '2026-11-30': 750, '2026-12-01': 250 },
      mt_exercise_log: [{ id: 'run1', date: '2026-12-01', name: 'Run', duration_min: 30, kcal_burned: 500 }],
    });
    await page.goto('/');
    await expect(page.locator('#water-display')).toHaveText('250 / 2000 ml');
    await page.evaluate(() => calSelectDate('2026-11-30'));
    await expect(page.locator('#today-date-label')).not.toHaveText('Today');
    await expect(page.locator('#water-display')).toHaveText('750 / 2000 ml');
    await expect(page.locator('#exercise-list')).toContainText('No exercise logged yet');
    await expect(page.locator('#net-kcal-display')).toBeHidden();

    await page.locator('#water-card').getByRole('button', { name: '+250ml' }).click();
    await expect(page.locator('#water-display')).toHaveText('1000 / 2000 ml');
    expect(await stored(page, 'mt_water_log')).toEqual({ '2026-11-30': 1000, '2026-12-01': 250 });

    await page.locator('#exercise-card').getByRole('button', { name: '+ Add' }).click();
    await page.fill('#ex-name', 'Walk');
    await page.fill('#ex-kcal', '200');
    await page.locator('#exercise-modal').getByRole('button', { name: 'Add Exercise', exact: true }).click();
    await expect(page.locator('#net-kcal-display')).toContainText('Net: 800 kcal');
    expect((await stored(page, 'mt_exercise_log')).map(e => e.date)).toEqual(['2026-12-01', '2026-11-30']);
  });

  test('a fast started at 20:00 can be ended at 12:00 the next day', async ({ page }) => {
    await page.clock.install({ time: new Date('2026-12-01T20:00:00Z') });
    await seedWith(page, { mt_if_settings: { enabled: true, windowHours: 8, startHour: 12 } });
    await page.goto('/');
    await openView(page, 'Fasting');
    const btn = page.locator('#if-log-btn');
    await expect(btn).toHaveText('Start fast now');
    await btn.click();
    await expect(btn).toHaveText('End fast');

    await page.clock.fastForward('16:00:00'); // 12:00 on 2 Dec
    await openView(page, 'Today');
    await openView(page, 'Fasting');
    await expect(btn).toHaveText(/^End fast \(started/);
    await expect(page.locator('#if-history-chips .if-day-dot.broken')).toHaveCount(0);
    await btn.click();
    await expect(btn).toHaveText('Start fast now');
    const log = await stored(page, 'mt_if_log');
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ date: '2026-12-01', completed: true });
    expect(log[0].fastEnd).toBeTruthy();
    await expect(page.locator('#if-history-chips .if-day-dot.completed')).toHaveCount(1);
  });

  test('an "End fast" button left on screen past the 48-hour limit does not start a new fast', async ({ page }) => {
    await page.clock.install({ time: new Date('2026-12-01T20:00:00Z') });
    await seedWith(page, { mt_if_settings: { enabled: true, windowHours: 8, startHour: 12 } });
    await page.goto('/');
    await openView(page, 'Fasting');
    const btn = page.locator('#if-log-btn');
    await btn.click();
    await page.clock.fastForward('47:00:00');
    await openView(page, 'Today');
    await openView(page, 'Fasting');
    await expect(btn).toHaveText(/^End fast/);
    await page.clock.fastForward('02:00:00'); // now 49 hours, button not redrawn
    await btn.click();
    await expect(btn).toHaveText('Start fast now');
    expect(await stored(page, 'mt_if_log')).toHaveLength(1);
  });
});
