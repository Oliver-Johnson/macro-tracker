// Smoke tests for Macrolog. They drive the real UI on every device in
// playwright.config.js and only need a static server (no camera, no network).
const fs = require('fs');
const path = require('path');
const { test: base, expect } = require('playwright/test');
const { LAYOUT_PROBLEMS } = require('./helpers/layout');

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

// Which test devices (tests/playwright.config.js) run what. A test that does not depend on the
// screen runs once per engine, on that engine's main phone: Chrome on Android, Safari on iPhone
// and Firefox on Android. A test that sets its own screen sizes runs on one phone per engine
// too. Mouse-and-keyboard tests run on one computer per engine.
const ENGINE_PHONES = ['android-pixel-7', 'iphone-15-pro-max', 'firefox-android'];
const SIZING_PHONES = ['android-galaxy-s8', 'iphone-se', 'firefox-android'];
const COMPUTERS = ['desktop-chrome', 'desktop-safari', 'desktop-firefox'];
const onEnginePhone = testInfo => ENGINE_PHONES.includes(testInfo.project.name);
const onSizingPhone = testInfo => SIZING_PHONES.includes(testInfo.project.name);
const onComputer = testInfo => COMPUTERS.includes(testInfo.project.name);

// Content-Security-Policy: every test fails on a violation. Each page reports its violations to
// the console, and the browser logs its own "Refused to ..." line, which also covers workers.
const CSP_MESSAGE = /Content Security Policy|CSP violation/i;
async function watchCsp(context, violations) {
  await context.addInitScript(() => addEventListener('securitypolicyviolation', e =>
    console.error('CSP violation: ' + e.violatedDirective + ' blocked ' + (e.blockedURI || '(inline)') + ' at ' + e.sourceFile + ':' + e.lineNumber), true));
  const onConsole = m => { if (CSP_MESSAGE.test(m.text())) violations.push(m.text()); };
  const watchPage = p => {
    p.on('console', onConsole);
    p.on('worker', w => { if (typeof w.on === 'function') w.on('console', onConsole); });
  };
  context.pages().forEach(watchPage);
  context.on('page', watchPage);
}

const test = base.extend({
  // Abort every request that is not to the local test server (CDNs, Open Food
  // Facts, USDA, AI providers) so runs behave the same locally and in CI.
  // WebKit also routes blob: URLs (no hostname), so only http(s) is checked.
  context: async ({ context }, use) => {
    await context.route(
      url => url.protocol.startsWith('http') && url.hostname !== '127.0.0.1' && url.hostname !== 'localhost',
      route => route.abort(),
    );
    await use(context);
  },
  cspViolations: [async ({ context }, use) => {
    const violations = [];
    await watchCsp(context, violations);
    await use(violations);
    expect(violations, 'Content-Security-Policy violations').toEqual([]);
  }, { auto: true }],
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

// Serves the barcode reader (ZXing) from node_modules, as unpkg is blocked; skips the test when it is not installed
async function serveZxing(page) {
  // Since master #30 the barcode reader ships in vendor/ and is loaded when first needed
  expect(await page.evaluate(() => ensureZXing())).toBe(true);
  await expect.poll(() => page.evaluate(() => typeof ZXing)).toBe('object');
}
const BARCODE_PHOTO = path.join(__dirname, 'fixtures', 'barcode-photo.jpg');

// ─── Brand-new user ──────────────────────────────────────────────────────────

test('fresh load shows the welcome screen with nothing broken', async ({ page }) => {
  await page.goto('/');

  const welcome = page.locator('#tour-welcome-backdrop');
  await expect(welcome).toHaveClass(/\bopen\b/);
  await expect(welcome.getByText('Macro Tracker')).toBeVisible();
  for (const label of ['Start Tour', 'Skip Tutorial']) {
    const btn = welcome.getByRole('button', { name: label });
    await expect(btn).toBeVisible();
    // A phone held sideways is too short for the whole card; upright, it must fit without scrolling
    const vp = page.viewportSize();
    if (vp.width > vp.height) await btn.scrollIntoViewIfNeeded();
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

  // Computers rarely have a camera to hand, so Log Food opens on Search there; phones and tablets keep Scan.
  test('Log Food opens on Search on desktop and on Scan elsewhere', async ({ page, isMobile }) => {
    const desktop = !isMobile && page.viewportSize().width >= 1024;
    await openView(page, 'Log Food');
    const active = page.locator('#view-log .tab.active');
    if (desktop) {
      await expect(active).toHaveText(/Search/);
      await expect(page.locator('#log-search')).toBeVisible();
      await expect(page.locator('#search-input')).toBeFocused();
    } else {
      await expect(active).toHaveText(/Scan/);
      await expect(page.locator('#log-scan')).toBeVisible();
    }
  });

  test('desktop Log Food, Settings and Fasting use two columns', async ({ page, isMobile }) => {
    test.skip(isMobile || page.viewportSize().width < 1024, 'desktop layout only');
    const besides = async (left, right, what) => {
      const l = await page.locator(left).boundingBox();
      const r = await page.locator(right).boundingBox();
      expect(r.x, `${what}: right column starts left of the main column's edge`).toBeGreaterThanOrEqual(l.x + l.width);
      expect(Math.abs(r.y - l.y), `${what}: columns don't start level`).toBeLessThan(2);
    };
    await openView(page, 'Log Food');
    await besides('#log-search > .field', '#frequent-foods', 'Log Food search');
    await openView(page, 'Settings');
    await besides('.settings-main', '.settings-side', 'Settings');
    await openView(page, 'Fasting');
    await besides('#if-status-card', '#if-protocol-card', 'Fasting');
  });

  test('Enter adds a food to a recipe', async ({ page }) => {
    await openView(page, 'Recipes');
    await page.locator('#view-recipes').getByRole('button', { name: '+ New' }).click();
    const sheet = page.locator('#ingredient-modal');
    await page.locator('#recipe-edit-modal').getByRole('button', { name: '+ Search' }).click();
    await page.fill('#ing-search', 'banana');
    await page.press('#ing-search', 'Enter'); // searches; the generic foods need no network
    await expect(sheet).toHaveClass(/\bopen\b/);
    await page.locator('#ing-search-results .result-item').first().click();
    await page.fill('#ing-weight-final', '120');
    await page.press('#ing-weight-final', 'Enter');
    await expect(sheet).not.toHaveClass(/\bopen\b/);
    await expect(page.locator('#recipe-ingredients-list .ingredient-row')).toHaveCount(1);
    await expect(page.locator('#recipe-ingredients-list .ingredient-row input').first()).toHaveValue('120');

    await page.locator('#recipe-edit-modal').getByRole('button', { name: '+ Manual' }).click();
    await page.fill('#ing-name', 'Smoke tomatoes');
    await page.fill('#ing-kcal', '18'); // Enter only adds once name and calories are filled
    await page.fill('#ing-weight', '400');
    await page.press('#ing-weight', 'Enter');
    await expect(sheet).not.toHaveClass(/\bopen\b/);
    await expect(page.locator('#recipe-ingredients-list .ingredient-row')).toHaveCount(2);
    await expect(page.locator('#recipe-ingredients-list')).toContainText('Smoke tomatoes');
  });

  // Enter (or a phone's Go key) after a manual ingredient's name used to add it at 100 g and 0 kcal
  test('Enter on the manual ingredient form moves on until name and calories are filled', async ({ page }, testInfo) => {
    test.skip(!['android-pixel-7', 'desktop-chrome'].includes(testInfo.project.name), 'checked on one phone and one computer');
    await openView(page, 'Recipes');
    await page.locator('#view-recipes').getByRole('button', { name: '+ New' }).click();
    await page.locator('#recipe-edit-modal').getByRole('button', { name: '+ Manual' }).click();
    const sheet = page.locator('#ingredient-modal');
    await page.fill('#ing-name', 'Olive oil');
    // Typing in an IME (Chinese, Japanese) sends Enter to confirm a word: ignored
    await page.evaluate(() => {
      const ev = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
      Object.defineProperty(ev, 'keyCode', { value: 229 });
      document.getElementById('ing-name').dispatchEvent(ev);
    });
    await expect(page.locator('#ing-name')).toBeFocused();
    await page.press('#ing-name', 'Enter');
    await expect(sheet).toHaveClass(/\bopen\b/);
    await expect(page.locator('#ing-kcal')).toBeFocused();
    // From the last field without calories: says what is missing and goes there
    await page.press('#ing-weight', 'Enter');
    await expect(page.locator('#toast')).toHaveText('Enter calories per 100g');
    await expect(page.locator('#ing-kcal')).toBeFocused();
    await expect(sheet).toHaveClass(/\bopen\b/);
    await page.keyboard.type('884');
    await page.keyboard.press('Enter');
    await expect(page.locator('#ing-prot')).toBeFocused(); // next empty field
    await page.fill('#ing-weight', '15');
    await page.focus('#ing-prot');
    for (const id of ['#ing-carb', '#ing-fat', '#ing-weight']) {
      await page.keyboard.press('Enter');
      await expect(page.locator(id)).toBeFocused();
    }
    await expect(page.locator('#recipe-ingredients-list .ingredient-row')).toHaveCount(0);
    await page.keyboard.press('Enter');
    await expect(sheet).not.toHaveClass(/\bopen\b/);
    await expect(page.locator('#recipe-ingredients-list .ingredient-row')).toHaveCount(1);
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('mt_recipe_draft')).ingredients))
      .toEqual([{ name: 'Olive oil', weight: 15, kcal: 884, protein: 0, carbs: 0, fat: 0 }]);
  });

  // Today is only part-logged, so it is left out of the averages until it is over
  test('Trends averages leave out today, and thin weeks are drawn paler', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'android-pixel-7', 'chart data, checked on one device');
    await page.evaluate(() => {
      const logs = [], today = todayKey();
      const day = (n, kcal) => {
        const d = new Date(today); d.setUTCDate(d.getUTCDate() - n);
        logs.push({ date: d.toISOString().slice(0, 10), entries: [{ id: 'e' + n, name: 'Food', weight: 100, kcal, protein: 150, carbs: 200, fat: 66, meal: 'Lunch' }] });
      };
      for (let n = 200; n > 60; n--) if (n % 9 === 0) day(n, 2000); // older weeks: one day logged in each
      for (let n = 60; n > 0; n--) day(n, 2000);                     // the last 60 days: every day
      day(0, 300);                                                    // today so far: breakfast only
      localStorage.setItem('mt_logs', JSON.stringify(logs));
    });
    await page.reload();
    const r = await page.evaluate(() => {
      trendsRange = '1m'; const daily = getTrendsData();
      trendsRange = '6m'; const weeks = trendsByWeek(getTrendsData());
      trendsRange = '1y'; const year = getTrendsData(), yearWeeks = trendsByWeek(year);
      const last = weeks[weeks.length - 1];
      trendsRange = '1m';
      return { avg7Today: Math.round(daily[daily.length - 1].avg7), lastWeek: Math.round(last.kcal), lastWeekDays: last.daysLogged,
        yearDays: year.length, yearWeeks: yearWeeks.length, firstWeekDays: (new Date(yearWeeks[0].endDate) - new Date(yearWeeks[0].date)) / 864e5 + 1 };
    });
    expect(r).toEqual({ avg7Today: 2000, lastWeek: 2000, lastWeekDays: 6, yearDays: 365, yearWeeks: 52, firstWeekDays: 8 });

    await openView(page, 'Trends');
    await expect(page.locator('#trends-legend-today')).toHaveText('Today joins the 7-day average tomorrow.');
    await page.click('#trends-pill-6m');
    await expect(page.locator('#trends-legend-today')).toContainText('Paler bars: fewer days logged');
    const opacities = await page.locator('#trends-svg .trends-bar').evaluateAll(els => [...new Set(els.map(e => e.getAttribute('opacity')))].sort());
    expect(opacities[0], 'a week with one day logged').toBe('0.4');
    expect(opacities[opacities.length - 1], 'a full week').toBe('0.85');
  });

  // ─── Recipe drafts (storage only, so one device is enough) ───
  test.describe('recipe drafts', () => {
    test.beforeEach(async ({}, testInfo) => {
      // Storage behaviour, so one phone is enough; the save buttons are also checked on a computer
      const both = testInfo.title.startsWith('Save Recipe is always offered');
      test.skip(!['android-pixel-7', ...(both ? ['desktop-chrome'] : [])].includes(testInfo.project.name), 'checked on one device');
    });
    const stored = page => page.evaluate(() => JSON.parse(localStorage.getItem('mt_recipes') || '[]'));
    const FINISHED = { id: 'fin1', name: 'Family chilli', totalWeight: 1200,
      ingredients: [{ name: 'Mince', weight: 500, kcal: 250, protein: 20, carbs: 0, fat: 18 }],
      totalNutrition: { kcal: 1250, protein: 100, carbs: 0, fat: 90 } };
    async function seedRecipes(page, recipes) {
      await page.evaluate(r => localStorage.setItem('mt_recipes', JSON.stringify(r)), recipes);
      await page.reload();
      await openView(page, 'Recipes');
    }
    async function addManual(page, name, kcal, weight) {
      await page.locator('#recipe-edit-modal').getByRole('button', { name: '+ Manual' }).click();
      await page.fill('#ing-name', name);
      await page.fill('#ing-kcal', String(kcal));
      await page.fill('#ing-weight', String(weight));
      await page.locator('#ingredient-modal').getByRole('button', { name: 'Add', exact: true }).click();
      await expect(page.locator('#ingredient-modal')).not.toHaveClass(/\bopen\b/);
    }

    test('a reopened draft keeps every change and its pan weights through a reload', async ({ page }) => {
      await seedRecipes(page, [FINISHED]);
      await page.locator('#view-recipes').getByRole('button', { name: '+ New' }).click();
      await page.fill('#recipe-name-input', 'Lentil soup');
      await addManual(page, 'Rice', 130, 300);
      await page.locator('[onclick="toggleRecipePanCalc()"]').click();
      await page.fill('#recipe-pan-empty', '850');
      await page.click('#save-draft-btn');
      let recipes = await stored(page);
      expect(recipes).toHaveLength(2);
      const draft = recipes.find(r => r.draft);
      expect(draft).toMatchObject({ name: 'Lentil soup', draft: true, panEmpty: 850 });

      // Reopen after a reload: the pan weight is back; add an ingredient and reload without saving
      await page.reload();
      await openView(page, 'Recipes');
      await page.locator('.recipe-card', { hasText: 'Lentil soup' }).first().click();
      await expect(page.locator('#recipe-pan-empty')).toHaveValue('850');
      await expect(page.locator('#recipe-pan-empty')).toBeVisible();
      await addManual(page, 'Beans', 90, 400);
      await page.reload();
      recipes = await stored(page);
      expect(recipes).toHaveLength(2);
      const again = recipes.find(r => r.id === draft.id);
      expect(again).toMatchObject({ draft: true, panEmpty: 850 });
      expect(again.ingredients.map(i => i.name)).toEqual(['Rice', 'Beans']);
      expect(recipes.find(r => r.id === FINISHED.id)).toEqual(FINISHED);

      // A finished recipe opened next shows no stale pan weight and is never autosaved
      await openView(page, 'Recipes');
      await page.locator('.recipe-card', { hasText: 'Lentil soup' }).first().click();
      await expect(page.locator('#recipe-pan-empty')).toHaveValue('850');
      await page.evaluate(() => closeModal('recipe-edit-modal'));
      await page.locator('.recipe-card', { hasText: 'Family chilli' }).getByRole('button', { name: 'Edit' }).click();
      await expect(page.locator('#recipe-pan-empty')).toHaveValue('');
      await expect(page.locator('#recipe-pan-full')).toHaveValue('');
      await page.fill('#recipe-name-input', 'Family chilli changed');
      await addManual(page, 'Onion', 40, 100);
      await page.reload();
      expect((await stored(page)).find(r => r.id === FINISHED.id)).toEqual(FINISHED);
    });

    test('Save Recipe is always offered; Save as Draft never for a finished recipe', async ({ page }) => {
      await seedRecipes(page, [FINISHED]);
      const save = page.locator('#save-recipe-btn'), draftBtn = page.locator('#save-draft-btn');
      await page.locator('#view-recipes').getByRole('button', { name: '+ New' }).click();
      await expect(save).toBeVisible();
      await expect(draftBtn).toBeHidden();
      await addManual(page, 'Rice', 130, 300);
      await expect(draftBtn).toBeVisible();
      await save.click();
      await expect(page.locator('#toast')).toHaveText('Enter a recipe name');
      await page.fill('#recipe-name-input', 'Rice bowl');
      await save.click();
      await expect(page.locator('#toast')).toHaveText('Enter total cooked weight');
      // No name: the draft is still saved, as "Untitled recipe"
      await page.fill('#recipe-name-input', '');
      await draftBtn.click();
      expect((await stored(page)).find(r => r.draft)).toMatchObject({ name: 'Untitled recipe', draft: true });
      await page.locator('.recipe-card', { hasText: 'Untitled recipe' }).click();
      await expect(draftBtn).toBeVisible();
      await page.evaluate(() => closeModal('recipe-edit-modal'));

      // A finished recipe with its weight cleared: only Save Recipe, which says what is missing
      await page.locator('.recipe-card', { hasText: 'Family chilli' }).getByRole('button', { name: 'Edit' }).click();
      await page.fill('#recipe-total-weight', '');
      await expect(save).toBeVisible();
      await expect(draftBtn).toBeHidden();
      await save.click();
      await expect(page.locator('#toast')).toHaveText('Enter total cooked weight');
      await page.evaluate(() => saveRecipeAsDraft()); // even if called directly, nothing changes
      await page.reload();
      expect((await stored(page)).find(r => r.id === FINISHED.id)).toEqual(FINISHED);
    });

    test('the draft bin asks first and never deletes another recipe from a stale tab', async ({ page }) => {
      const DRAFT = { id: 'dr1', name: 'Half-built stew', draft: true, totalWeight: 0, savedAt: '2026-12-01T10:00:00.000Z',
        ingredients: [{ name: 'Carrot', weight: 200, kcal: 41, protein: 1, carbs: 10, fat: 0 }],
        totalNutrition: { kcal: 82, protein: 2, carbs: 20, fat: 0 } };
      const EMPTY_DRAFT = { ...DRAFT, id: 'dr2', name: 'Empty idea', ingredients: [], totalNutrition: { kcal: 0, protein: 0, carbs: 0, fat: 0 } };
      await seedRecipes(page, [DRAFT, FINISHED]);
      const bin = p => p.locator('.recipe-card', { hasText: 'Half-built stew' }).locator('[title="Delete draft"]');

      // Saying no keeps it
      let asked = '';
      page.once('dialog', d => { asked = d.message(); d.dismiss(); });
      await bin(page).click();
      expect(asked).toContain('Half-built stew');
      expect((await stored(page)).map(r => r.id)).toEqual(['dr1', 'fin1']);

      // A second tab deletes the draft; this tab still shows it and taps its bin
      const other = await page.context().newPage();
      await other.goto('/');
      await openView(other, 'Recipes');
      other.once('dialog', d => d.accept());
      await bin(other).click();
      expect((await stored(other)).map(r => r.id)).toEqual(['fin1']);
      await other.close();
      // Since master #27 the list redraws when another tab changes it, so the bin goes; a tap
      // already on its way when the list changed still deletes nothing
      await expect(bin(page)).toHaveCount(0);
      await page.evaluate(() => deleteDraftRecipe('dr1'));
      await expect(page.locator('#toast')).toContainText('Nothing was deleted');
      expect(await stored(page)).toEqual([FINISHED]);
      await expect(page.locator('.recipe-card')).toHaveCount(1);

      // A draft with no ingredients goes without a question
      await seedRecipes(page, [EMPTY_DRAFT, FINISHED]);
      await page.locator('.recipe-card', { hasText: 'Empty idea' }).locator('[title="Delete draft"]').click();
      await expect(page.locator('#toast')).toHaveText('Draft deleted');
      await page.reload();
      expect(await stored(page)).toEqual([FINISHED]);
    });

    test('a recipe with no cooked weight cannot be logged and never gives blank calories', async ({ page }) => {
      // What a draft looks like to a version that does not know about drafts
      const NO_WEIGHT = { id: 'nw1', name: 'Weightless stew', totalWeight: 0,
        ingredients: [{ name: 'Oats', weight: 100, kcal: 390, protein: 0, carbs: 10, fat: 0 }],
        totalNutrition: { kcal: 390, protein: 0, carbs: 10, fat: 0 } };
      await seedRecipes(page, [NO_WEIGHT, FINISHED]);
      // (fibre, sugar and sodium too since master #24)
      expect(await page.evaluate(r => recipeNutritionForWeight(r, 100), NO_WEIGHT))
        .toEqual({ kcal: 0, protein: 0, carbs: 0, fat: 0, fibre: 0, sugar: 0, sodium: 0 });
      await page.locator('.recipe-card', { hasText: 'Weightless stew' }).click();
      await expect(page.locator('#toast')).toContainText('no total cooked weight');
      await expect(page.locator('#recipe-log-modal')).not.toHaveClass(/\bopen\b/);
      expect(await page.evaluate(() => localStorage.getItem('mt_logs'))).toBeNull();
      // A normal recipe still opens its logging sheet
      await page.locator('.recipe-card', { hasText: 'Family chilli' }).click();
      await expect(page.locator('#recipe-log-modal')).toHaveClass(/\bopen\b/);
    });

    test('saving another recipe keeps the unsaved new recipe', async ({ page }) => {
      const DRAFT = { id: 'dr1', name: 'Half-built stew', draft: true, totalWeight: 0, ingredients: [],
        totalNutrition: { kcal: 0, protein: 0, carbs: 0, fat: 0 } };
      await seedRecipes(page, [DRAFT, FINISHED]);
      await page.locator('#view-recipes').getByRole('button', { name: '+ New' }).click();
      await page.fill('#recipe-name-input', 'Soup idea');
      await page.evaluate(() => closeModal('recipe-edit-modal'));
      const autosaved = () => page.evaluate(() => JSON.parse(localStorage.getItem('mt_recipe_draft') || 'null'));

      await page.locator('.recipe-card', { hasText: 'Family chilli' }).getByRole('button', { name: 'Edit' }).click();
      await expect(page.locator('#recipe-clear-draft-btn')).toBeHidden();
      await page.fill('#recipe-name-input', 'Family chilli v2');
      await page.click('#save-recipe-btn');
      await expect(page.locator('#toast')).toHaveText('Recipe saved!');
      expect(await autosaved()).toMatchObject({ name: 'Soup idea' });

      await page.locator('.recipe-card', { hasText: 'Half-built stew' }).click();
      await page.click('#save-draft-btn');
      await expect(page.locator('#toast')).toHaveText('Saved as draft');
      expect(await autosaved()).toMatchObject({ name: 'Soup idea' });
      await page.locator('#view-recipes').getByRole('button', { name: '+ New' }).click();
      await expect(page.locator('#recipe-name-input')).toHaveValue('Soup idea');
    });

    test('an empty-pan weight typed on its own is kept', async ({ page }) => {
      await openView(page, 'Recipes');
      await page.locator('#view-recipes').getByRole('button', { name: '+ New' }).click();
      await page.locator('[onclick="toggleRecipePanCalc()"]').click();
      await page.fill('#recipe-pan-empty', '700');
      await page.reload();
      expect(await page.evaluate(() => JSON.parse(localStorage.getItem('mt_recipe_draft')))).toMatchObject({ panEmpty: '700' });
      await openView(page, 'Recipes');
      await page.locator('#view-recipes').getByRole('button', { name: '+ New' }).click();
      await expect(page.locator('#recipe-pan-empty')).toHaveValue('700');
      await expect(page.locator('#recipe-pan-empty')).toBeVisible();
    });

    // ─── Drafts and two-way sync, against a stand-in sync server (page.route) ───
    // It answers like sync-server/server.py: GET gives the data and its revision (or
    // "unchanged"), PUT needs the revision it started from, and a recipe an upload
    // leaves out without a deletion marker is put back.
    async function stubSyncServer(page) {
      const srv = { data: null, rev: 0, puts: [] };
      await page.route('**/stub-sync/sync/state**', async route => {
        const req = route.request();
        const json = body => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
        if (req.method() === 'GET') {
          const asked = new URL(req.url()).searchParams.get('rev');
          if (srv.data && asked === String(srv.rev)) return json({ rev: String(srv.rev), unchanged: true });
          return json({ rev: String(srv.rev), data: srv.data || {} });
        }
        const { baseRev, data } = JSON.parse(req.postData());
        if (baseRev !== String(srv.rev)) return route.fulfill({ status: 409, contentType: 'application/json', body: '{}' });
        srv.puts.push(data);
        const marked = (data._deleted && data._deleted.recipes) || {};
        let restored = 0;
        for (const r of (srv.data && srv.data.recipes) || []) {
          if (!data.recipes.some(x => x.id === r.id) && !marked[r.id]) { data.recipes.push(r); restored++; }
        }
        const seq = ((srv.data && srv.data._sync && srv.data._sync.seq) || 0) + 1;
        data._sync = Object.assign({}, data._sync, { id: 'stub-server', seq });
        srv.data = data;
        srv.rev++;
        return json({ rev: String(srv.rev), id: 'stub-server', seq, restored });
      });
      return srv;
    }
    const settleSync = page => page.waitForFunction(() => !syncInFlight && !syncTimer, null, { timeout: 15000 });
    async function syncOnce(page) {
      await settleSync(page);
      await page.evaluate(() => syncNow());
      await settleSync(page);
    }
    async function seedSynced(page, recipes) {
      await page.evaluate(r => {
        localStorage.setItem('mt_recipes', JSON.stringify(r));
        localStorage.setItem('syncServerUrl', location.origin + '/stub-sync');
      }, recipes);
      await page.reload();
      await settleSync(page); // the app syncs as it opens
      await openView(page, 'Recipes');
    }
    const DRAFT_SYNC = { id: 'dr1', name: 'Half-built stew', draft: true, totalWeight: 0, savedAt: '2026-12-01T10:00:00.000Z',
      ingredients: [{ name: 'Carrot', weight: 200, kcal: 41, protein: 1, carbs: 10, fat: 0 }],
      totalNutrition: { kcal: 82, protein: 2, carbs: 20, fat: 0 } };

    test('a draft deleted with the bin is deleted everywhere by two-way sync and does not come back', async ({ page }) => {
      const srv = await stubSyncServer(page);
      await seedSynced(page, [DRAFT_SYNC, FINISHED]);
      await syncOnce(page);
      expect(srv.data.recipes.map(r => r.id).sort()).toEqual(['dr1', 'fin1']);

      page.once('dialog', d => d.accept());
      await page.locator('.recipe-card', { hasText: 'Half-built stew' }).locator('[title="Delete draft"]').click();
      await expect(page.locator('#toast')).toHaveText('Draft deleted');
      // Noted as a delete-button deletion, like every other recipe deletion
      expect(await page.evaluate(() => Object.keys(LS.get(SYNC_BASE_KEY).ui.recipes))).toEqual(['dr1']);

      await syncOnce(page);
      expect(srv.data._deleted.recipes.dr1).toMatchObject({ ui: 1 });
      expect(srv.data.recipes.map(r => r.id)).toEqual(['fin1']);
      expect((await stored(page)).map(r => r.id)).toEqual(['fin1']);

      // Later syncs (one after reopening the app) leave it deleted
      await page.reload();
      await settleSync(page);
      await syncOnce(page);
      expect((await stored(page)).map(r => r.id)).toEqual(['fin1']);
      expect(srv.data.recipes.map(r => r.id)).toEqual(['fin1']);
      await openView(page, 'Recipes');
      await expect(page.locator('.recipe-card', { hasText: 'Half-built stew' })).toHaveCount(0);
    });

    test('typing in a reopened draft uploads once when typing stops, not on every key', async ({ page }) => {
      const srv = await stubSyncServer(page);
      await seedSynced(page, [DRAFT_SYNC, FINISHED]);
      await syncOnce(page);
      const before = srv.puts.length;
      await page.locator('.recipe-card', { hasText: 'Half-built stew' }).getByRole('button', { name: 'Edit' }).click();
      await page.locator('#recipe-name-input').press('End');
      await page.locator('#recipe-name-input').pressSequentially(' with leeks', { delay: 80 });
      // Every key autosaved into the draft's own record...
      expect((await stored(page)).find(r => r.id === 'dr1').name).toBe('Half-built stew with leeks');
      // ...but nothing was uploaded while typing
      expect(srv.puts.length).toBe(before);
      await settleSync(page);
      expect(srv.puts.length).toBe(before + 1);
      // The upload carries the edit like any other recipe edit
      expect(srv.data.recipes.find(r => r.id === 'dr1')).toMatchObject({ name: 'Half-built stew with leeks', draft: true });
    });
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
        await page.locator('#log-manual').getByRole('button', { name: 'Log', exact: true }).click();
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
        await page.getByRole('button', { name: 'Recalculate targets' }).click();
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

  // Desktops rarely have a camera, so a barcode can be read from a photo instead. The
  // reader (ZXing) normally comes from unpkg, which these tests block, so it is served from
  // node_modules when installed (CI installs it alongside Playwright).
  test('a barcode photo or typed barcode logs a product without a camera', async ({ page }) => {
    let zxing;
    try { zxing = fs.readFileSync(require.resolve('@zxing/library/umd/index.min.js')); }
    catch (e) { test.skip(true, 'npm install --no-save @zxing/library@0.23.0 to run this test'); }
    await page.route(/unpkg\.com\/@zxing\/library/, route =>
      route.fulfill({ body: zxing, contentType: 'application/javascript' }));
    // Open Food Facts is blocked too, so the lookup falls back to the barcode cache.
    const code = '5000112637922';
    await page.evaluate(code => localStorage.setItem('mt_barcode_cache', JSON.stringify({
      [code]: { name: 'Smoke test beans', kcal: 80, protein: 5, carbs: 12, fat: 0.5, defaultWeight: 200, barcode: code },
    })), code);
    await page.reload();
    await openView(page, 'Log Food');
    // Desktop layouts may open Log Food on Search, so pick the Scan tab first
    await page.locator('#view-log .tabs').getByRole('button', { name: /Scan/ }).click();

    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      page.getByRole('button', { name: /Barcode from Image/ }).click(),
    ]);
    await chooser.setFiles(path.join(__dirname, 'fixtures', 'barcode-photo.jpg'));
    // Report the scan status if the sheet doesn't open, so a failure says why
    const sheet = page.locator('#weight-modal');
    await expect.poll(async () => (await sheet.getAttribute('class')).includes('open')
      ? 'open' : page.locator('#scan-status').textContent(), { timeout: 20_000 }).toBe('open');
    await expect(page.locator('#weight-modal-title')).toHaveText('Smoke test beans');
    await sheet.getByRole('button', { name: 'Add to Log', exact: true }).click();
    const logs = await page.evaluate(() => localStorage.getItem('mt_logs'));
    expect(logs).toContain(code);

    // The number printed under a barcode can be typed into Search instead.
    await page.locator('#view-log .tabs').getByRole('button', { name: /Search/ }).click();
    await page.fill('#search-input', code);
    await page.press('#search-input', 'Enter');
    await expect(page.locator('#search-results .result-item').first()).toContainText('Smoke test beans');
  });

  // A pack can carry a QR code or a shipping code beside its barcode; the product barcode must win
  test('a photo with several codes uses the product barcode', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'android-pixel-7', 'reading logic, checked on one device');
    await serveZxing(page);
    const r = await page.evaluate(async b64 => {
      const file = new File([Uint8Array.from(atob(b64), c => c.charCodeAt(0))], 'pack.jpg', { type: 'image/jpeg' }); // not fetch(data:), which the page's policy refuses
      const out = {};
      // Stand-in for the phone's own detector (Linux Chromium has none): reports what it was asked for, in this order
      let asked = [], codes = [];
      window.BarcodeDetector = class {
        static getSupportedFormats() { return Promise.resolve(['ean_13', 'code_128', 'qr_code']); }
        constructor(o) { asked = o.formats; }
        detect() { return Promise.resolve(codes.filter(c => asked.includes(c.format))); }
      };
      const QR = { rawValue: 'https://brand.example/win?id=1', format: 'qr_code' };
      const SHIP = { rawValue: 'SHIP-0042', format: 'code_128' };
      const EAN = { rawValue: '5000112637922', format: 'ean_13' };
      codes = [QR, EAN]; out.qrThenEan = await decodeBarcodeFromImage(file);
      out.askedForQr = asked.includes('qr_code');
      codes = [SHIP, EAN]; out.otherThenEan = await decodeBarcodeFromImage(file);
      codes = [SHIP]; out.otherOnly = await decodeBarcodeFromImage(file);
      delete window.BarcodeDetector;
      // ZXing: the first pass finds another code; later passes must still find the product barcode
      const proto = ZXing.MultiFormatReader.prototype, real = proto.decodeWithState;
      let calls = 0;
      proto.decodeWithState = function (b) { return calls++ === 0 ? { getText: () => 'SHIP-0042' } : real.call(this, b); };
      out.zxingOtherFirst = await decodeBarcodeFromImage(file);
      proto.decodeWithState = () => ({ getText: () => 'SHIP-0042' });
      out.zxingOtherOnly = await decodeBarcodeFromImage(file);
      proto.decodeWithState = real;
      out.zxingPlain = await decodeBarcodeFromImage(file);
      return out;
    }, fs.readFileSync(BARCODE_PHOTO).toString('base64'));
    expect(r).toEqual({
      qrThenEan: '5000112637922', askedForQr: false, otherThenEan: '5000112637922', otherOnly: 'SHIP-0042',
      zxingOtherFirst: '5000112637922', zxingOtherOnly: 'SHIP-0042', zxingPlain: '5000112637922',
    });
  });

  test('a barcode number typed with spaces is looked up, and a mistyped one is pointed out', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'android-pixel-7', 'search logic, checked on one device');
    const code = '5000112637922';
    await page.evaluate(code => localStorage.setItem('mt_barcode_cache', JSON.stringify({
      [code]: { name: 'Smoke test beans', kcal: 80, protein: 5, carbs: 12, fat: 0.5, defaultWeight: 200, barcode: code },
    })), code);
    await page.reload();
    await openView(page, 'Log Food');
    await page.locator('#view-log .tabs').getByRole('button', { name: /Search/ }).click();
    const results = page.locator('#search-results');
    const warning = "That barcode number doesn't look right, check the digits";
    for (const typed of ['5 000112 637922', '5000112-637922']) {
      await page.fill('#search-input', typed);
      await page.press('#search-input', 'Enter');
      await expect(results.locator('.result-item').first()).toContainText('Smoke test beans');
      await expect(results).not.toContainText(warning);
    }
    await page.fill('#search-input', '5000112637923'); // last digit wrong
    await page.press('#search-input', 'Enter');
    await expect(results.locator(':scope > *').first()).toHaveText(warning);
    // the normal results still follow (online search is blocked here, so master #25's busy note)
    await expect(results).toContainText('The food database is busy or offline');
  });

  // Reading a photo runs on the page itself, so a photo with no readable code must not hold the phone for long
  test('reading a barcode photo is capped in time and work, and tidies up after itself', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'android-pixel-7', 'touch-device limits, checked on one phone');
    await serveZxing(page);
    const r = await page.evaluate(async b64 => {
      const file = new File([Uint8Array.from(atob(b64), c => c.charCodeAt(0))], 'pack.jpg', { type: 'image/jpeg' }); // not fetch(data:), which the page's policy refuses
      const proto = ZXing.MultiFormatReader.prototype, real = proto.decodeWithState, realNow = Date.now;
      const canvases = [], realCreate = document.createElement.bind(document);
      document.createElement = (tag, ...a) => { const el = realCreate(tag, ...a); if (/^canvas$/i.test(tag)) canvases.push(el); return el; };
      const run = async (msPerPass, answer) => {
        let calls = 0, fake = 0;
        const base = realNow();
        Date.now = () => base + fake;
        proto.decodeWithState = function () { calls++; fake += msPerPass; const t = answer(calls); if (t) return { getText: () => t }; throw new Error('none'); };
        try { return { result: await decodeBarcodeFromImage(file), calls }; }
        finally { Date.now = realNow; proto.decodeWithState = real; }
      };
      const out = {};
      out.allPasses = await run(0, () => null);           // no time passes: every pass a phone is given
      out.slowPasses = await run(1500, () => null);       // each pass takes 1.5 s: stops after about 4 s
      // A read waiting for its confirming pass may run past 4 s
      out.waiting = await run(900, n => (n === 4 || n === 6) ? '5000112637922' : null);
      document.createElement = realCreate;
      out.canvasesReleased = canvases.length > 0 && canvases.every(c => c.width === 0 && c.height === 0);
      return out;
    }, fs.readFileSync(BARCODE_PHOTO).toString('base64'));
    expect(r).toEqual({
      allPasses: { result: null, calls: 7 }, // all 7 distinct passes for this picture when there is time
      slowPasses: { result: null, calls: 3 },
      waiting: { result: '5000112637922', calls: 6 },
      canvasesReleased: true,
    });

    // A large diagonal barcode in a 12 MP phone photo is only read by the last (45°, 2400 px) pass: a phone
    // must still get to it when it has time (clock frozen here so a slow test machine can't hit the limit)
    const diagonal = await page.evaluate(async b64 => {
      const img = new Image();
      // a blob: address, as the app uses: the page's policy refuses data: images
      img.src = URL.createObjectURL(new Blob([Uint8Array.from(atob(b64), c => c.charCodeAt(0))], { type: 'image/jpeg' })); await img.decode();
      const c = document.createElement('canvas'); c.width = 4000; c.height = 3000;
      const x = c.getContext('2d');
      x.fillStyle = '#fff'; x.fillRect(0, 0, 4000, 3000);
      x.translate(2000, 1500); x.rotate(Math.PI / 4); x.drawImage(img, -700, -525, 1400, 1050);
      const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.9));
      const realNow = Date.now, base = realNow();
      Date.now = () => base;
      try { return await decodeBarcodeFromImage(new File([blob], 'IMG_0001.jpg', { type: 'image/jpeg' })); }
      finally { Date.now = realNow; }
    }, fs.readFileSync(BARCODE_PHOTO).toString('base64'));
    expect(diagonal, 'diagonal barcode in a 12 MP photo on a phone').toBe('5000112637922');

    // Once the food's sheet opens, the "Found …, looking it up…" line is cleared
    const code = '5000112637922';
    await page.evaluate(code => localStorage.setItem('mt_barcode_cache', JSON.stringify({
      [code]: { name: 'Smoke test beans', kcal: 80, protein: 5, carbs: 12, fat: 0.5, defaultWeight: 200, barcode: code },
    })), code);
    await openView(page, 'Log Food');
    await page.locator('#view-log .tabs').getByRole('button', { name: /Scan/ }).click();
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      page.getByRole('button', { name: /Barcode from Image/ }).click(),
    ]);
    await chooser.setFiles(BARCODE_PHOTO);
    await expect(page.locator('#weight-modal')).toHaveClass(/\bopen\b/, { timeout: 20_000 });
    await expect(page.locator('#scan-status')).toHaveText('');
  });

  // Copying from Excel, Word or some web pages puts the text and a picture of it on the clipboard
  test('pasting text is never taken for a barcode picture', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'android-pixel-7', 'paste handling, checked on one device');
    await openView(page, 'Log Food');
    const paste = (id, withText, withImage) => page.evaluate(async ([id, withText, withImage]) => {
      const dt = new DataTransfer();
      if (withText) dt.setData('text/plain', 'chicken breast');
      if (withImage) {
        const blob = await new Promise(r => { const c = document.createElement('canvas'); c.width = 200; c.height = 40; c.toBlob(r, 'image/png'); });
        dt.items.add(new File([blob], 'image.png', { type: 'image/png' }));
      }
      const el = document.getElementById(id);
      el.focus();
      document.getElementById('toast').textContent = '';
      const ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true });
      el.dispatchEvent(ev);
      return ev.defaultPrevented;
    }, [id, withText, withImage]);
    expect(await paste('ocr-paste-input', true, true), 'text + picture into the label text box').toBe(false);
    await page.locator('#view-log .tabs').getByRole('button', { name: /Search/ }).click();
    expect(await paste('search-input', true, true), 'text + picture into Search').toBe(false);
    expect(await paste('search-input', true, false), 'text only').toBe(false);
    await expect(page.locator('#toast')).toHaveText('');
    // A picture on its own is still read as a barcode
    expect(await paste('search-input', false, true), 'picture only').toBe(true);
    await expect(page.locator('#toast')).toContainText(/barcode/i);
  });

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

// ─── Visual styles (beta) ────────────────────────────────────────────────────

const STYLES = ['current', 'bold', 'gradient', 'zen', 'soft', 'editorial', 'retro'];
const BETA_STYLE_NAMES = STYLES.filter(s => s !== 'current');
// Style -> self-hosted font family file prefix (the other styles use system fonts)
const STYLE_FONT = { gradient: 'manrope', zen: 'inter', bold: 'archivo' };

// A returning user with a chosen style and theme (applied before the page script runs).
async function seedStyle(page, style, theme = 'dark') {
  await seedReturningUser(page);
  await page.addInitScript(([s, t]) => {
    if (!location.protocol.startsWith('http') || sessionStorage.getItem('mt_test_style')) return;
    sessionStorage.setItem('mt_test_style', '1');
    localStorage.setItem('mt_style', s);
    localStorage.setItem('mt_theme', t);
  }, [style, theme]);
}

function luminance([r, g, b]) {
  const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}
function contrast(a, b) {
  const [l1, l2] = [luminance(a), luminance(b)];
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

test.describe('visual styles', () => {
  test('no style asks Google for fonts; only Bold, Gradient and Zen download their own', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'android-galaxy-s8', 'not screen-size dependent');
    for (const style of STYLES) {
      await test.step(style, async () => {
        const p = await page.context().newPage();
        const requests = [];
        p.on('request', r => requests.push(r.url()));
        await seedStyle(p, style);
        await p.goto('/');
        await expect(p.locator('nav')).toBeVisible();
        const own = STYLE_FONT[style];
        if (own) await expect.poll(() => requests.filter(u => u.includes(`/fonts/${own}-`)).length, { timeout: 8000 }).toBeGreaterThan(0);
        else await p.waitForTimeout(500);
        expect(requests.filter(u => /fonts\.(googleapis|gstatic)\.com/.test(u)), 'requests to Google').toEqual([]);
        const fontFiles = requests.filter(u => /\/fonts\/.*\.woff2/.test(u));
        expect(fontFiles.every(u => !own || u.includes(`/fonts/${own}-`)), 'only its own family').toBe(true);
        if (!own) expect(fontFiles, 'a style without a web font downloads none').toEqual([]);
        await p.close();
      });
    }
  });

  test('the app starts at once even if a font host never answers', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'android-galaxy-s8', 'not screen-size dependent');
    let hung = 0;
    await page.route(/fonts\.(googleapis|gstatic)\.com/, () => { hung++; /* never answered */ });
    await seedStyle(page, 'gradient');
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('nav')).toBeVisible({ timeout: 3000 });
    expect(await page.evaluate(() => typeof switchView)).toBe('function');
    expect(hung).toBe(0);
  });

  test('every style keeps the bottom nav on screen when a browser toolbar shrinks the window', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'android-galaxy-s8', 'phone browser tab behaviour');
    for (const style of STYLES.filter(s => s !== 'bold')) { // Bold's nav floats (position: fixed) by design
      await test.step(style, async () => {
        const p = await page.context().newPage();
        // What a phone browser tab reports while its 56px address bar is showing
        await p.addInitScript(() => Object.defineProperty(window, 'innerHeight', { get: () => document.documentElement.clientHeight - 56 }));
        await seedStyle(p, style);
        await p.goto('/');
        await expect(p.locator('nav')).toBeVisible();
        const m = await p.evaluate(() => ({ visible: innerHeight, nav: document.querySelector('nav').getBoundingClientRect().bottom }));
        expect(m.nav, `${style}: nav bottom vs visible height`).toBeLessThanOrEqual(m.visible + 1);
        await p.close();
      });
    }
  });

  test('text and primary buttons reach WCAG AA in every style and theme', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'android-galaxy-s8', 'not screen-size dependent');
    for (const style of STYLES) for (const [theme, scheme] of [['dark', 'dark'], ['light', 'light'], ['auto', 'light']]) {
      if (style === 'current') continue; // the default palette is shared with the live app and not changed here
      await test.step(`${style} ${theme}${theme === 'auto' ? ' (light OS)' : ''}`, async () => {
        const p = await page.context().newPage();
        await p.emulateMedia({ colorScheme: scheme });
        await seedStyle(p, style, theme);
        await p.goto('/');
        await expect(p.locator('nav')).toBeVisible();
        const c = await p.evaluate(() => {
          const rgb = s => s.match(/[\d.]+/g).slice(0, 3).map(Number);
          const mk = (cls, html = 'Probe') => { const e = document.createElement('div'); e.className = cls; e.innerHTML = html; document.body.appendChild(e); return e; };
          const btn = document.createElement('button'); btn.className = 'btn btn-primary'; btn.textContent = 'Probe'; document.body.appendChild(btn);
          const card = mk('card'); const t = document.createElement('div'); t.style.color = 'var(--text)'; t.textContent = 'x'; card.appendChild(t);
          const m = document.createElement('div'); m.style.color = 'var(--muted)'; m.textContent = 'x'; card.appendChild(m);
          const bgOf = v => { const e = document.createElement('div'); e.style.background = `var(${v})`; document.body.appendChild(e); const r = getComputedStyle(e).backgroundColor; e.remove(); return rgb(r); };
          const out = {
            button: [rgb(getComputedStyle(btn).color), rgb(getComputedStyle(btn).backgroundColor)],
            cardText: [rgb(getComputedStyle(t).color), rgb(getComputedStyle(card).backgroundColor)],
            mutedBg2: [rgb(getComputedStyle(m).color), bgOf('--bg2')],
            mutedBg3: [rgb(getComputedStyle(m).color), bgOf('--bg3')],
          };
          btn.remove(); card.remove();
          return out;
        });
        expect(contrast(...c.button), 'primary button label').toBeGreaterThanOrEqual(4.5);
        if (style !== 'gradient') { // Gradient surfaces are translucent over a gradient, so only its button is checked here
          expect(contrast(...c.cardText), 'text on a card').toBeGreaterThanOrEqual(4.5);
          expect(contrast(...c.mutedBg2), 'muted text on card colour').toBeGreaterThanOrEqual(4.5);
          expect(contrast(...c.mutedBg3), 'muted text on control colour').toBeGreaterThanOrEqual(4.5);
        }
        await p.close();
      });
    }
  });

  test('every label drawn on the accent colour reaches WCAG AA in every style and theme', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'android-galaxy-s8', 'not screen-size dependent');
    for (const style of STYLES) for (const [theme, scheme] of [['dark', 'dark'], ['light', 'light'], ['auto', 'light']]) {
      if (style === 'current') continue; // the default palette is shared with the live app and not changed here
      await test.step(`${style} ${theme}`, async () => {
        const p = await page.context().newPage();
        await p.emulateMedia({ colorScheme: scheme });
        await seedStyle(p, style, theme);
        await p.goto('/');
        await expect(p.locator('nav')).toBeVisible();
        // Render the History pills and the calendar's "today" circle as well as the Ko-fi buttons;
        // colours are read at once, so stop transitions from reporting a half-way colour
        await p.addStyleTag({ content: '*, *::before, *::after { transition: none !important; }' });
        await p.evaluate(() => { openHistoryScreen(); showDatePicker(); });
        const bad = await p.evaluate(() => {
          const rgb = s => s.match(/[\d.]+/g).slice(0, 3).map(Number);
          const lum = c => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
          const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => m - n); return (y + 0.05) / (x + 0.05); };
          const probe = document.createElement('div'); probe.style.background = 'var(--accent)'; document.body.appendChild(probe);
          const accent = getComputedStyle(probe).backgroundColor; probe.remove();
          return [...document.querySelectorAll('body *')].filter(e => [...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim()))
            .filter(e => getComputedStyle(e).backgroundColor === accent)
            .map(e => ({ text: e.textContent.trim().slice(0, 20), ratio: +ratio(rgb(getComputedStyle(e).color), rgb(accent)).toFixed(2) }))
            .filter(x => x.ratio < 4.5);
        });
        expect(bad, 'labels on the accent colour below 4.5:1').toEqual([]);
        await p.close();
      });
    }
  });

  test('AI summary headings drawn in the accent colour stay readable in Editorial and Gradient dark', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'android-galaxy-s8', 'not screen-size dependent');
    for (const style of ['editorial', 'gradient', 'current']) {
      await test.step(style, async () => {
        const p = await page.context().newPage();
        await p.emulateMedia({ colorScheme: 'dark' });
        await seedStyle(p, style, 'dark');
        await p.goto('/');
        await expect(p.locator('nav')).toBeVisible();
        // The app's own summary formatters, so the real "Improvements" and "Patterns" headings are measured
        const m = await p.evaluate(() => {
          const rgba = s => s.match(/[\d.]+/g).map(Number);
          const card = document.createElement('div'); card.className = 'card';
          card.innerHTML = formatAIDailySummary({ headline: 'h', improvements: ['x'] }) + formatAIWeeklySummary({ headline: 'h', patterns: ['x'] });
          document.body.appendChild(card);
          const headings = [...card.querySelectorAll('div')].filter(e => /^(↑ Improvements|Patterns)$/.test(e.textContent));
          const probe = document.createElement('div'); probe.style.background = 'var(--accent)'; document.body.appendChild(probe);
          const out = {
            n: headings.length,
            colours: headings.map(e => rgba(getComputedStyle(e).color).slice(0, 3)),
            accent: rgba(getComputedStyle(probe).backgroundColor).slice(0, 3),
            card: rgba(getComputedStyle(card).backgroundColor),
            // Gradient's card is translucent: every colour stop of the gradient behind it is a possible backdrop
            stops: (getComputedStyle(document.getElementById('app')).backgroundImage.match(/rgb\([^)]*\)/g) || []).map(s => rgba(s).slice(0, 3)),
          };
          probe.remove(); card.remove();
          return out;
        });
        expect(m.n, 'summary headings found').toBe(2);
        if (style === 'current') {
          for (const c of m.colours) expect(c, 'Current keeps the plain accent colour').toEqual(m.accent);
        } else {
          const a = m.card[3] === undefined ? 1 : m.card[3];
          const backdrops = a === 1 ? [m.card.slice(0, 3)] : m.stops.map(s => s.map((v, i) => v * (1 - a) + m.card[i] * a));
          expect(backdrops.length).toBeGreaterThan(0);
          for (const c of m.colours) for (const bg of backdrops) expect(contrast(c, bg), 'heading on card').toBeGreaterThanOrEqual(4.5);
        }
        await p.close();
      });
    }
  });

  // ─── Style and theme from the first moment; Bold's menu and the status bar colour ───
  // Any CSS colour as "r,g,b" so a hex value and a computed rgb() value can be compared
  const rgbOf = (page, css) => page.evaluate(c => { const e = document.createElement('i'); e.style.color = c; document.body.appendChild(e); const v = getComputedStyle(e).color; e.remove(); return v; }, css);
  const barOf = page => page.evaluate(() => document.querySelector('meta[name="theme-color"]').content);

  test('a saved style and theme are on the page before it is drawn, even while the app script is still loading', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'android-galaxy-s8', 'not screen-size dependent');
    for (const [style, theme, bg] of [['editorial', 'light', '#f8f9fa'], ['zen', 'dark', '#111112']]) {
      await test.step(`${style} ${theme}`, async () => {
        const p = await page.context().newPage();
        await seedStyle(p, style, theme);
        // Hold the page just before the app script, as a slow connection would. (Before master #30 a
        // blocking barcode library script sat there; the reader now loads only when needed, so the
        // test puts a blocking script of its own in that place.)
        let release; const gate = new Promise(r => { release = r; });
        await p.route(/\/__hold\.js$/, async route => { await gate; await route.fulfill({ body: '', contentType: 'application/javascript' }); });
        await p.route(u => new URL(u).pathname === '/', async route => {
          const res = await route.fetch();
          const html = (await res.text()).split('\n<script>\n');
          expect(html.length, 'an early script and the app script').toBe(3);
          await route.fulfill({ response: res, body: html[0] + '\n<script>\n' + html[1] + '\n<script src="/__hold.js"></script>\n<script>\n' + html[2] });
        });
        try {
          await p.goto('/', { waitUntil: 'commit' });
          await p.waitForFunction(() => document.querySelector('#app nav'));
          const seen = await p.evaluate(() => ({
            state: document.readyState,
            cls: document.documentElement.className,
            bg: getComputedStyle(document.body).backgroundColor,
            bar: document.querySelector('meta[name="theme-color"]').content,
            appScriptRan: typeof applyStyle === 'function' && typeof switchView === 'function',
          }));
          expect(seen.state).toBe('loading');
          expect(seen.appScriptRan, 'the app script must still be waiting').toBe(false);
          expect(seen.cls).toContain('theme-' + theme);
          expect(seen.cls).toContain('style-' + style);
          expect(seen.bg).toBe(await rgbOf(p, bg));
          expect(await rgbOf(p, seen.bar)).toBe(await rgbOf(p, bg));
        } finally { release(); }
        await p.close();
      });
    }
  });

  test('a damaged saved style or theme falls back to the default without an error', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'android-galaxy-s8', 'not screen-size dependent');
    await seedReturningUser(page);
    await page.addInitScript(() => { localStorage.setItem('mt_style', '<b>"zzz'); localStorage.setItem('mt_theme', 'sepia'); });
    await page.goto('/');
    await expect(page.locator('nav')).toBeVisible();
    const cls = await page.evaluate(() => document.documentElement.className);
    expect(cls).toBe('theme-dark');
    expect(await barOf(page)).toBe('#0f0f13');
    // Nothing was rewritten or removed
    expect(await page.evaluate(() => [localStorage.getItem('mt_style'), localStorage.getItem('mt_theme')])).toEqual(['<b>"zzz', 'sepia']);
  });

  test('the status bar colour is the page background in every style, in Dark, Light and Auto, and follows the device', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'android-galaxy-s8', 'not screen-size dependent');
    // What the page really shows at its top edge: the body background, or the first stop of Gradient's backdrop
    const shown = (p, style) => p.evaluate(style => {
      if (style === 'gradient') return getComputedStyle(document.getElementById('app')).backgroundImage.match(/rgb\([^)]*\)/)[0];
      return getComputedStyle(document.body).backgroundColor;
    }, style);
    for (const style of STYLES) {
      await test.step(style, async () => {
        const p = await page.context().newPage();
        await p.emulateMedia({ colorScheme: 'dark' });
        await seedStyle(p, style, 'dark');
        await p.goto('/');
        await expect(p.locator('nav')).toBeVisible();
        const check = async (label, st = style) => expect(await rgbOf(p, await barOf(p)), `${st} ${label}`).toBe(await shown(p, st));
        await check('dark');
        await p.evaluate(() => setTheme('light'));
        await check('light');
        await p.evaluate(() => setTheme('auto'));
        await check('auto, device dark');
        await p.emulateMedia({ colorScheme: 'light' });
        await expect.poll(async () => rgbOf(p, await barOf(p))).toBe(await shown(p, style));
        await check('auto, device light');
        await p.emulateMedia({ colorScheme: 'dark' });
        await expect.poll(async () => rgbOf(p, await barOf(p))).toBe(await shown(p, style));
        // Changing the style while Light is chosen
        await p.evaluate(() => setTheme('light'));
        await p.evaluate(() => setStyle('editorial'));
        await check('light after changing style', 'editorial');
        await p.close();
      });
    }
  });

  test('Bold: the floating menu keeps one row on a phone, and wraps inside the screen only with larger text', async ({ page }, testInfo) => {
    test.skip(!['android-galaxy-s8', 'android-narrow-320'].includes(testInfo.project.name), 'two phone sizes are enough');
    await seedStyle(page, 'bold');
    await page.goto('/');
    const menu = () => page.evaluate(() => {
      const nav = document.querySelector('nav'), r = nav.getBoundingClientRect();
      const tops = [...nav.querySelectorAll('button')].filter(b => b.offsetParent).map(b => Math.round(b.getBoundingClientRect().top));
      return { rows: new Set(tops).size, left: r.left, right: r.right, screen: innerWidth };
    });
    const normal = await menu();
    expect(normal.rows).toBe(1);
    // Larger text (master #34 lets the menu wrap): it stays on the screen
    await page.evaluate(() => { document.documentElement.style.fontSize = '160%'; });
    const big = await menu();
    expect(big.rows).toBeLessThanOrEqual(2);
    expect(big.left).toBeGreaterThanOrEqual(0);
    expect(big.right).toBeLessThanOrEqual(big.screen);
  });

  test('Bold: the menu stays when a switch or other control takes focus, and hides only for a really open keyboard', async ({ page }, testInfo) => {
    test.skip(!['android-galaxy-s8', 'iphone-se'].includes(testInfo.project.name), 'two phone sizes are enough');
    // A stand-in for the browser's visual viewport that the test can shrink, as an on-screen keyboard does
    await page.addInitScript(() => {
      const vv = new EventTarget(); vv.scale = 1; vv.width = innerWidth; vv.height = innerHeight;
      Object.defineProperty(window, 'visualViewport', { value: vv, configurable: true });
      window.__setVisibleHeight = h => { vv.height = h; vv.dispatchEvent(new Event('resize')); };
    });
    await seedStyle(page, 'bold');
    await page.goto('/');
    await navButton(page, 'Settings').click();
    await page.locator('#appearance-header').click();
    const menu = () => page.evaluate(() => ({ top: document.querySelector('nav').getBoundingClientRect().top, screen: innerHeight, open: document.body.classList.contains('keyboard-open') }));
    await page.waitForTimeout(300);
    const base = await menu();
    expect(base.top).toBeLessThan(base.screen);
    // Switch (tap on a phone) and other controls: menu stays
    await page.locator('#view-settings label.toggle-switch:has(#pref-tab-today)').click();
    for (const sel of ['#pref-tab-today', '#view-settings select', '#view-settings button']) {
      const el = page.locator(sel).first();
      if (await el.count()) await el.focus();
      await page.waitForTimeout(280);
      const m = await menu();
      expect(m.open, `${sel} focused`).toBe(false);
      expect(m.top, `${sel} focused: menu on screen`).toBeLessThan(m.screen);
    }
    // A text field with no keyboard (the visible area is the whole page): menu stays
    await navButton(page, 'Log Food').click();
    await page.locator('#view-log .tab', { hasText: 'Search' }).click();
    await page.locator('#search-input').focus();
    await page.waitForTimeout(280);
    expect((await menu()).open).toBe(false);
    // The keyboard comes up: the visible area shrinks by about 300px
    await page.evaluate(() => __setVisibleHeight(innerHeight - 300));
    await expect.poll(async () => (await menu()).open).toBe(true);
    await page.waitForTimeout(280);
    expect((await menu()).top).toBeGreaterThan(base.screen - 1);
    // Keyboard closed with the back button: the field keeps focus, but the menu returns
    await page.evaluate(() => __setVisibleHeight(innerHeight));
    await expect.poll(async () => (await menu()).open).toBe(false);
    expect(await page.evaluate(() => document.activeElement.id)).toBe('search-input');
    await page.waitForTimeout(280);
    expect((await menu()).top).toBeLessThan(base.screen);
    // A toolbar-sized change (56px) and a pinch zoom are not a keyboard
    await page.evaluate(() => __setVisibleHeight(innerHeight - 56));
    await page.evaluate(() => { visualViewport.scale = 2; __setVisibleHeight(innerHeight / 2); });
    expect((await menu()).open).toBe(false);
  });

  test('Bold: where the whole window shrinks for the keyboard, the menu hides and returns, also after turning the phone', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'android-pixel-7', 'one phone is enough');
    await seedStyle(page, 'bold');
    await page.goto('/');
    await navButton(page, 'Log Food').click();
    await page.locator('#view-log .tab', { hasText: 'Search' }).click();
    const open = () => page.evaluate(() => document.body.classList.contains('keyboard-open'));
    const size = async (width, height) => { await page.setViewportSize({ width, height }); await page.waitForTimeout(50); };
    await page.locator('#search-input').focus();
    await size(412, 839 - 320); // keyboard up: the window itself shrinks (older Android, some WebViews)
    expect(await open()).toBe(true);
    await size(412, 839); // keyboard closed with the back button, the field keeps focus
    expect(await open()).toBe(false);
    await size(412, 839 - 320);
    expect(await open()).toBe(true);
    await size(839, 412 - 180); // turned sideways with the keyboard up: the full height is not known yet
    expect(await open()).toBe(false);
    await size(839, 412); // keyboard closed: now the full landscape height is known
    expect(await open()).toBe(false);
    await size(839, 412 - 180); // keyboard up again in landscape: the menu hides
    expect(await open()).toBe(true);
    await page.evaluate(() => document.activeElement.blur());
    await page.waitForTimeout(50);
    expect(await open()).toBe(false);
  });

  test('the keyboard decision: text fields only, and only when the visible height really shrank', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'android-galaxy-s8', 'not screen-size dependent');
    await seedReturningUser(page);
    await page.goto('/');
    const r = await page.evaluate(() => ({
      noFocus: keyboardIsUp(false, 800, 800, { height: 400, scale: 1 }),
      shrunk: keyboardIsUp(true, 800, 800, { height: 480, scale: 1 }),
      barSized: keyboardIsUp(true, 800, 800, { height: 744, scale: 1 }),
      layoutShrunk: keyboardIsUp(true, 800, 500, { height: 500, scale: 1 }),
      zoomed: keyboardIsUp(true, 800, 800, { height: 400, scale: 2 }),
      noViewportApi: keyboardIsUp(true, 800, 800, null),
      noViewportApiNoField: keyboardIsUp(false, 800, 800, null),
      kinds: ['checkbox', 'radio', 'range', 'button', 'file', 'submit', 'color', 'date', 'text', 'search', 'number', 'tel', 'email', 'password', 'url'].map(t => {
        const i = document.createElement('input'); i.type = t; return [t, isTextEntry(i)];
      }).concat([['select', isTextEntry(document.createElement('select'))], ['textarea', isTextEntry(document.createElement('textarea'))], ['button tag', isTextEntry(document.createElement('button'))]]),
    }));
    expect(r).toMatchObject({ noFocus: false, shrunk: true, barSized: false, layoutShrunk: true, zoomed: false, noViewportApi: true, noViewportApiNoField: false });
    const yes = r.kinds.filter(([, v]) => v).map(([k]) => k);
    expect(yes).toEqual(['text', 'search', 'number', 'tel', 'email', 'password', 'url', 'textarea']);
  });

  // Bold and Zen show one large calorie figure in place of the ring. With larger text an ordinary day's
  // figure, Bold's macro pills and Zen's line of macros ran off a phone's screen or out of their boxes.
  test('Bold and Zen: an ordinary day fits a small phone at 130% and 160% text', async ({ page }, testInfo) => {
    test.skip(!onSizingPhone(testInfo), 'small phones, one per engine');
    await seedReturningUser(page);
    await page.addInitScript(() => {
      if (sessionStorage.getItem('mt_test_day')) return;
      sessionStorage.setItem('mt_test_day', '1');
      const d = new Date().toLocaleDateString('en-CA');
      localStorage.setItem('mt_logs', JSON.stringify([{ date: d, entries: [{ id: 'd1', name: 'Day', meal: 'Lunch', kcal: 2345, protein: 123.4, carbs: 234.5, fat: 67.8, weight: 400 }] }]));
    });
    await page.goto('/');
    await expect(page.locator('#big-kcal-val')).toHaveText('2,345');
    for (const style of ['bold', 'zen']) {
      await page.evaluate(s => setStyle(s), style);
      await page.evaluate(() => Promise.all([...document.fonts].map(f => f.load())));
      for (const pct of [130, 160]) {
        await page.evaluate(p => { document.documentElement.style.fontSize = p + '%'; }, pct);
        const where = `${style}, text at ${pct}%`;
        // Everything is on the screen, and no figure is wider than its own box
        const faults = await page.evaluate(() => [...document.querySelectorAll('.big-cal-val, .bp, .bp-num, .zen-macroline > span')]
          .filter(e => e.getClientRects().length)
          .flatMap(e => {
            const r = e.getBoundingClientRect(), name = e.className || e.parentElement.className;
            return [
              ...(r.left < -1 || r.right > innerWidth + 1 ? [`${name} "${e.textContent.trim()}" is off the screen`] : []),
              ...(e.scrollWidth > e.clientWidth + 1 ? [`${name} "${e.textContent.trim()}" is wider than its box`] : []),
            ];
          }));
        expect(faults, where).toEqual([]);
        await expectNoHorizontalOverflow(page);
      }
      // A five-digit day at the largest size still fits the figure's box
      const wide = await page.evaluate(() => {
        const e = document.getElementById('big-kcal-val');
        e.textContent = '17,727';
        return { scroll: e.scrollWidth, box: e.clientWidth };
      });
      expect(wide.scroll, `${style}, text at 160%, "17,727" is wider than its box`).toBeLessThanOrEqual(wide.box + 1);
      await page.evaluate(() => { document.documentElement.style.fontSize = ''; });
    }
  });

  // Bold's menu floats over the page and is only as wide as its buttons: on a phone held sideways or a
  // tablet it is less than half the window, and the last button of a page must still clear it.
  test('Bold: the floating menu leaves the last button clear on a phone held sideways and on a tablet', async ({ page }, testInfo) => {
    test.skip(!onSizingPhone(testInfo), 'small phones, one per engine');
    await seedStyle(page, 'bold');
    await page.goto('/');
    await page.evaluate(() => Promise.all([...document.fonts].map(f => f.load())));
    const { width, height } = page.viewportSize();
    for (const size of [{ width: height, height: width }, { width: 768, height: 1024 }]) {
      await page.setViewportSize(size);
      await page.waitForFunction(w => innerWidth === w, size.width);
      await openView(page, 'Log Food');
      await page.locator('#view-log .tabs').getByRole('button', { name: /Quick/ }).click();
      await expect(page.locator('#log-quickadd')).toBeVisible();
      for (const pct of [100, 130, 160]) {
        await page.evaluate(p => { document.documentElement.style.fontSize = p + '%'; }, pct);
        // Two frames for the menu's observer to measure it, then scroll to the end of the page
        // (on a phone Quick Add scrolls inside the page too, so both go to their ends)
        const gap = await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => {
          for (const id of ['log-quickadd', 'view-log']) { const el = document.getElementById(id); el.scrollTop = el.scrollHeight; }
          requestAnimationFrame(() => {
            const add = [...document.querySelectorAll('#log-quickadd button')].find(b => b.textContent.trim() === 'Add to Log');
            done(Math.round(document.querySelector('nav').getBoundingClientRect().top - add.getBoundingClientRect().bottom));
          });
        }))));
        expect(gap, `${size.width}x${size.height}, text at ${pct}%: Add to Log ends ${-gap}px under the menu`).toBeGreaterThanOrEqual(0);
      }
      await page.evaluate(() => { document.documentElement.style.fontSize = ''; });
    }
  });

  test('Bold style tiles fit a 320px phone with three-digit gram values', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'android-narrow-320', 'only the narrowest phone');
    await seedStyle(page, 'bold');
    await page.addInitScript(() => {
      if (sessionStorage.getItem('mt_test_bigday')) return;
      sessionStorage.setItem('mt_test_bigday', '1');
      const d = new Date().toLocaleDateString('en-CA');
      localStorage.setItem('mt_logs', JSON.stringify([{ date: d, entries: [{ id: 'big', name: 'Big meal', meal: 'Lunch', kcal: 1234.5, protein: 184.5, carbs: 284.5, fat: 184.5, weight: 400 }] }]));
    });
    await page.goto('/');
    await expect(page.locator('.bp.f .bp-num')).toContainText('184.5');
    await expectNoHorizontalOverflow(page);
  });

  // ─── Each style keeps the app's buttons, and its text reads on the real screens ───
  // A day with food, exercise, a weigh-in streak, water and an AI summary, and a saved and a draft recipe
  async function seedFullDay(page) {
    await page.addInitScript(() => {
      if (!location.protocol.startsWith('http') || sessionStorage.getItem('mt_test_fullday')) return;
      sessionStorage.setItem('mt_test_fullday', '1');
      const key = i => { const d = new Date(); d.setHours(12, 0, 0, 0); d.setDate(d.getDate() - i); return d.toLocaleDateString('en-CA'); };
      const E = (id, name, meal, kcal) => ({ id, name, meal, weight: 150, kcal, protein: kcal / 20, carbs: kcal / 9, fat: kcal / 30, fibre: 3, sugar: 22 });
      const logs = [];
      for (let i = 6; i >= 1; i--) logs.push({ date: key(i), entries: [E('d' + i, 'Porridge', 'Breakfast', 400), E('e' + i, 'Pasta', 'Dinner', 700)] });
      logs.push({ date: key(0), notes: 'A note', entries: [E('t1', 'Porridge', 'Breakfast', 335), E('t2', 'Chicken wrap', 'Lunch', 560), E('t3', 'Salmon', 'Dinner', 290)] });
      localStorage.setItem('mt_logs', JSON.stringify(logs));
      localStorage.setItem('mt_exercise_log', JSON.stringify([{ id: 'x1', date: key(0), name: 'Run', duration_min: 45, kcal_burned: 420 }]));
      localStorage.setItem('mt_water_log', JSON.stringify({ [key(0)]: 1250 }));
      localStorage.setItem('mt_display_prefs', JSON.stringify({ adminMode: true }));
      localStorage.setItem('mt_ai_settings', JSON.stringify({ enabled: true, provider: 'claude', key: 'test' }));
      localStorage.setItem('mt_ai_daily_summary', JSON.stringify({ [key(0)]: { headline: 'Good day', wins: ['Protein on track'], improvements: ['More water'], focus_tomorrow: 'Water' } }));
      const ing = { name: 'Oats', weight: 100, kcal: 370, protein: 12, carbs: 60, fat: 7 };
      localStorage.setItem('mt_recipes', JSON.stringify([
        { id: 'r1', name: 'Chilli', totalWeight: 1500, totalNutrition: { kcal: 1800, protein: 120, carbs: 150, fat: 60 }, ingredients: [ing] },
        { id: 'r2', name: 'Curry', draft: true, totalWeight: 0, totalNutrition: { kcal: 900, protein: 60, carbs: 60, fat: 30 }, ingredients: [ing], savedAt: new Date().toISOString() }]));
    });
  }

  test('Bold and Zen keep the edit, delete, Targets and breakdown buttons that the other styles have', async ({ page }, testInfo) => {
    test.skip(!onEnginePhone(testInfo), 'one phone per engine');
    for (const style of ['bold', 'zen']) {
      await test.step(style, async () => {
        const p = await page.context().newPage();
        const errors = [];
        p.on('pageerror', e => errors.push(e.message));
        await seedStyle(p, style);
        await seedFullDay(p);
        await p.goto('/');
        await expect(p.locator('html')).toHaveClass(new RegExp('\\bstyle-' + style + '\\b'));
        // Every food and the exercise can be edited and deleted, as in the other styles
        for (const name of ['Porridge', 'Chicken wrap', 'Salmon']) {
          await expect(p.getByRole('button', { name: 'Edit ' + name, exact: true }), `${style}: edit ${name}`).toBeVisible();
          await expect(p.getByRole('button', { name: 'Delete ' + name, exact: true }), `${style}: delete ${name}`).toBeVisible();
        }
        await expect(p.getByRole('button', { name: 'Delete Run', exact: true }), `${style}: delete the exercise`).toBeVisible();
        // The calorie figure opens the calorie breakdown and each macro opens its own, as the ring and bars do
        await p.locator('#big-kcal-val').click();
        await expect(p.locator('#macro-breakdown-modal h3'), `${style}: calorie figure`).toHaveText('Calories Breakdown');
        await expect(p.locator('#view-history'), `${style}: the card under the figure stays shut`).not.toHaveClass(/\bopen\b/);
        await p.keyboard.press('Escape');
        await expect(p.locator('#macro-breakdown-modal')).toBeHidden();
        await p.getByRole('button', { name: /^Protein [\d.]+ of 150 g, show breakdown$/ }).click();
        await expect(p.locator('#macro-breakdown-modal h3'), `${style}: protein`).toHaveText('Protein Breakdown');
        await expect(p.locator('#view-history'), `${style}: the card under the tile stays shut`).not.toHaveClass(/\bopen\b/);
        await p.keyboard.press('Escape');
        await expect(p.locator('#macro-breakdown-modal')).toBeHidden();
        // Targets, the calories left after exercise and the sugar warning (66 g, over the 60 g limit)
        await expect(p.locator('#net-kcal-display'), `${style}: net calories`).toBeVisible();
        await expect(p.locator('#sugar-warning'), `${style}: sugar warning`).toContainText('Sugar: 66g');
        await p.locator('.targets-btn').click();
        await expect(p.locator('#edit-targets-modal'), `${style}: Targets`).toHaveClass(/\bopen\b/);
        await p.keyboard.press('Escape');
        // A tap elsewhere on the card still opens Macro History
        await p.locator('#big-cal-kicker').click();
        await expect(p.locator('#view-history'), `${style}: Macro History`).toHaveClass(/\bopen\b/);
        await p.evaluate(() => closeHistoryScreen());
        // Recipes keep their Edit buttons and the draft its delete button
        await openView(p, 'Recipes');
        await expect(p.getByRole('button', { name: 'Edit Chilli', exact: true })).toBeVisible();
        await expect(p.getByRole('button', { name: 'Delete draft Curry', exact: true })).toBeVisible();
        expect(errors, `${style}: uncaught errors`).toEqual([]);
        await p.close();
      });
    }
  });

  test('text on Today, Recipes, Fasting, a recipe sheet and Macro History reaches WCAG AA in each beta style, in Dark, Light and Auto', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'android-galaxy-s8', 'colours do not depend on the screen');
    const BACKGROUNDS = String.raw`(() => {
      const parse = s => { const m = s && s.match(/rgba?\(([^)]+)\)/); if (!m) return null; const p = m[1].split(/[ ,\/]+/).filter(Boolean).map(Number); return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 }; };
      const over = (t, b) => { const a = t.a + b.a * (1 - t.a); return a ? { r: (t.r * t.a + b.r * b.a * (1 - t.a)) / a, g: (t.g * t.a + b.g * b.a * (1 - t.a)) / a, b: (t.b * t.a + b.b * b.a * (1 - t.a)) / a, a } : t; };
      const lum = c => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b); };
      const ratio = (x, y) => { const [a, b] = [lum(x), lum(y)].sort((m, n) => m - n); return (b + 0.05) / (a + 0.05); };
      const opacity = e => { let o = 1; for (; e && e.nodeType === 1; e = e.parentElement) o *= +getComputedStyle(e).opacity; return o; };
      // Every possible backdrop: the colours stacked under the text, and one per colour stop where a gradient is behind them
      const backdrops = el => {
        const layers = [];
        for (let e = el; e; e = e.parentElement) {
          const cs = getComputedStyle(e), c = parse(cs.backgroundColor);
          if (/gradient/.test(cs.backgroundImage)) {
            let under = { r: 255, g: 255, b: 255, a: 1 };
            const below = [];
            for (let q = e.parentElement; q; q = q.parentElement) { const qc = parse(getComputedStyle(q).backgroundColor); if (qc && qc.a) { below.push(qc); if (qc.a >= 1) break; } }
            for (let i = below.length - 1; i >= 0; i--) under = over(below[i], under);
            if (c && c.a) under = over(c, under);
            return (cs.backgroundImage.match(/rgba?\([^)]+\)/g) || []).map(parse).map(s => layers.reduceRight((acc, l) => over(l, acc), over(s, under)));
          }
          if (c && c.a) { layers.push(c); if (c.a >= 1) break; }
        }
        return [layers.reduceRight((acc, l) => over(l, acc), { r: 255, g: 255, b: 255, a: 1 })];
      };
      const bad = [];
      for (const el of document.querySelectorAll('.view.active *, nav *, .modal-backdrop.open *, #view-history.open *')) {
        if (el instanceof SVGElement || el.closest('[aria-hidden="true"], button:disabled, .sr-only, .sr-only-focusable')) continue;
        if (![...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim()) || !el.getClientRects().length) continue;
        const cs = getComputedStyle(el);
        if (cs.visibility === 'hidden' || /^[●✓✗·]$/.test(el.textContent.trim())) continue; // the fasting day dots and legend are shared with the live app
        const fg = parse(cs.color); fg.a *= opacity(el);
        const size = parseFloat(cs.fontSize), large = size >= 24 || (size >= 18.66 && +cs.fontWeight >= 700);
        const worst = Math.min(...backdrops(el).map(b => ratio(over(fg, b), b)));
        if (worst < (large ? 3 : 4.5)) bad.push(el.textContent.trim().slice(0, 30) + ' ' + worst.toFixed(2));
      }
      return bad;
    })()`;
    for (const style of BETA_STYLE_NAMES) for (const [theme, scheme] of [['dark', 'dark'], ['light', 'light'], ['auto', 'light']]) {
      await test.step(`${style} ${theme}`, async () => {
        const p = await page.context().newPage();
        const errors = [];
        p.on('pageerror', e => errors.push(e.message));
        await p.emulateMedia({ colorScheme: scheme });
        await seedStyle(p, style, theme);
        await seedFullDay(p);
        await p.goto('/');
        await expect(p.locator('#today-ai-card')).toBeVisible();
        await p.addStyleTag({ content: '*, *::before, *::after { transition: none !important; }' });
        // Each view is measured while it is on screen
        const bad = [];
        for (const view of ['Today', 'Recipes', 'Fasting']) {
          await openView(p, view);
          bad.push(...(await p.evaluate(BACKGROUNDS)).map(b => view + ': ' + b));
        }
        await p.evaluate(() => openEditRecipe(0));
        await expect(p.locator('#recipe-edit-modal')).toHaveClass(/\bopen\b/);
        bad.push(...(await p.evaluate(BACKGROUNDS)).map(b => 'Edit Recipe: ' + b));
        await p.evaluate(() => { closeModal('recipe-edit-modal'); openHistoryScreen(); });
        await expect(p.locator('#view-history')).toHaveClass(/\bopen\b/);
        bad.push(...(await p.evaluate(BACKGROUNDS)).map(b => 'Macro History: ' + b));
        // Every combination is reported, not only the first that fails
        expect.soft(bad, `${style} ${theme}: text below WCAG AA`).toEqual([]);
        expect.soft(errors, `${style} ${theme}: uncaught errors`).toEqual([]);
        // Retro's Light theme is amber on cream: the chosen menu item is too, not the Dark theme's green
        if (style === 'retro') {
          const active = await p.evaluate(() => getComputedStyle(document.querySelector('nav button.active')).backgroundColor);
          expect.soft(active, 'Retro: chosen menu item').toBe(await rgbOf(p, scheme === 'light' ? '#836313' : '#00ff41'));
        }
        await p.close();
      });
    }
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
    test.skip(!onEnginePhone(testInfo), 'one phone per engine');
    process.env.PW_EXPERIMENTAL_SERVICE_WORKER_NETWORK_EVENTS = '1'; // lets context.route see the worker's requests (Chromium)
    browser = await playwright[browserName].launch();
    const { viewport, userAgent, deviceScaleFactor, isMobile, hasTouch } = testInfo.project.use;
    serve.files = null;
    context = await browser.newContext({ viewport, userAgent, deviceScaleFactor, isMobile, hasTouch, baseURL: 'http://127.0.0.1:' + server.address().port, serviceWorkers: 'allow' });
    errors = [];
    context.on('page', p => p.on('pageerror', err => errors.push(err.message)));
    await watchCsp(context, errors); // a policy violation fails the test like an error
    await context.route(url => url.hostname !== '127.0.0.1' && url.hostname !== 'localhost', route => route.abort());
    // Each page counts its own loads (see loadsSoFar)
    await context.addInitScript(() => {
      if (location.origin !== 'null') sessionStorage.setItem('mt_t_loads', String(Number(sessionStorage.getItem('mt_t_loads') || 0) + 1));
    });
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
  // How many times this tab has really loaded a page, counted by the page itself: Firefox also
  // gives Playwright a 'load' when the app only adds a history entry (seen in CI), so page.on('load')
  // would count loads that never happened. NaN while a page is part-way through loading.
  const loadsSoFar = p => p.evaluate(() => location.origin === 'null' ? 0 : Number(sessionStorage.getItem('mt_t_loads') || 0)).catch(() => NaN);
  // Loads from now on
  const countLoads = async p => { const base = await loadsSoFar(p); return async () => (await loadsSoFar(p)) - base; };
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

  // The live app before December 2026, opened for the first time, reloads itself once its first worker
  // takes over (later in Firefox than in Chromium). Waits for that, then opens it again.
  async function openOldApp() {
    const page = await context.newPage();
    await page.goto('/');
    await page.waitForFunction(() => navigator.serviceWorker.controller);
    await expect.poll(() => loadsSoFar(page), { timeout: 5000 }).toBeGreaterThanOrEqual(2).catch(() => {});
    await page.waitForLoadState();
    await page.goto('/'); // the old app, opened again
    return page;
  }

  test('a first visit installs the app for offline use without reloading', async () => {
    const page = await context.newPage();
    await page.goto('/');
    await page.waitForFunction(() => navigator.serviceWorker.controller);
    await page.waitForTimeout(1500);
    expect(await loadsSoFar(page)).toBe(1);
    expect(await inCharge(page)).toEqual({ waiting: false, worker: CURRENT, caches: ['macro-tracker-' + CURRENT] });
  });

  // The live app before December 2026 reloads its page when a new worker installs and again when
  // one takes over. A new worker that took over at once made those reloads cut each other off:
  // the app froze, or the new worker was left waiting. The old page and worker come from
  // tests/fixtures (their update code, unchanged, stored as .txt).
  test('updating from the version live before December 2026 reloads once and the new version takes over', async () => {
    serve.files = { page: fs.readFileSync(path.join(OLD, 'index.html.txt')), sw: fs.readFileSync(path.join(OLD, 'sw.js.txt')) };
    const page = await openOldApp();
    expect(await page.evaluate(() => caches.keys())).toEqual(['macro-tracker-2026-10-08.1']);
    const before = await storage(page);
    const kept = async p => { const now = await storage(p); return Object.fromEntries(Object.keys(before).map(k => [k, now[k]])); };
    const loads = await countLoads(page);

    serve.files = null; // this version is published; the open app looks for it
    // (the old page reloads itself when the new worker installs, which in Firefox can come before update() answers)
    await page.evaluate(() => navigator.serviceWorker.getRegistration().then(r => r.update())).catch(() => {});
    await expect.poll(() => version(page).catch(() => null), { timeout: 10000 }).toBe(CURRENT);
    await expect.poll(() => inCharge(page), { timeout: 10000 }).toEqual({ waiting: false, worker: CURRENT, caches: ['macro-tracker-' + CURRENT] });
    await page.waitForTimeout(1000);
    expect(await loads()).toBe(1);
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

  test('the next update after this version offers a button and reloads only when it is tapped', async () => {
    const next = CURRENT.replace(/\.(\d+)$/, (m, n) => '.' + (Number(n) + 1));
    const bump = f => fs.readFileSync(path.join(ROOT, f), 'utf8').split(CURRENT).join(next);
    const page = await context.newPage();
    await page.goto('/');
    await page.waitForFunction(() => navigator.serviceWorker.controller);
    await page.goto('/');
    const before = await storage(page);
    const loads = await countLoads(page);

    serve.files = { page: bump('index.html'), sw: bump('sw.js') };
    await page.evaluate(() => navigator.serviceWorker.getRegistration().then(r => r.update()));
    await expect(page.locator('#update-notice')).toBeVisible({ timeout: 10000 });
    await expect.poll(() => inCharge(page), { timeout: 10000 }).toEqual({ waiting: false, worker: next, caches: ['macro-tracker-' + next] });
    await page.waitForTimeout(4000); // past the moment a page asks a waiting worker to take over
    expect(await loads()).toBe(0); // nothing reloads by itself
    expect(await version(page)).toBe(CURRENT);

    await page.locator('#update-notice').click();
    await expect.poll(() => version(page).catch(() => null), { timeout: 10000 }).toBe(next);
    await page.waitForTimeout(2000);
    expect(await loads()).toBe(1);
    await expect(page.locator('#update-notice')).toHaveCount(0);
    const now = await storage(page);
    expect(Object.fromEntries(Object.keys(before).map(k => [k, now[k]]))).toEqual(before);
  });

  // GitHub Pages' cache can serve the old page after the new worker. The page offers the update,
  // reloads once when it is tapped, gets the old page again, and never reloads by itself.
  test('an old copy of the page under a newer worker reloads only when tapped, never in a loop', async () => {
    const next = CURRENT.replace(/\.(\d+)$/, (m, n) => '.' + (Number(n) + 1));
    const page = await context.newPage();
    await page.goto('/');
    await page.waitForFunction(() => navigator.serviceWorker.controller);
    await page.goto('/');
    const loads = await countLoads(page);

    serve.files = { page: fs.readFileSync(path.join(ROOT, 'index.html')), sw: fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8').split(CURRENT).join(next) };
    await page.evaluate(() => navigator.serviceWorker.getRegistration().then(r => r.update()));
    await expect(page.locator('#update-notice')).toBeVisible({ timeout: 10000 });
    await page.waitForTimeout(4000);
    expect(await loads()).toBe(0);
    await page.locator('#update-notice').click();
    await expect.poll(loads, { timeout: 10000 }).toBe(1);
    await page.waitForLoadState();
    await page.evaluate(() => navigator.serviceWorker.getRegistration().then(r => r.update())); // later checks change nothing
    await page.waitForTimeout(5000);
    expect(await page.evaluate(async () => [!!(await navigator.serviceWorker.getRegistration()).waiting, (await caches.keys()).filter(k => !k.includes('-lib-'))])).toEqual([false, ['macro-tracker-' + next]]);
    expect(await loads()).toBe(1);
    expect(await version(page)).toBe(CURRENT);
  });

  // A worker of this version can be left waiting behind the live one (the live page's reload got
  // the old page again). The next version must still wait while the live version is in charge,
  // even though the waiting worker's cache has the entry that says "safe to take over".
  test('the next version waits while the live version is in charge, even with this version left waiting', async () => {
    const OLD_PAGE = fs.readFileSync(path.join(OLD, 'index.html.txt'));
    const next = CURRENT.replace(/\.(\d+)$/, (m, n) => '.' + (Number(n) + 1));
    serve.files = { page: OLD_PAGE, sw: fs.readFileSync(path.join(OLD, 'sw.js.txt')) };
    const page = await openOldApp();
    const state = p => p.evaluate(async () => { const r = await navigator.serviceWorker.getRegistration(); return { live: /2026-10-08\.1/.test(document.body.textContent), waiting: !!r.waiting, caches: (await caches.keys()).sort() }; });

    // The old page reloads itself when a worker installs, which can cut an update check short: a
    // failed check is caught in the page (and noted here), not left to count as an uncaught error.
    const update = p => p.evaluate(() => navigator.serviceWorker.getRegistration().then(r => r.update())
      .catch(e => console.log('update check failed: ' + e))).catch(() => {});
    page.on('console', m => { if (m.text().startsWith('update check failed')) console.log(m.text()); });

    // Each time a worker installs, the old page reloads itself once. In Safari's engine the next
    // version was sometimes never installed, probably because it was asked for while that reload
    // was under way, so each step waits for the reload first.
    const updateAndReload = async () => {
      const before = await loadsSoFar(page);
      await update(page);
      await expect.poll(() => loadsSoFar(page), { timeout: 10000 }).toBe(before + 1);
      await page.waitForLoadState();
    };

    serve.files = { page: OLD_PAGE, sw: fs.readFileSync(path.join(ROOT, 'sw.js')) }; // this version's worker, the old page still served
    await updateAndReload();
    await expect.poll(() => state(page).catch(() => null), { timeout: 10000 }).toEqual({ live: true, waiting: true, caches: ['macro-tracker-2026-10-08.1', 'macro-tracker-' + CURRENT].sort() });

    serve.files = { page: OLD_PAGE, sw: fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8').split(CURRENT).join(next) };
    await updateAndReload();
    const both = { live: true, waiting: true, caches: ['macro-tracker-2026-10-08.1', 'macro-tracker-' + CURRENT, 'macro-tracker-' + next].sort() };
    await expect.poll(() => state(page).catch(() => null), { timeout: 10000 }).toEqual(both);
    await page.waitForTimeout(3000); // and it still waits
    expect(await state(page)).toEqual(both);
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
    test.skip(!onEnginePhone(testInfo), 'date logic does not depend on screen size');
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

// ─── Backups and damaged saved data ──────────────────────────────────────────
// Not about screen size either, so these also run on one phone project only.

function allStorage(page) {
  return page.evaluate(() => Object.fromEntries(Object.keys(localStorage).sort().map(k => [k, localStorage.getItem(k)])));
}

// Picks a file through the real Import JSON code path. `answer` handles the confirm.
async function importFile(page, testInfo, name, content) {
  const file = testInfo.outputPath(name);
  fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.evaluate(() => importData())]);
  await chooser.setFiles(file);
}

test.describe('backups and damaged data', () => {
  test.use({ timezoneId: 'Europe/London' });
  test.beforeEach(async ({ page }, testInfo) => {
    test.skip(!onEnginePhone(testInfo), 'does not depend on screen size');
    await page.clock.install({ time: new Date('2026-12-01T12:00:00Z') });
  });

  test('a wrong or damaged backup file never replaces good data', async ({ page }, testInfo) => {
    await seedWith(page, {
      mt_logs: [dayWith('2026-12-01', 500)],
      mt_weight_log: [{ date: '2026-12-01', weight: 80 }],
      mt_display_prefs: { adminMode: true, tabs: { today: true, log: true, recipes: true, trends: true, fasting: true }, sections: {} },
    });
    await page.goto('/');
    await expect(page.locator('#kcal-val')).toHaveText('500');
    const before = await allStorage(page);
    const dialogs = [];
    let answer = 'dismiss';
    page.on('dialog', d => { dialogs.push(d.message()); d[answer](); });

    // Refused before any question is asked, with nothing written.
    for (const [name, content, said] of [
      ['unrelated.json', { hello: 'world' }, 'Nothing Macrolog can use'],
      ['array.json', [1, 2, 3], 'not a Macrolog backup'],
      ['logs-null.json', { logs: null }, 'could not be read (food log)'],
      ['logs-object.json', { logs: { '2026-12-01': [] } }, 'could not be read (food log)'],
      ['settings-null.json', { settings: null }, 'could not be read (targets and settings)'],
      ['other-app.json', { app: 'something-else', logs: [] }, 'different app'],
      ['not-json.json', 'this is not json', 'not a JSON file'],
    ]) {
      await importFile(page, testInfo, name, content);
      await expect(page.locator('#toast'), name).toContainText(said);
      expect(await allStorage(page), name).toEqual(before);
    }
    expect(dialogs).toEqual([]);

    // A day without entries is usable: the question says what is in the file, and saying no changes nothing.
    await importFile(page, testInfo, 'day-without-entries.json', { logs: [{ date: '2026-12-01', notes: 'hi' }] });
    await expect.poll(() => dialogs.length).toBe(1);
    expect(dialogs[0]).toContain('1 day of food logs');
    expect(await allStorage(page)).toEqual(before);

    // An empty displayPrefs object is merged over the defaults and keeps this device's Developer Mode.
    answer = 'accept';
    let reloaded = page.waitForEvent('load');
    await importFile(page, testInfo, 'display-prefs-empty.json', { displayPrefs: {} });
    await reloaded;
    await expect(page.locator('#kcal-val')).toHaveText('500');
    const after = await allStorage(page);
    const prefs = JSON.parse(after.mt_display_prefs);
    expect(prefs.adminMode).toBe(true);
    expect(prefs.tabs).toMatchObject({ today: true, log: true, recipes: true, trends: true, fasting: true });
    expect(prefs.sections).toMatchObject({ 'today-food-log': true });
    delete after.mt_display_prefs;
    const { mt_display_prefs, ...rest } = before;
    expect(after).toEqual(rest);

    // Accepting the day without entries: Today still works after the reload.
    reloaded = page.waitForEvent('load');
    await importFile(page, testInfo, 'day-without-entries.json', { logs: [{ date: '2026-12-01', notes: 'hi' }] });
    await reloaded;
    await expect(page.locator('#food-log-list')).toContainText('No foods logged yet');
    expect(await stored(page, 'mt_logs')).toEqual([{ date: '2026-12-01', notes: 'hi', entries: [] }]);
    await expect(page.locator('#data-problem-notice')).toBeHidden();
  });

  test('export then import gives back every saved item exactly', async ({ page }, testInfo) => {
    const day = (date, extra) => ({ date, notes: 'Felt good', entries: [
      { id: 'e1' + date, name: 'Porridge', meal: 'Breakfast', kcal: 320, protein: 11, carbs: 52, fat: 7, fibre: 5, sugar: 10, satFat: 1.2, sodium: 0.1, potassium: 0, cholesterol: 0, weight: 300, barcode: null, per100kcal: 106.7, per100protein: 3.7, per100carbs: 17.3, per100fat: 2.3, ...extra },
      { id: 'e2' + date, name: 'Quick snack', meal: 'Snacks', kcal: 150, protein: 3, carbs: 20, fat: 6, fibre: 0, sugar: 0, weight: null, barcode: null },
    ] });
    await seedWith(page, {
      mt_settings: { kcal: 2100, protein: 150, carbs: 220, fat: 70, fibre: 32, sugarLimit: 50, waterTarget: 2500 },
      // A field this version does not know (as a newer or beta version might write) must survive.
      mt_logs: [day('2026-11-30', { betaField: { keep: 'me' } }), day('2026-12-01')],
      mt_recipes: [{ id: 'r1', name: 'Chilli', totalWeight: 1200, totalNutrition: { kcal: 1500, protein: 120, carbs: 100, fat: 50 },
        ingredients: [{ name: 'Beef mince', weight: 500, kcal: 250, protein: 26, carbs: 0, fat: 15 }] }],
      mt_custom_foods: [{ id: 'c1', name: 'Oat milk', kcal: 46, protein: 1, carbs: 6.7, fat: 1.5, defaultWeight: 200, barcode: '5011' }],
      mt_barcode_cache: { '5011': { name: 'Oat milk', kcal: 46, protein: 1, carbs: 6.7, fat: 1.5, defaultWeight: 200, barcode: '5011' } },
      mt_daily_targets: { '2026-11-30': { kcal: 2900, protein: 160, carbs: 400, fat: 80, fibre: 32 } },
      mt_weight_log: [{ date: '2026-11-30', weight: 80.4 }, { date: '2026-12-01', weight: 80.1 }],
      mt_water_log: { '2026-11-30': 2000, '2026-12-01': 750 },
      mt_exercise_log: [{ id: 'x1', date: '2026-11-30', name: 'Run', duration_min: 45, kcal_burned: 520 }],
      mt_if_settings: { enabled: true, windowHours: 8, startHour: 12 },
      mt_if_log: [{ date: '2026-11-30', fastStart: '2026-11-30T20:00:00.000Z', fastEnd: '2026-12-01T12:00:00.000Z', completed: true }],
      mt_recipe_draft: { name: 'Soup', totalWeight: '900', ingredients: [{ name: 'Leek', weight: 300, kcal: 31, protein: 1.5, carbs: 7, fat: 0.3 }], panEmpty: '', panPlusFood: '' },
      mt_ai_daily_summary: { '2026-11-30': { headline: 'Good day', wins: ['Protein'], improvements: [], focus_tomorrow: 'Fibre' } },
      mt_ai_weekly_summary: { '2026-11-30': { headline: 'Solid week' } },
      mt_ai_settings: { enabled: true, provider: 'claude', key: 'sk-secret-ai-key', model: '' },
    });
    // The browser answers the request to keep the data at once (Firefox would wait for the person)
    await mockKeepData(page, false, false);
    await page.goto('/');
    await quickAdd(page, SNACK); // one entry made by the live code path
    // That save asks the browser once to keep the data; wait for its answer to be stored
    await expect.poll(() => page.evaluate(() => localStorage.getItem('mt_persist_asked'))).toBe('denied');
    await page.evaluate(() => {
      localStorage.setItem('syncServerUrl', 'http://127.0.0.1:9');
      localStorage.setItem('syncApiKey', 'secret-sync-key');
      setTheme('light');
      populateDisplayPrefToggles();
      document.getElementById('pref-admin-mode').checked = true;
      document.getElementById('pref-sec-today-notes').checked = false;
      saveDisplayPrefs();
    });
    const before = await allStorage(page);

    await openDataSection(page);
    await expect(page.locator('#data-body')).toContainText('API keys and sync settings are not included');
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export JSON' }).click()]);
    const file = testInfo.outputPath('full-backup.json');
    await download.saveAs(file);
    const text = fs.readFileSync(file, 'utf8');
    const backup = JSON.parse(text);
    expect(backup).toMatchObject({ app: 'macrolog', formatVersion: 2, theme: 'light', recipeDraft: { name: 'Soup' } });
    expect(backup.appVersion).toMatch(/^\d{4}-\d{2}-\d{2}\.\d+$/);
    expect(Number.isNaN(Date.parse(backup.exportedAt))).toBe(false);
    expect(Object.keys(backup.barcodeCache)).toEqual(['5011']);
    expect(backup.aiDailySummary).toHaveProperty('2026-11-30');
    for (const secret of ['sk-secret-ai-key', 'secret-sync-key', '127.0.0.1:9']) expect(text).not.toContain(secret);
    // Device preferences written meanwhile (export time, the browser's answer about keeping data)
    // are not in the backup, and importing leaves them as they are.
    const prefs = await page.evaluate(() => [localStorage.getItem('mt_last_export'), localStorage.getItem('mt_persist_asked')]);
    expect(prefs[0]).not.toBeNull();

    // Change things, then restore the file over them.
    await page.evaluate(() => {
      setTheme('dark');
      localStorage.removeItem('mt_recipe_draft');
      addWater(250);
      deleteCustomFood(0);
    });
    let confirmText = '';
    page.once('dialog', d => { confirmText = d.message(); d.accept(); });
    const reloaded = page.waitForEvent('load');
    await importFile(page, testInfo, 'full-backup.json', text);
    await reloaded;
    expect(confirmText).toContain('2 days of food logs');
    expect(confirmText).toContain('1 recipe');
    expect(confirmText).toContain('1 saved food');
    expect(confirmText).not.toContain('left out');
    const after = await allStorage(page);
    expect([after.mt_last_export || null, after.mt_persist_asked || null]).toEqual(prefs);
    for (const k of ['mt_last_export', 'mt_persist_asked']) { delete after[k]; delete before[k]; }
    // Beta: the made-up sync address here cannot be reached, and whether beta has noted that yet
    // (mt_sync_failing) depends on timing
    delete after.mt_sync_failing; delete before.mt_sync_failing;
    // Beta: on a synced device the import also tells the next two-way sync to merge, not delete
    expect(after).toEqual({ ...before, mt_sync_base: JSON.stringify({ importKeep: true }) });
    await expect(page.locator('#data-problem-notice')).toBeHidden();
  });

  test('an older backup without the newer parts still imports', async ({ page }, testInfo) => {
    await seedWith(page, {});
    await page.goto('/');
    const old = { logs: [dayWith('2026-12-01', 640)], recipes: [], customFoods: [], settings: TARGETS,
      dailyTargets: {}, weightLog: [], waterLog: {}, exerciseLog: [], ifSettings: { enabled: false, windowHours: 8, startHour: 12 }, ifLog: [],
      displayPrefs: { adminMode: false, tabs: { today: true, log: true, recipes: true, trends: true, fasting: true }, sections: {} } };
    page.once('dialog', d => d.accept());
    const reloaded = page.waitForEvent('load');
    await importFile(page, testInfo, 'old-format.json', old);
    await reloaded;
    await expect(page.locator('#kcal-val')).toHaveText('640');
  });

  test('damaged saved data: the app still starts, says so, and keeps the original', async ({ page }) => {
    await seedWith(page, {});
    await page.goto('/');
    const notice = page.locator('#data-problem-notice');
    await expect(notice).toBeHidden();
    for (const [key, raw] of [
      ['mt_logs', 'null'],
      ['mt_logs', JSON.stringify([{ date: '2026-12-01', notes: 'x' }])],
      ['mt_weight_log', '{}'],
      ['mt_display_prefs', '{"tabs":null}'],
      ['mt_settings', '{not json'],
    ]) {
      await page.evaluate(([key, raw, targets]) => {
        localStorage.clear();
        localStorage.setItem('mt_tour_complete', '1');
        localStorage.setItem('mt_settings', JSON.stringify(targets));
        localStorage.setItem(key, raw);
      }, [key, raw, TARGETS]);
      await page.reload();
      await expect(notice, raw).toBeVisible();
      await expect(page.locator('#food-log-list'), raw).toContainText('No foods logged yet');
      expect(await page.evaluate(k => localStorage.getItem('mt_corrupt_' + k), key), raw).toBe(raw);
      await notice.getByRole('button', { name: 'Dismiss' }).click();
      await expect(notice).toBeHidden();
      await quickAdd(page, SNACK);
      await openView(page, 'Today');
      await expect(page.locator('#food-log-list .log-entry').filter({ hasText: SNACK.name })).toBeVisible();
      expect(await page.evaluate(k => localStorage.getItem('mt_corrupt_' + k), key), raw).toBe(raw);
    }
    // Trends and Fasting still open after starting with damaged data.
    await openView(page, 'Trends');
    await openView(page, 'Fasting');

    // If the original cannot be kept (storage full), ordinary saves leave it alone.
    await page.addInitScript(() => {
      const set = Storage.prototype.setItem;
      Storage.prototype.setItem = function (k, v) {
        if (String(k).startsWith('mt_corrupt_')) throw new DOMException('full', 'QuotaExceededError');
        return set.call(this, k, v);
      };
    });
    await page.evaluate(() => { localStorage.clear(); localStorage.setItem('mt_tour_complete', '1'); localStorage.setItem('mt_logs', 'null'); });
    await page.reload();
    await expect(notice).toBeVisible();
    await page.evaluate(() => saveDayLog(todayKey(), { date: todayKey(), entries: [] }));
    expect(await page.evaluate(() => localStorage.getItem('mt_logs'))).toBe('null');
    // The notice's export still carries that original, since no copy of it could be made.
    const [download] = await Promise.all([page.waitForEvent('download'), notice.getByRole('button', { name: 'Export backup' }).click()]);
    const backup = JSON.parse(fs.readFileSync(await download.path(), 'utf8'));
    expect(backup.unreadableData).toEqual({ mt_corrupt_mt_logs: 'null' });
  });

  test('numbers from the sync server are checked, and its targets apply to today only', async ({ page }) => {
    // No fibre recorded (missing), sugar set to 0 by the user
    const entry = (id, extra) => ({ id, name: 'Food ' + id, meal: 'Lunch', weight: 100, kcal: 100, protein: 5, carbs: 10, fat: 2, sugar: 0, ...extra });
    await seedWith(page, { mt_logs: [{ date: '2026-12-01', entries: [entry('a'), entry('b'), entry('c')] }] });
    await page.addInitScript(() => localStorage.setItem('syncServerUrl', 'https://sync.test'));
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
    await page.route('https://sync.test/**', route => {
      const req = route.request();
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
      // Beta: a server without two-way sync (no /sync/state) gets the old one-way fibre fetch
      if (req.url().endsWith('/sync/state')) return route.fulfill({ status: 404, headers: cors, body: '' });
      const body = req.url().endsWith('/sync/targets')
        ? { date: '2026-12-01', kcal: '2900', protein: 200, carbs: 'lots', fat: -5 }
        : { logs: [{ date: '2026-12-01', entries: [{ id: 'a', name: 'Food a', weight: 100, fibre: '5', sugar: 3 },
            { id: 'b', name: 'Food b', weight: 100, fibre: '7', sugar: '99999' },
            { id: 'c', name: 'Food c', weight: 200, fibre: 4 }, null] }, null] }; // c was edited here since
      return route.fulfill({ status: 200, contentType: 'application/json', headers: cors, body: JSON.stringify(body) });
    });
    await page.goto('/');
    await expect.poll(async () => (await stored(page, 'mt_daily_targets'))['2026-12-01'])
      .toEqual({ kcal: 2900, protein: 200, carbs: TARGETS.carbs, fat: TARGETS.fat, fibre: TARGETS.fibre });
    expect(await stored(page, 'mt_settings')).toEqual(TARGETS);
    // Only missing values are filled, a 0 the user set stays, and an edited entry is left alone
    await expect.poll(async () => (await stored(page, 'mt_logs'))[0].entries.map(e => [e.fibre, e.sugar]))
      .toEqual([[5, 0], [7, 0], [undefined, 0]]);
    await expect(page.locator('#kcal-remaining')).toHaveText('2600');
    await expect(page.locator('#macro-bars .bar-text').last()).toHaveText('12/30g');
  });
});

// ─── Saved and synced values are shown as text, never as markup ──────────────

test.describe('hostile stored values', () => {
  test.use({ timezoneId: 'Europe/London' });
  test.beforeEach(async ({ page }, testInfo) => {
    test.skip(!onEnginePhone(testInfo), 'does not depend on screen size');
    await page.clock.install({ time: new Date('2026-12-01T12:00:00Z') });
  });

  const BAD = '<img src=x onerror="window.__xss=1">';
  const ADMIN = { adminMode: true, tabs: { today: true, log: true, recipes: true, trends: true, fasting: true }, sections: {} };

  // Nothing in the page may have been built from a stored value.
  async function expectNothingInjected(page, where) {
    await page.waitForTimeout(100);
    expect(await page.evaluate(() => window.__xss), `script ran: ${where}`).toBeUndefined();
    expect(await page.locator('img[src="x"]').count(), `element built from data: ${where}`).toBe(0);
  }

  function hostileStorage() {
    return {
      mt_settings: { kcal: BAD, protein: BAD, carbs: BAD, fat: BAD, fibre: BAD, sugarLimit: 60 },
      mt_daily_targets: { '2026-12-01': { kcal: BAD, protein: BAD, carbs: BAD, fat: BAD } },
      mt_logs: [{ date: '2026-12-01', notes: '', entries: [
        { id: 'a', name: 'Plain', meal: BAD, kcal: 300, protein: 20, carbs: 10, fat: 5, weight: BAD },
        { id: 'b', name: 'Other', meal: 'Lunch', kcal: 200, protein: 10, carbs: 10, fat: 5, weight: BAD,
          per100kcal: BAD, per100protein: BAD },
      ] }],
      mt_weight_log: [
        { date: '2026-11-30', weight: 80 },
        { date: '2026-12-01', weight: BAD },
        { date: BAD, weight: BAD },
      ],
      mt_exercise_log: [
        { id: "x');window.__xss=1;('", date: '2026-12-01', name: 'Bad one', duration_min: BAD, kcal_burned: BAD },
        { id: 'keep', date: '2026-12-01', name: 'Good one', duration_min: 20, kcal_burned: 100 },
      ],
      mt_custom_foods: [{ id: 'f1', name: 'Hostile food', kcal: BAD, protein: BAD, carbs: BAD, fat: BAD }],
      mt_recipes: [{ id: 'r1', name: 'Hostile recipe', totalWeight: 100,
        totalNutrition: { kcal: 100, protein: 1, carbs: 1, fat: 1 },
        ingredients: [{ name: 'Ing', kcal: 10, protein: 1, carbs: 1, fat: 1, weight: BAD }] }],
      mt_display_prefs: ADMIN,
    };
  }

  test('no screen turns a stored value into markup', async ({ page }) => {
    await seedWith(page, hostileStorage());
    await page.goto('/');
    await page.waitForTimeout(300);
    await expectNothingInjected(page, 'Today');

    await page.evaluate(() => showMacroBreakdown('protein', 'Protein', 'g'));
    await expectNothingInjected(page, 'macro breakdown');
    await page.evaluate(() => closeMacroBreakdown());

    await page.evaluate(() => openHistoryScreen());
    await page.evaluate(() => { const b = document.querySelector('.hist-bar'); if (b) b.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 50, clientY: 100 })); });
    await expectNothingInjected(page, 'History');
    await page.evaluate(() => closeHistoryScreen());

    await page.evaluate(() => openWeightHistory());
    await expectNothingInjected(page, 'weight history');
    await page.evaluate(() => closeModal('weight-history-modal'));

    await openView(page, 'Trends');
    await expectNothingInjected(page, 'Trends');
    // Tooltips read values back out of the chart's data attributes; even if one held markup it must stay text.
    await page.evaluate(bad => {
      document.querySelectorAll('#trends-svg [data-date]').forEach(el => {
        for (const k of ['kcal', 'target', 'protein', 'carbs', 'fat', 'weight', 'date']) el.dataset[k] = bad;
        el.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 60, clientY: 60 }));
      });
    }, BAD);
    await expectNothingInjected(page, 'Trends tooltips');
    expect(await page.locator('#trends-tooltip').textContent()).toContain('<img');

    await openView(page, 'Settings');
    await expect(page.locator('#custom-foods-list')).toContainText('Hostile food');
    await expectNothingInjected(page, 'saved foods');

    await openView(page, 'Recipes');
    await page.evaluate(() => openEditRecipe(0));
    await expect(page.locator('#recipe-ingredients-list')).toContainText('Ing');
    await expectNothingInjected(page, 'recipe editor');

    await openView(page, 'Log Food');
    await page.evaluate(() => { switchLogTab('search', document.querySelector('#view-log .tabs button')); renderFrequentFoods(); });
    await expectNothingInjected(page, 'frequent foods');
  });

  test('deleting a weight entry or an exercise removes the right one', async ({ page }) => {
    await seedWith(page, {
      mt_weight_log: [{ date: '2026-11-28', weight: 80 }, { date: '2026-11-29', weight: 81 }, { date: '2026-11-30', weight: 82 }],
      mt_exercise_log: [
        { id: 'one', date: '2026-12-01', name: 'First', duration_min: 10, kcal_burned: 100 },
        { id: 'two', date: '2026-11-30', name: 'Elsewhere', duration_min: 10, kcal_burned: 50 },
        { id: 'three', date: '2026-12-01', name: 'Third', duration_min: 20, kcal_burned: 200 },
      ],
    });
    await page.goto('/');
    await page.evaluate(() => openWeightHistory());
    const rows = page.locator('#weight-history-list button[title="Delete"]');
    await expect(rows).toHaveCount(3);
    await rows.nth(1).click(); // newest first: 82, 81, 80 -> removes 81
    expect((await stored(page, 'mt_weight_log')).map(e => e.weight)).toEqual([80, 82]);
    await page.evaluate(() => closeModal('weight-history-modal'));

    await expect(page.locator('#exercise-list .exercise-entry')).toHaveCount(2);
    await page.locator('#exercise-list .exercise-entry').filter({ hasText: 'Third' }).locator('button').click();
    expect((await stored(page, 'mt_exercise_log')).map(e => e.id)).toEqual(['one', 'two']);
    await expect(page.locator('#exercise-list')).not.toContainText('Third');
    await expect(page.locator('#exercise-list')).toContainText('First');
  });

  test('a badly shaped saved AI reply no longer breaks Today', async ({ page }) => {
    await seedWith(page, {
      mt_ai_settings: { enabled: true, provider: 'claude', key: 'k' },
      mt_ai_daily_summary: { '2026-12-01': { headline: 5, wins: 'a sentence, not a list', improvements: { a: 1 }, focus_tomorrow: ['x'] } },
      mt_display_prefs: ADMIN,
    });
    await page.goto('/');
    await expect(page.locator('#ai-daily-body')).toContainText('a sentence, not a list');
    await expect(page.locator('#water-card, #exercise-card').first()).toBeVisible();
    expect(await page.evaluate(() => formatAIDailySummary(null))).toBeTruthy();
    expect(await page.evaluate(() => formatAIWeeklySummary({ patterns: 'one', recommendations: 7 }))).toContain('one');
  });

  test('only product barcodes are looked up', async ({ page }) => {
    await seedWith(page, {});
    const requested = [];
    await page.route('https://world.openfoodfacts.org/**', route => {
      requested.push(route.request().url());
      return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' },
        body: JSON.stringify({ status: 1, product: { product_name: 'Test beans', nutriments: { 'energy-kcal_100g': 80 } } }) });
    });
    await page.goto('/');
    const qr = await page.evaluate(async () => ({ r: await lookupBarcode('https://example.com/a?b#c'), msg: barcodeFailMessage() }));
    expect(qr.r).toBeNull();
    expect(qr.msg).toContain('not a product barcode');
    expect(await page.evaluate(() => lookupBarcode('12345'))).toBeNull(); // too short
    expect(await page.evaluate(() => lookupBarcode('123456789012345'))).toBeNull(); // too long
    expect(requested).toEqual([]);
    const ok = await page.evaluate(() => lookupBarcode('  5000169005743 '));
    expect(ok.name).toBe('Test beans');
    expect(ok.barcode).toBe('5000169005743');
    expect(requested).toEqual(['https://world.openfoodfacts.org/api/v0/product/5000169005743.json']);
    // Spaces inside a code and a 14-digit case code (ITF-14) are still looked up
    expect((await page.evaluate(() => lookupBarcode('5000 1690 0574 3'))).barcode).toBe('5000169005743');
    expect((await page.evaluate(() => lookupBarcode('15000169005740'))).barcode).toBe('15000169005740');
  });

  test('a Delete drawn before another tab changed the list removes the record shown, or nothing', async ({ page }) => {
    const seed = {
      mt_weight_log: [{ date: '2026-11-28', weight: 80 }, { date: '2026-11-29', weight: 81 }, { date: '2026-11-30', weight: 82 }],
      mt_exercise_log: [
        { id: 'one', date: '2026-12-01', name: 'First', duration_min: 10, kcal_burned: 100 },
        { date: '2026-12-01', name: 'No id', duration_min: 5, kcal_burned: 30 },
        { id: 'three', date: '2026-12-01', name: 'Third', duration_min: 20, kcal_burned: 200 },
      ],
    };
    await seedWith(page, seed);
    await page.goto('/');
    await page.evaluate(() => openWeightHistory());
    // Another tab adds an earlier weigh-in (the list is kept in date order, so positions shift)
    await page.evaluate(() => {
      const w = JSON.parse(localStorage.getItem('mt_weight_log'));
      w.unshift({ date: '2026-11-27', weight: 79 });
      localStorage.setItem('mt_weight_log', JSON.stringify(w));
    });
    await page.locator('#weight-history-list button[title="Delete"]').nth(1).click(); // shown as 81
    expect((await stored(page, 'mt_weight_log')).map(e => e.weight)).toEqual([79, 80, 82]);
    await page.evaluate(() => closeModal('weight-history-modal'));

    const ex = page.locator('#exercise-list .exercise-entry');
    const otherTab = fn => page.evaluate(fn);
    // Another tab deletes "First"; this tab still shows it: deleting it here does nothing
    await otherTab(() => localStorage.setItem('mt_exercise_log', JSON.stringify(JSON.parse(localStorage.getItem('mt_exercise_log')).slice(1))));
    await ex.filter({ hasText: 'First' }).locator('button').click();
    expect((await stored(page, 'mt_exercise_log')).map(e => e.name)).toEqual(['No id', 'Third']);
    // Another tab logs an exercise at the front; deleting "No id" here still removes "No id"
    await otherTab(() => localStorage.setItem('mt_exercise_log', JSON.stringify([{ id: 'new', date: '2026-12-01', name: 'New', duration_min: 1, kcal_burned: 5 }, ...JSON.parse(localStorage.getItem('mt_exercise_log'))])));
    await ex.filter({ hasText: 'No id' }).locator('button').click();
    expect((await stored(page, 'mt_exercise_log')).map(e => e.name)).toEqual(['New', 'Third']);
    // A weigh-in changed in the other tab is not deleted either
    await page.evaluate(() => openWeightHistory());
    await page.evaluate(() => {
      const w = JSON.parse(localStorage.getItem('mt_weight_log'));
      w[w.length - 1].weight = 83;
      localStorage.setItem('mt_weight_log', JSON.stringify(w));
    });
    await page.locator('#weight-history-list button[title="Delete"]').first().click();
    expect((await stored(page, 'mt_weight_log')).map(e => e.weight)).toEqual([79, 80, 83]);
  });

  test('names with quotes, backslashes and markup work in every list button', async ({ page }) => {
    const NAME = `Sainsbury's "best" \\ <b>beans</b> & '); window.__xss=1; ('`;
    await seedWith(page, {
      mt_logs: [{ date: '2026-12-01', notes: '', entries: [
        { id: 'a', name: NAME, meal: 'Lunch', kcal: 300, protein: 20, carbs: 10, fat: 5, weight: 150 },
        { id: 'b', name: 'Plain', meal: 'Lunch', kcal: 100, protein: 1, carbs: 1, fat: 1 },
      ] }],
      mt_custom_foods: [{ id: 'f1', name: NAME, kcal: 100, protein: 1, carbs: 1, fat: 1 }],
      mt_recipes: [{ id: 'r1', name: NAME, totalWeight: 100, totalNutrition: { kcal: 100, protein: 1, carbs: 1, fat: 1 },
        ingredients: [{ name: NAME, kcal: 10, protein: 1, carbs: 1, fat: 1, weight: 100 }] }],
      mt_exercise_log: [{ id: NAME, date: '2026-12-01', name: NAME, duration_min: 10, kcal_burned: 100 }],
      mt_weight_log: [{ date: '2026-11-30', weight: 80 }],
      mt_display_prefs: ADMIN,
    });
    await page.goto('/');
    await expect(page.locator('#view-today')).toContainText(NAME);
    await page.locator('.log-entry').filter({ hasText: NAME }).locator('button[title="Edit"]').click();
    await expect(page.locator('#edit-entry-name, #edit-name').first()).toHaveValue(NAME);
    await page.evaluate(() => closeModal('edit-entry-modal'));
    await page.locator('.log-entry').filter({ hasText: NAME }).locator('button[title="Delete"]').click();
    expect((await stored(page, 'mt_logs'))[0].entries.map(e => e.id)).toEqual(['b']);
    await page.locator('#exercise-list .exercise-entry').filter({ hasText: NAME }).locator('button').click();
    expect(await stored(page, 'mt_exercise_log')).toEqual([]);
    await openView(page, 'Recipes');
    await page.locator('.recipe-card').filter({ hasText: NAME }).click();
    await expect(page.locator('#recipe-log-title')).toHaveText(NAME);
    await openView(page, 'Settings');
    await page.evaluate(() => renderSettings());
    await page.locator('#custom-foods-list .log-entry').filter({ hasText: NAME }).locator('button').evaluate(b => b.click()); // the list is folded away
    expect(await stored(page, 'mt_custom_foods')).toEqual([]);
    await expectNothingInjected(page, 'list buttons');
  });

  test('sync settings always save, and only warn about public addresses', async ({ page }) => {
    // Saving starts a sync (beta), and nothing listens at these addresses. The sync is stopped here, as
    // every request to another site is, rather than refused by a closed port: Safari's engine reports a
    // refused cross-site request as an error on the page, even though the app handles it
    await page.route(/^http:\/\/(localhost|127\.0\.0\.1):5001\//, route => route.abort());
    await seedWith(page, { mt_display_prefs: ADMIN });
    await page.goto('/');
    const save = (url, key) => page.evaluate(([url, key]) => {
      document.getElementById('set-sync-url').value = url;
      document.getElementById('set-sync-key').value = key;
      saveSyncSettings();
      return [document.getElementById('toast').textContent, localStorage.getItem('syncServerUrl')];
    }, [url, key]);
    for (const url of ['http://localhost:5001', 'http://127.0.0.1:5001', 'http://192.168.1.20:5001', 'http://10.0.0.5:5001',
      'http://172.20.1.2:5001', 'http://macbook.local:5001', 'http://nas:5001']) {
      expect(await save(url, '')).toEqual(['Sync settings saved!', url]);
    }
    const [plain, s1] = await save('http://sync.example.com', 'k');
    expect(s1).toBe('http://sync.example.com');
    expect(plain).toContain('https');
    const [nokey, s2] = await save('https://abc.trycloudflare.com', '');
    expect(s2).toBe('https://abc.trycloudflare.com');
    expect(nokey).toContain('API key');
    // Saving starts a sync, whose result replaces that message at once (beta): the tip goes with it,
    // also when that sync had to wait for one still running from an earlier save
    await page.waitForFunction(() => !syncInFlight && !syncTimer);
    await expect(page.locator('#toast')).toContainText(/^Sync failed.* Tip: set an API key/);
    expect((await save('https://abc.trycloudflare.com', 'secret'))[0]).toBe('Sync settings saved!');
  });
});

// ─── Storage full, tour clean-up, Clear All Data ─────────────────────────────

test.describe('storage full, tour clean-up and Clear All Data', () => {
  test.beforeEach(async ({}, testInfo) => {
    test.skip(!onEnginePhone(testInfo), 'does not depend on screen size');
  });

  test('when storage is full, adding a food says so, keeps what was typed and claims nothing', async ({ page }) => {
    await seedWith(page, {});
    await page.goto('/');
    await openView(page, 'Log Food');
    await page.locator('#view-log .tabs').getByRole('button', { name: /Manual/ }).click();
    await page.fill('#manual-name', 'Full storage soup');
    await page.fill('#manual-kcal', '80');
    await page.getByRole('button', { name: 'Log', exact: true }).click();
    await page.fill('#weight-input', '250');
    await page.evaluate(() => {
      window.realSetItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function () { throw new DOMException('The quota has been exceeded.', 'QuotaExceededError'); };
    });
    await page.locator('#weight-modal').getByRole('button', { name: 'Add to Log' }).click();

    const notice = page.locator('#storage-full-notice');
    await expect(notice).toBeVisible();
    await expect(notice).toContainText('storage is full');
    await expect(notice).toContainText('Export a backup');
    await expect(page.locator('#toast')).not.toContainText('Added');
    await expect(page.locator('#weight-modal')).toHaveClass(/\bopen\b/);
    await expect(page.locator('#weight-input')).toHaveValue('250');
    expect(await page.evaluate(() => localStorage.getItem('mt_logs'))).toBeNull();
    await expect(page.locator('#food-log-list .log-entry')).toHaveCount(0);

    // Once there is room again, the same form saves.
    await page.evaluate(() => { Storage.prototype.setItem = window.realSetItem; });
    await page.locator('#weight-modal').getByRole('button', { name: 'Add to Log' }).click();
    await expect(page.locator('#toast')).toHaveText('Added Full storage soup');
    expect((await stored(page, 'mt_logs'))[0].entries.map(e => [e.name, e.weight])).toEqual([['Full storage soup', 250]]);
  });

  test('a reload mid-tour removes only the demo records, not an entry added during the tour', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Start Tour' }).click();
    await expect(page.locator('#food-log-list')).toContainText('Porridge with Berries');
    await page.evaluate(() => {
      document.getElementById('qa-name').value = 'Real toast';
      document.getElementById('qa-kcal').value = '150';
      confirmQuickAdd();
    });
    await page.reload();
    await expect(page.locator('#view-today')).toHaveClass(/\bactive\b/);
    const s = await allStorage(page);
    expect(s.mt_tour_demo_active).toBeUndefined();
    expect(s.mt_weight_log).toBeUndefined();
    expect(s.mt_water_log).toBeUndefined();
    expect(JSON.parse(s.mt_logs).flatMap(d => d.entries.map(e => e.name))).toEqual(['Real toast']);
    await expect(page.locator('#food-log-list .log-entry')).toHaveCount(1);
    await expect(page.locator('#food-log-list')).toContainText('Real toast');
  });

  test('Clear All Data removes every app key and the saved keys, and starts afresh', async ({ page }) => {
    await seedWith(page, {
      mt_logs: [dayWith('2026-11-30', 500)], mt_weight_log: [{ date: '2026-11-30', weight: 80 }],
      mt_water_log: { '2026-11-30': 750 }, mt_exercise_log: [], mt_if_log: [], mt_daily_targets: {},
      mt_ai_settings: { enabled: true, provider: 'claude', key: 'sk-secret' }, mt_ai_daily_summary: {},
      mt_display_prefs: { adminMode: true }, mt_corrupt_mt_recipes: 'damaged', mt_onboarding_offered: '1'
    });
    await page.addInitScript(() => {
      if (sessionStorage.getItem('mt_test_more')) return;
      sessionStorage.setItem('mt_test_more', '1');
      localStorage.setItem('syncServerUrl', 'http://127.0.0.1:9/never');
      localStorage.setItem('syncApiKey', 'sync-secret');
      localStorage.setItem('mt_theme', 'light');
      localStorage.setItem('another_site_key', 'keep me');
    });
    await page.goto('/');
    await openDataSection(page);
    const messages = [];
    const syncCalls = [];
    page.on('dialog', d => { messages.push(d.message()); d.accept(); });
    page.on('request', r => { if (r.url().includes('/sync/')) syncCalls.push(r.url()); });
    await Promise.all([
      page.waitForEvent('load'),
      page.getByRole('button', { name: 'Clear All Data' }).click(),
    ]);
    expect(messages).toHaveLength(2);
    expect(messages[0]).toContain('AI API key');
    expect(messages[0]).toContain('sync server address and key');
    expect(messages[0]).toContain('Export JSON');

    // A new user again: the targets wizard is offered, and only non-personal keys survive.
    await expect(page.locator('#onboarding-backdrop')).toHaveClass(/\bopen\b/);
    const left = await allStorage(page);
    expect(left.another_site_key).toBe('keep me');
    expect(left.mt_theme).toBe('light');
    const appKeys = Object.keys(left).filter(k => k.startsWith('mt_') || k.startsWith('sync'));
    // Today's default targets and the wizard flag are written afresh by start-up.
    expect(appKeys.filter(k => !['mt_theme', 'mt_tour_complete', 'mt_daily_targets', 'mt_onboarding_offered'].includes(k))).toEqual([]);
    await expect(page.locator('#kcal-val')).toHaveText('0');
    expect(syncCalls).toEqual([]);
  });

  // Water logged before the tour is the user's own, and the tour adds 1,500 ml to today's.
  async function tourWithRealWater(page) {
    await seedWith(page, { mt_logs: [] });
    await page.goto('/');
    const water = await page.evaluate(() => {
      const w = JSON.stringify({ '2026-11-30': 750, [todayKey()]: 500 });
      localStorage.setItem('mt_water_log', w);
      tourStart();
      return w;
    });
    await expect(page.locator('#food-log-list')).toContainText('Porridge with Berries');
    return water;
  }

  test('a tab still running an older version puts the real water back, not deletes it', async ({ page }) => {
    const water = await tourWithRealWater(page);
    // What versions up to 2026-12-01.3 do when their tab is hidden or closed during a tour.
    await page.evaluate(() => {
      ['mt_logs', 'mt_weight_log', 'mt_water_log'].forEach(k => {
        const backup = localStorage.getItem('mt_tour_backup_' + k);
        if (backup) { localStorage.setItem(k, backup); localStorage.removeItem('mt_tour_backup_' + k); }
        else localStorage.removeItem(k);
      });
      localStorage.removeItem('mt_tour_demo_active');
    });
    const s = await allStorage(page);
    expect(s.mt_water_log).toBe(water);
    expect(s.mt_logs).toBe('[]');
  });

  test('a tour clean-up that could not be saved is retried later without taking the water off twice', async ({ page }) => {
    const water = await tourWithRealWater(page);
    await page.evaluate(() => {
      const real = Storage.prototype.setItem;
      Storage.prototype.setItem = function (k, v) {
        if (k === 'mt_logs') throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
        return real.call(this, k, v);
      };
      tourFinish();
    });
    expect(await page.evaluate(() => localStorage.getItem('mt_tour_demo_active'))).not.toBeNull();
    await page.reload();
    await expect(page.locator('#view-today')).toHaveClass(/\bactive\b/);
    const s = await allStorage(page);
    expect(s.mt_tour_demo_active).toBeUndefined();
    expect(s.mt_water_log).toBe(water);
    expect(s.mt_logs).toBe('[]');
    expect(s.mt_weight_log).toBeUndefined();
    expect(Object.keys(s).filter(k => k.startsWith('mt_tour_backup_'))).toEqual([]);
  });

  test('Restore pre-tour backup during the tour removes only the tour examples', async ({ page }) => {
    const water = await tourWithRealWater(page);
    await page.evaluate(() => restoreTourBackup());
    const s = await allStorage(page);
    expect(s.mt_tour_demo_active).toBeUndefined();
    expect(s.mt_water_log).toBe(water);
    expect(s.mt_logs).toBe('[]');
    expect(s.mt_weight_log).toBeUndefined();
  });
});

// ─── Nutrition maths: edits, re-logs, sodium, scans, recipes, targets ───────

test.describe('nutrition maths', () => {
  test.use({ timezoneId: 'Europe/London' });
  test.beforeEach(async ({ page }, testInfo) => {
    test.skip(!onEnginePhone(testInfo), 'does not depend on screen size');
    await page.clock.install({ time: new Date('2026-11-20T19:30:00Z') });
  });
  const OATS = { id: 'oats1', name: 'Oats', meal: 'Breakfast', weight: 250, kcal: 972.5, protein: 42.3, carbs: 165.8, fat: 17.3,
    fibre: 26.5, sugar: 2.5, sodium: 0.025, per100kcal: 389, per100protein: 16.9, per100carbs: 66.3, per100fat: 6.9 };
  const offProduct = product => route => route.fulfill({ status: 200, contentType: 'application/json',
    headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ status: 1, product }) });

  test('changing an entry\'s weight rescales its calories, macros and extras', async ({ page }) => {
    await seedWith(page, { mt_logs: [{ date: '2026-11-20', notes: '', entries: [OATS] }] });
    await page.goto('/');
    await page.locator('#food-log-list .log-entry').filter({ hasText: 'Oats' }).getByTitle('Edit').click();
    await page.fill('#edit-weight', '500');
    await expect(page.locator('#edit-kcal')).toHaveValue('1945');
    await expect(page.locator('#edit-protein')).toHaveValue('84.5');
    await page.fill('#edit-fat', '30'); // a figure typed after the weight is kept
    await page.locator('#edit-entry-modal').getByRole('button', { name: 'Update', exact: true }).click();
    const e = (await stored(page, 'mt_logs'))[0].entries[0];
    expect([e.weight, e.kcal, e.fat, e.fibre, e.sugar, e.sodium]).toEqual([500, 1945, 30, 53, 5, 0.05]);
  });

  test('the Manual buttons and the edit sheet\'s save button say what they do', async ({ page }) => {
    await seedWith(page, {});
    await page.goto('/');
    await openView(page, 'Log Food');
    await page.locator('#view-log .tabs').getByRole('button', { name: /Manual/ }).click();
    await expect(page.locator('#log-manual > div:last-child button')).toHaveText(['Log', 'Log & save full details']);
    // "Log" keeps the basic figures in Saved Foods; the other button keeps the extras too
    await page.fill('#manual-name', 'Plain'); await page.fill('#manual-kcal', '100'); await page.fill('#manual-fibre', '4');
    await page.locator('#log-manual').getByRole('button', { name: 'Log', exact: true }).click();
    await page.locator('#weight-modal').getByRole('button', { name: 'Add to Log' }).click();
    await page.fill('#manual-name', 'Full'); await page.fill('#manual-kcal', '200'); await page.fill('#manual-fibre', '6');
    await page.locator('#log-manual').getByRole('button', { name: 'Log & save full details', exact: true }).click();
    await page.locator('#weight-modal').getByRole('button', { name: 'Add to Log' }).click();
    expect((await stored(page, 'mt_custom_foods')).map(f => [f.name, f.fibre])).toEqual([['Plain', undefined], ['Full', 6]]);
    // The edit sheet's button can add a food that is not saved yet, so it is not called "Update"
    await page.evaluate(() => localStorage.setItem('mt_custom_foods', '[]'));
    await openView(page, 'Today');
    await page.locator('#food-log-list .log-entry').filter({ hasText: 'Plain' }).getByTitle('Edit').click();
    await page.locator('#edit-entry-modal').getByRole('button', { name: 'Save to your foods', exact: true }).click();
    expect((await stored(page, 'mt_custom_foods')).map(f => f.name)).toEqual(['Plain']);
  });

  test('re-logging from Frequent keeps fibre, sugar and sodium right', async ({ page }) => {
    await seedWith(page, { mt_logs: [{ date: '2026-11-19', notes: '', entries: [OATS] }] });
    await page.goto('/');
    await openView(page, 'Log Food');
    await page.locator('#view-log .tabs').getByRole('button', { name: /Search/ }).click();
    await page.locator('#frequent-foods .result-item').filter({ hasText: 'Oats' }).click();
    await expect(page.locator('#weight-modal-macros')).toContainText('Fibre 10.6g · Sugar 1g · Na 10mg');
    await expect(page.locator('#weight-input')).toHaveValue('250');
    await page.locator('#weight-modal').getByRole('button', { name: 'Add to Log' }).click();
    const e = (await stored(page, 'mt_logs')).find(d => d.date === '2026-11-20').entries[0];
    expect([e.kcal, e.fibre, e.sugar, e.sodium]).toEqual([972.5, 26.5, 2.5, 0.025]);
  });

  test('sodium typed in mg is shown as the same mg, and old mg records read right', async ({ page }) => {
    // Logged by the old Manual form: 480 mg per 100 g typed, 30 g eaten, stored as 144 "grams"
    await seedWith(page, { mt_logs: [{ date: '2026-11-20', notes: '', entries: [
      { id: 'old', name: 'Old crisps', meal: 'Lunch', weight: 30, kcal: 156, protein: 2, carbs: 15, fat: 10, sodium: 144 }] }] });
    await page.goto('/');
    await openView(page, 'Log Food');
    await page.locator('#view-log .tabs').getByRole('button', { name: /Manual/ }).click();
    await page.fill('#manual-name', 'Crisps');
    await page.fill('#manual-kcal', '520');
    await page.fill('#manual-sodium', '480');
    await page.getByRole('button', { name: 'Log', exact: true }).click();
    await expect(page.locator('#weight-modal-macros')).toContainText('Na 480mg');
    await page.fill('#weight-input', '30');
    await page.locator('#weight-modal').getByRole('button', { name: 'Add to Log' }).click();
    const entries = (await stored(page, 'mt_logs'))[0].entries;
    expect(entries.map(e => e.sodium)).toEqual([144, 0.144]); // the old record is not rewritten
    await page.evaluate(() => showMacroBreakdown('sodium', 'Sodium', 'mg'));
    await expect(page.locator('#macro-breakdown-modal')).toContainText('Old crisps');
    await expect(page.locator('#macro-breakdown-modal')).not.toContainText('144000');
    expect(await page.locator('#macro-breakdown-modal').getByText('144mg', { exact: true }).count()).toBe(2);
    // Quick Add stores grams too; a negative figure is refused
    await page.evaluate(() => {
      document.getElementById('qa-kcal').value = '-500';
      confirmQuickAdd();
    });
    await expect(page.locator('#toast')).toHaveText('Numbers can\'t be negative');
    await page.evaluate(() => {
      document.getElementById('qa-kcal').value = '100';
      document.getElementById('qa-sodium').value = '480';
      confirmQuickAdd();
    });
    expect((await stored(page, 'mt_logs'))[0].entries.map(e => e.sodium)).toEqual([144, 0.144, 0.48]);
    // A label scan: salt in g becomes sodium in mg
    expect(await page.evaluate(() => [parseNutritionTable('Salt 1.2g').sodium, parseNutritionTable('Sodium 480mg').sodium,
      parseNutritionTable('Sodium 0.4g').sodium])).toEqual([480, 480, 400]);
  });

  test('a second product with the same name keeps its own numbers and the first keeps its barcode', async ({ page }) => {
    await seedWith(page, { mt_custom_foods: [
      { id: 'y1', name: 'Greek Style Yogurt', kcal: 121, protein: 4.1, carbs: 4.8, fat: 9.4, defaultWeight: 150, barcode: '22222222' },
      { id: 'b1', name: 'Baked Beans', kcal: 80, protein: 5, carbs: 13, fat: 0.5, defaultWeight: 200 }] });
    await page.route('https://world.openfoodfacts.org/**', route => offProduct(route.request().url().includes('33333333')
      ? { product_name: 'Greek Style Yogurt', nutriments: { 'energy-kcal_100g': 57, proteins_100g: 9.9 } }
      : { product_name: 'Baked Beans', nutriments: { 'energy-kcal_100g': 78 } })(route));
    await page.goto('/');
    const yog = await page.evaluate(() => lookupBarcode('33333333'));
    expect([yog.kcal, yog.protein, yog.defaultWeight, yog.barcode]).toEqual([57, 9.9, 100, '33333333']);
    const beans = await page.evaluate(() => lookupBarcode('44444444'));
    expect([beans.name, beans.kcal]).toEqual(['Baked Beans', 80]); // a hand-made food with no barcode is linked
    expect((await stored(page, 'mt_custom_foods')).map(f => f.barcode)).toEqual(['22222222', '44444444']);
  });

  test('a product with energy only in kJ has calories and a serving-sized portion', async ({ page }) => {
    await seedWith(page, {});
    await page.route('https://world.openfoodfacts.org/**', offProduct({ product_name: 'Soup', product_quantity: '400',
      nutriments: { energy_100g: 180, 'energy-kj_100g': 180, proteins_100g: 0.9, carbohydrates_100g: '6.5', fat_100g: 1.5 } }));
    await page.goto('/');
    const food = await page.evaluate(() => lookupBarcode('55555555'));
    expect([food.kcal, food.defaultWeight]).toEqual([43, 100]);
    await page.evaluate(() => showWeightModal({ name: 'No energy', kcal: 0, protein: 3, carbs: 10, fat: 1 }));
    await expect(page.locator('#weight-modal-warning')).toBeVisible();
  });

  test('edits keep hand-typed figures and old negatives; labels, servings and recipe delete read sensibly', async ({ page }) => {
    // Oats whose calories were corrected by hand after logging (per 100 g says 972.5)
    const OVERRIDDEN = { ...OATS, id: 'o2', kcal: 900 };
    const NEG = { id: 'n1', name: 'Old negative', meal: 'Snacks', weight: null, kcal: -200, protein: 0, carbs: 0, fat: 0 };
    await seedWith(page, { mt_logs: [{ date: '2026-11-20', notes: '', entries: [OVERRIDDEN, NEG] }], mt_recipes: [
      { name: 'No id A', totalWeight: 500, servings: 1e9, totalNutrition: { kcal: 500, protein: 1, carbs: 1, fat: 1 }, ingredients: [] },
      { name: 'No id B', totalWeight: 500, servings: 'lots', totalNutrition: { kcal: 500, protein: 1, carbs: 1, fat: 1 }, ingredients: [] }] });
    await page.goto('/');
    await page.locator('#food-log-list .log-entry').filter({ hasText: 'Oats' }).getByTitle('Edit').click();
    await page.fill('#edit-weight', '500');
    await expect(page.locator('#edit-kcal')).toHaveValue('1800'); // in proportion to the corrected figure
    await expect(page.locator('#edit-protein')).toHaveValue('84.5');
    await page.fill('#edit-weight', '250');
    await expect(page.locator('#edit-kcal')).toHaveValue('900');
    await expect(page.locator('#edit-protein')).toHaveValue('42.3');
    await page.locator('#edit-entry-modal .modal-close').click();
    // An entry that already holds a negative can still be moved to another meal
    await page.locator('#food-log-list .log-entry').filter({ hasText: 'Old negative' }).getByTitle('Edit').click();
    await page.locator('#edit-meal-pills').getByRole('button', { name: 'Lunch' }).click();
    await page.locator('#edit-entry-modal').getByRole('button', { name: 'Update', exact: true }).click();
    const neg = (await stored(page, 'mt_logs'))[0].entries.find(e => e.id === 'n1');
    expect([neg.meal, neg.kcal]).toEqual(['Lunch', -200]);
    // Label figures: a bare whole number is US milligrams, a bare decimal UK grams; never "2" out of "20%"
    expect(await page.evaluate(() => ['Sodium 35', 'Sodium 0.4', 'Sodium 1,200mg', 'Sodium 20%', 'Sodium 160mg 7%']
      .map(t => parseNutritionTable(t).sodium))).toEqual([35, 400, 1200, null, 160]);
    // Silly servings fall back to the whole-recipe buttons, and deleting removes one recipe only
    await openView(page, 'Recipes');
    await page.locator('.recipe-card').filter({ hasText: 'No id A' }).click();
    await expect(page.locator('#recipe-log-modal .portion-btn')).toHaveText(['Whole recipe', 'Half', 'Quarter']);
    await page.locator('#recipe-log-modal .modal-close').click();
    page.once('dialog', d => d.accept());
    await page.locator('.recipe-card').filter({ hasText: 'No id A' }).getByRole('button', { name: 'Edit' }).click();
    await page.locator('#recipe-edit-modal').getByRole('button', { name: 'Delete recipe' }).click();
    expect((await stored(page, 'mt_recipes')).map(r => r.name)).toEqual(['No id B']);
  });

  test('a recipe logs to the chosen meal with a servings-based portion, and can be deleted', async ({ page }) => {
    const total = { kcal: 1200, protein: 80, carbs: 100, fat: 40, fibre: 20, sugar: 12, sodium: 2 };
    await seedWith(page, { mt_recipes: [
      { id: 'r1', name: 'Chilli', totalWeight: 800, servings: 4, totalNutrition: total, ingredients: [] },
      { id: 'r2', name: 'Soup pot', totalWeight: 1000, totalNutrition: { kcal: 500, protein: 20, carbs: 60, fat: 10 }, ingredients: [] }] });
    await page.goto('/');
    await openView(page, 'Recipes');
    await page.locator('.recipe-card').filter({ hasText: 'Soup pot' }).click();
    await expect(page.locator('#recipe-log-modal .portion-btn')).toHaveText(['Whole recipe', 'Half', 'Quarter']);
    await page.locator('#recipe-log-modal .modal-close').click();
    await page.locator('.recipe-card').filter({ hasText: 'Chilli' }).click();
    await expect(page.locator('#recipe-meal-pills .meal-pill.active')).toHaveText('Dinner');
    await page.locator('#recipe-log-modal').getByRole('button', { name: '½ serving' }).click();
    await expect(page.locator('#recipe-weight-input')).toHaveValue('100');
    await page.locator('#recipe-meal-pills').getByRole('button', { name: 'Snacks' }).click();
    await page.locator('#recipe-log-modal').getByRole('button', { name: 'Add to Log' }).click();
    const e = (await stored(page, 'mt_logs'))[0].entries[0];
    expect([e.meal, e.weight, e.kcal, e.fibre, e.sugar, e.sodium]).toEqual(['Snacks', 100, 150, 2.5, 1.5, 0.25]);
    page.once('dialog', d => d.accept());
    await page.locator('.recipe-card').filter({ hasText: 'Chilli' }).getByRole('button', { name: 'Edit' }).click();
    await expect(page.locator('#recipe-clear-draft-btn')).toBeHidden();
    await expect(page.locator('#recipe-servings')).toHaveValue('4');
    await page.locator('#recipe-edit-modal').getByRole('button', { name: 'Delete recipe' }).click();
    expect((await stored(page, 'mt_recipes')).map(r => r.name)).toEqual(['Soup pot']);
    expect((await stored(page, 'mt_logs'))[0].entries.map(x => x.name)).toEqual(['Chilli']);
  });

  test('the targets wizard keeps water and sugar settings and never saves a negative target', async ({ page }) => {
    await seedWith(page, {});
    await page.addInitScript(() => {
      if (!sessionStorage.getItem('mt_test_wiz')) {
        sessionStorage.setItem('mt_test_wiz', '1');
        localStorage.setItem('mt_settings', JSON.stringify({ kcal: 2000, protein: 150, carbs: 200, fat: 70, fibre: 30, sugarLimit: 40, waterTarget: 3000 }));
      }
    });
    await page.goto('/');
    await openView(page, 'Settings');
    await page.getByRole('button', { name: 'Recalculate targets' }).click();
    await page.locator('#ob-sex-female').click();
    await page.fill('#ob-weight', '45');
    await page.fill('#ob-height', '150');
    await page.fill('#ob-age', '60');
    await page.locator('#ob-step-1').getByRole('button', { name: 'Next' }).click();
    await page.locator('#ob-step-2').getByRole('button', { name: 'Next' }).click();
    await page.locator('#ob-step-3 [data-adj="custom"]').click();
    await page.fill('#ob-custom-adj-input', '-1500');
    await expect(page.locator('#ob-preview')).toContainText('limited to 1000 kcal');
    await expect(page.locator('#ob-preview')).toContainText('Target raised to');
    await page.locator('#ob-step-3').getByRole('button', { name: 'Next' }).click();
    await expect(page.locator('#ob-step-4 [data-diet].selected')).toHaveCount(1);
    await page.getByRole('button', { name: 'Set Targets' }).click();
    const s = await stored(page, 'mt_settings');
    expect([s.waterTarget, s.sugarLimit]).toEqual([3000, 40]);
    expect(s.kcal).toBe(1112); // her own maintenance, as that is under 1200
    for (const k of ['kcal', 'protein', 'carbs', 'fat']) expect(s[k]).toBeGreaterThan(0);
    // In Settings, a blank field keeps its value and a negative one is refused
    await page.fill('#set-protein', '');
    await page.fill('#set-fat', '-5');
    await page.getByRole('button', { name: 'Save Targets' }).click();
    await expect(page.locator('#toast')).toHaveText('Targets must be more than 0');
    expect((await stored(page, 'mt_settings')).fat).toBe(s.fat);
    await page.fill('#set-fat', '50');
    await page.getByRole('button', { name: 'Save Targets' }).click();
    const s2 = await stored(page, 'mt_settings');
    expect([s2.protein, s2.fat, s2.waterTarget]).toEqual([s.protein, 50, 3000]);
  });
});

test.describe('food search and AI estimates', () => {
  test.use({ timezoneId: 'Europe/London' });
  test.beforeEach(async ({ page }, testInfo) => {
    test.skip(!onEnginePhone(testInfo), 'does not depend on screen size');
    await page.clock.install({ time: new Date('2026-11-20T19:30:00Z') });
  });
  const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
  const json = (status, body) => ({ status, contentType: 'application/json', headers: CORS, body: JSON.stringify(body) });
  const offBody = name => ({ products: [{ product_name: name, nutriments: { 'energy-kcal_100g': 380, proteins_100g: 10, carbohydrates_100g: 60, fat_100g: 7 } }] });
  const ADMIN_PREFS = { adminMode: true, tabs: { today: true, log: true, recipes: true, trends: true, fasting: true }, sections: {} };

  // Stubs for both food databases; returns the list of every outside request made.
  async function stubFoodDatabases(page, { off, usda, delay } = {}) {
    const seen = [];
    await page.route(/openfoodfacts\.org/, async route => {
      const q = new URL(route.request().url()).searchParams.get('search_terms');
      seen.push('off:' + q);
      if (delay && delay[q]) await new Promise(r => setTimeout(r, delay[q]));
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
      await route.fulfill(off ? off(q) : json(200, offBody(q + ' result')));
    });
    await page.route(/api\.nal\.usda\.gov/, async route => {
      seen.push('usda:' + new URL(route.request().url()).searchParams.get('query'));
      await route.fulfill(usda || json(200, { foods: [] }));
    });
    return seen;
  }
  async function openSearch(page) {
    await seedWith(page, {});
    await page.goto('/');
    await openView(page, 'Log Food');
    await page.locator('#view-log .tabs').getByRole('button', { name: /Search/ }).click();
  }

  test('typing sends only a few outside requests, and Enter sends none twice', async ({ page }) => {
    const seen = await stubFoodDatabases(page);
    await openSearch(page);
    await page.locator('#search-input').pressSequentially('chickenbreas', { delay: 60 });
    await expect(page.locator('#search-results')).toContainText('chickenbreas result', { timeout: 5000 });
    await page.clock.runFor(2000);
    expect(seen).toEqual(['off:chickenbreas']); // one request, one host, after the pause
    // Enter: asks at once, cancels the pending timer, USDA joins, and nothing is sent twice
    seen.length = 0;
    await page.fill('#search-input', 'porridge oats');
    await page.press('#search-input', 'Enter');
    await expect(page.locator('#search-results')).toContainText('porridge oats result');
    await page.clock.runFor(3000);
    expect(seen.sort()).toEqual(['off:porridge oats', 'off:porridge oat', 'usda:porridge oats'].sort());
    // The same search again is answered from memory
    seen.length = 0;
    await page.fill('#search-input', 'porridge oats');
    await page.press('#search-input', 'Enter');
    await expect(page.locator('#search-results')).toContainText('porridge oats result');
    await page.clock.runFor(3000);
    expect(seen).toEqual([]);
  });

  test('saved foods filter instantly, before any outside request', async ({ page }) => {
    const seen = await stubFoodDatabases(page);
    await openSearch(page);
    await page.locator('#search-input').pressSequentially('ch');
    await expect(page.locator('#search-results .result-item').first()).toBeVisible();
    expect(seen).toEqual([]);
  });

  test('a refused or failed food database says so instead of "No results"', async ({ page }) => {
    await stubFoodDatabases(page, { off: () => json(503, {}), usda: json(429, { error: { code: 'OVER_RATE_LIMIT' } }) });
    await openSearch(page);
    await page.fill('#search-input', 'chicken');
    await page.press('#search-input', 'Enter');
    await expect(page.locator('#search-results')).toContainText('The food database is busy or offline');
    await expect(page.locator('#search-results')).toContainText('Chicken'); // common foods kept
    await expect(page.locator('#search-results')).not.toContainText('No results found');
    // and a refused ingredient search says the same
    await page.evaluate(() => addRecipeIngredient('search'));
    await page.fill('#ing-search', 'chicken');
    await page.press('#ing-search', 'Enter');
    await expect(page.locator('#ing-search-results')).toContainText('busy or offline');
  });

  test('a slow older search does not replace a newer one, and clearing the box clears the list', async ({ page }) => {
    await stubFoodDatabases(page, { delay: { zzfirst: 2500 } });
    await openSearch(page);
    await page.fill('#search-input', 'zzfirst');
    await page.press('#search-input', 'Enter');
    await page.fill('#search-input', 'qqsecond');
    await page.press('#search-input', 'Enter');
    await expect(page.locator('#search-results')).toContainText('qqsecond result');
    await page.waitForTimeout(3200); // the older reply has arrived by now
    await expect(page.locator('#search-results')).toContainText('qqsecond result');
    await expect(page.locator('#search-results')).not.toContainText('zzfirst result');
    await page.fill('#search-input', '');
    await expect(page.locator('#search-results')).toHaveText('');
  });

  test('the recipe ingredient search keeps the newest answer', async ({ page }) => {
    await stubFoodDatabases(page, { delay: { zzfirst: 2500 } });
    await seedWith(page, {});
    await page.goto('/');
    await page.evaluate(() => addRecipeIngredient('search'));
    const box = page.locator('#ing-search');
    await box.fill('zzfirst');
    await box.press('Enter');
    await box.fill('qqsecond');
    await box.press('Enter');
    await expect(page.locator('#ing-search-results')).toContainText('qqsecond result');
    await page.waitForTimeout(3200);
    await expect(page.locator('#ing-search-results')).not.toContainText('zzfirst result');
  });

  test('a hung or unreachable database times out to the busy line, and a retry asks again', async ({ page }) => {
    let mode = 'hang';
    const seen = await stubFoodDatabases(page, { off: () => json(200, offBody('late oats')) });
    await page.route(/openfoodfacts\.org/, async route => {
      seen.push('off:' + new URL(route.request().url()).searchParams.get('search_terms'));
      if (mode === 'hang') return; // never answers
      if (mode === 'down') return route.abort('internetdisconnected');
      return route.fulfill(json(200, offBody('late oats')));
    });
    await openSearch(page);
    await page.fill('#search-input', 'oats');
    await page.press('#search-input', 'Enter');
    await expect(page.locator('#search-results')).toContainText('Searching online');
    await page.clock.runFor(11000);
    await expect(page.locator('#search-results')).toContainText('busy or offline');
    await expect(page.locator('#search-results')).toContainText('Oats'); // common foods kept
    mode = 'down';
    await page.press('#search-input', 'Enter');
    await expect(page.locator('#search-results')).toContainText('busy or offline');
    mode = 'ok';
    await page.press('#search-input', 'Enter');
    await expect(page.locator('#search-results')).toContainText('late oats');
    expect(seen.filter(s => s === 'off:oats').length).toBe(3); // the failures were not remembered
  });

  test('USDA failing alone keeps Open Food Facts results; a real empty answer says no results; under 3 letters asks nothing', async ({ page }) => {
    let offEmpty = false;
    const seen = await stubFoodDatabases(page, { off: q => json(200, offEmpty ? { products: [] } : offBody('Branded ' + q)), usda: json(429, {}) });
    await openSearch(page);
    await page.fill('#search-input', 'oats');
    await page.press('#search-input', 'Enter');
    await expect(page.locator('#search-results')).toContainText('Branded oats');
    await expect(page.locator('#search-results')).toContainText('some online results may be missing');
    await expect(page.locator('#search-results')).not.toContainText('busy or offline');
    offEmpty = true;
    await page.unroute(/api\.nal\.usda\.gov/);
    await page.route(/api\.nal\.usda\.gov/, route => { seen.push('usda'); return route.fulfill(json(200, { foods: [] })); });
    await page.fill('#search-input', 'qqzzxx');
    await page.press('#search-input', 'Enter');
    await expect(page.locator('#search-results')).toContainText('No results found');
    seen.length = 0;
    await page.fill('#search-input', 'qz');
    await page.press('#search-input', 'Enter');
    await page.getByRole('button', { name: 'Go', exact: true }).click();
    await page.clock.runFor(2000);
    await expect(page.locator('#search-results')).toContainText('at least 3 letters');
    expect(seen).toEqual([]);
  });

  test('a short local-only search is not replaced by an older outside reply', async ({ page }) => {
    await stubFoodDatabases(page, { delay: { zzfirst: 1500 } });
    await openSearch(page);
    await page.fill('#search-input', 'zzfirst');
    await page.press('#search-input', 'Enter');
    await page.fill('#search-input', 'zz');
    await page.waitForTimeout(2200);
    await expect(page.locator('#search-results')).not.toContainText('zzfirst result');
  });

  test('tapping a row of the filtered Frequent list logs that food', async ({ page }) => {
    const e = (id, name, kcal) => ({ id, name, meal: 'Lunch', kcal, protein: 1, carbs: 1, fat: 1, weight: 100 });
    await stubFoodDatabases(page);
    await seedWith(page, { mt_logs: [{ date: '2026-11-19', notes: '', entries: [e('a', 'Apple', 52), e('b', 'Apple', 52), e('c', 'Oat milk', 46), e('d', `Bob's "oat" <b>bar</b> & co`, 400)] }] });
    await page.goto('/');
    await openView(page, 'Log Food');
    await page.locator('#view-log .tabs').getByRole('button', { name: /Search/ }).click();
    await page.locator('#search-input').pressSequentially('oat');
    await expect(page.locator('#frequent-foods .result-item')).toHaveCount(2);
    await expect(page.locator('#frequent-foods .result-item').nth(1)).toContainText(`Bob's "oat" <b>bar</b> & co`);
    await page.locator('#frequent-foods .result-item').nth(1).click();
    await expect(page.locator('#weight-modal-title')).toHaveText(`Bob's "oat" <b>bar</b> & co`);
  });

  // ── AI estimates ──
  const MEAL ={ name: 'Chicken fried rice', estimated_weight_g: 400, kcal: 650, protein_g: 32, carbs_g: 70, fat_g: 24, fibre_g: 3, confidence: 'high', assumptions: 'one bowl' };
  const PROVIDERS = {
    claude: { url: /api\.anthropic\.com/, ok: () => json(200, { content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: JSON.stringify(MEAL) }] }),
      bad: () => json(429, { error: { type: 'rate_limit_error', message: 'Slow down please' } }), empty: () => json(200, { content: [{ type: 'text', text: '{"name":"x"}' }] }) },
    gemini: { url: /generativelanguage\.googleapis\.com/, ok: () => json(200, { candidates: [{ content: { parts: [{ text: JSON.stringify(MEAL) }] } }] }),
      bad: () => json(404, { error: { message: 'model not found' } }), empty: () => json(200, { candidates: [{ content: { parts: [{ text: '{"meal":"x"}' }] } }] }) },
    openai: { url: /api\.openai\.com/, ok: () => json(200, { choices: [{ message: { content: JSON.stringify(MEAL) } }] }),
      bad: () => json(400, { error: { message: "'messages' must contain the word 'json'" } }), empty: () => json(200, { choices: [{ message: { content: '{}' } }] }) },
  };
  async function estimate(page, provider, kind) {
    const p = PROVIDERS[provider];
    const bodies = [];
    await page.route(p.url, route => {
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
      bodies.push(route.request().postData());
      return route.fulfill(p[kind]());
    });
    await seedWith(page, { mt_ai_settings: { enabled: true, provider, key: 'k' }, mt_display_prefs: ADMIN_PREFS });
    await page.goto('/');
    await openView(page, 'Log Food');
    await page.evaluate(() => switchLogTab('ai', document.getElementById('tab-ai-btn')));
    await page.fill('#ai-describe-input', 'a bowl of chicken fried rice');
    await page.click('#ai-estimate-btn');
    return bodies;
  }
  for (const provider of Object.keys(PROVIDERS)) {
    test(`AI estimate with ${provider}: good reply, error status, and a reply without calories`, async ({ page }) => {
      const bodies = await estimate(page, provider, 'ok');
      await expect(page.locator('#ai-res-kcal')).toHaveValue('650');
      await expect(page.locator('#ai-res-protein')).toHaveValue('32');
      expect(bodies[0]).toContain('protein_g'); // the format instruction reached the provider
      expect(bodies[0]).toMatch(/json/i);
      if (provider === 'claude') expect(JSON.parse(bodies[0]).model).toBe('claude-sonnet-5-5');
    });
    test(`AI estimate with ${provider}: failures are reported, never zeros`, async ({ page }) => {
      await estimate(page, provider, 'bad');
      await expect(page.locator('#toast')).toContainText(/AI error — (429|404|400) /);
      await expect(page.locator('#ai-results')).toBeHidden();
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      await page.route(PROVIDERS[provider].url, route => route.request().method() === 'OPTIONS'
        ? route.fulfill({ status: 204, headers: CORS }) : route.fulfill(PROVIDERS[provider].empty()));
      await page.click('#ai-estimate-btn');
      await expect(page.locator('#toast')).toContainText('no calorie figure');
      await expect(page.locator('#ai-results')).toBeHidden();
    });
  }
  test('the provider\'s own error message is shown with the status', async ({ page }) => {
    await estimate(page, 'claude', 'bad');
    await expect(page.locator('#toast')).toHaveText('AI error — 429 Slow down please');
  });

  test('no part of the API key is shown or logged when the provider quotes it', async ({ page }) => {
    const logs = [];
    page.on('console', m => logs.push(m.text()));
    await page.route(/api\.openai\.com/, route => route.request().method() === 'OPTIONS'
      ? route.fulfill({ status: 204, headers: CORS })
      : route.fulfill(json(401, { error: { message: 'Incorrect API key provided: sk-proj-****WXYZ. See your keys.' } })));
    await seedWith(page, { mt_ai_settings: { enabled: true, provider: 'openai', key: 'sk-proj-ABCDWXYZ' }, mt_display_prefs: ADMIN_PREFS });
    await page.goto('/');
    await openView(page, 'Log Food');
    await page.evaluate(() => switchLogTab('ai', document.getElementById('tab-ai-btn')));
    await page.fill('#ai-describe-input', 'toast');
    await page.click('#ai-estimate-btn');
    await expect(page.locator('#toast')).toContainText('AI error — 401 Incorrect API key provided: [key]');
    expect(await page.textContent('#toast')).not.toMatch(/sk-|WXYZ/);
    expect(logs.join('\n')).not.toMatch(/sk-|WXYZ/);
  });

  test('Add to Log on an AI estimate adds one entry under the right meal and clears the card', async ({ page }) => {
    await estimate(page, 'claude', 'ok');
    await expect(page.locator('#ai-res-kcal')).toHaveValue('650');
    await page.getByRole('button', { name: /Add to Log/ }).click();
    await page.getByRole('button', { name: /Add to Log/ }).click({ timeout: 500, force: true }).catch(() => {});
    await expect(page.locator('#view-today')).toHaveClass(/\bactive\b/);
    await expect(navButton(page, 'Today')).toHaveClass(/\bactive\b/);
    await expect(page.locator('#toast')).toHaveText('Added to log!');
    const day = (await stored(page, 'mt_logs')).find(d => d.date === '2026-11-20');
    expect(day.entries.map(e => [e.name, e.meal, e.kcal])).toEqual([['Chicken fried rice', 'Dinner', 650]]);
    await openView(page, 'Log Food');
    await expect(page.locator('#ai-results')).toBeHidden();
    await expect(page.locator('#ai-describe-input')).toHaveValue('');
  });
});

// ─── Two tabs, Undo, Back button, camera, sync button, targets wizard ────────

test.describe('two tabs, undo and the back button', () => {
  test.use({ timezoneId: 'Europe/London' });
  test.beforeEach(async ({ page }, testInfo) => {
    test.skip(!onEnginePhone(testInfo), 'does not depend on screen size');
    await page.clock.install({ time: new Date('2026-12-01T12:00:00Z') });
  });
  const food = name => ({ name, meal: 'Lunch', kcal: 100, protein: 1, carbs: 1, fat: 1 }); // no ids, like old data
  const names = async page => (await stored(page, 'mt_logs'))[0].entries.map(e => e.name);
  const row = (page, name) => page.locator('#food-log-list .log-entry').filter({ hasText: name });
  const undo = page => page.locator('#toast .toast-action');

  test('with two tabs open, Edit and Delete act only on the food shown, and lists redraw', async ({ page }) => {
    await seedWith(page, { mt_logs: [{ date: '2026-12-01', entries: [food('Apple'), food('Bread'), food('Cheese')] }] });
    await page.goto('/');
    const other = await page.context().newPage();
    await other.goto('/');
    await expect(page.locator('#food-log-list .log-entry')).toHaveCount(3);
    // Something typed in this tab survives the redraw caused by the other tab
    await page.locator('#weight-today-input').fill('7');
    await row(other, 'Apple').getByTitle('Delete').click();
    await expect(page.locator('#food-log-list .log-entry')).toHaveCount(2);
    await expect(page.locator('#weight-today-input')).toHaveValue('7');
    await page.locator('#weight-today-input').fill('');
    await other.close();

    // A change this tab has not drawn yet (written without a storage event): positions shift
    const write = fn => page.evaluate(fn);
    await write(() => { const l = JSON.parse(localStorage.getItem('mt_logs')); l[0].entries.unshift({ name: 'Toast', meal: 'Lunch', kcal: 50, protein: 1, carbs: 1, fat: 1 }); localStorage.setItem('mt_logs', JSON.stringify(l)); });
    await row(page, 'Cheese').getByTitle('Delete').click();
    expect(await names(page)).toEqual(['Toast', 'Bread']);
    // Edit saves nothing over a food that changed since the form opened
    await row(page, 'Bread').getByTitle('Edit').click();
    await write(() => { const l = JSON.parse(localStorage.getItem('mt_logs')); l[0].entries[1].kcal = 999; localStorage.setItem('mt_logs', JSON.stringify(l)); });
    await page.fill('#edit-name', 'Bread X');
    await page.locator('#edit-entry-modal').getByRole('button', { name: 'Update', exact: true }).click();
    await expect(page.locator('#toast')).toContainText('out of date');
    await expect(page.locator('#edit-entry-modal')).toHaveClass(/\bopen\b/);
    expect((await stored(page, 'mt_logs'))[0].entries.map(e => [e.name, e.kcal])).toEqual([['Toast', 50], ['Bread', 999]]);
    await page.locator('#edit-entry-modal .modal-close').click();
    // Edit on a food that has gone does not open another one
    await write(() => { const l = JSON.parse(localStorage.getItem('mt_logs')); l[0].entries.shift(); localStorage.setItem('mt_logs', JSON.stringify(l)); });
    await row(page, 'Toast').getByTitle('Edit').click();
    await expect(page.locator('#edit-entry-modal')).not.toHaveClass(/\bopen\b/);
    await expect(page.locator('#food-log-list')).not.toContainText('Toast');

    // Recipes: Edit is refused when the recipe changed in another window
    await write(() => localStorage.setItem('mt_recipes', JSON.stringify([
      { name: 'Stew', totalWeight: 100, totalNutrition: { kcal: 100, protein: 1, carbs: 1, fat: 1 }, ingredients: [{ name: 'Beef', weight: 100, kcal: 100, protein: 1, carbs: 1, fat: 1 }] },
      { name: 'Soup', totalWeight: 100, totalNutrition: { kcal: 50, protein: 1, carbs: 1, fat: 1 }, ingredients: [{ name: 'Leek', weight: 100, kcal: 50, protein: 1, carbs: 1, fat: 1 }] }])));
    await openView(page, 'Recipes');
    await write(() => localStorage.setItem('mt_recipes', JSON.stringify(JSON.parse(localStorage.getItem('mt_recipes')).slice(1))));
    await page.locator('.recipe-card').filter({ hasText: 'Stew' }).getByRole('button', { name: 'Edit' }).click();
    await expect(page.locator('#recipe-edit-modal')).not.toHaveClass(/\bopen\b/);
    await page.locator('.recipe-card').filter({ hasText: 'Soup' }).getByRole('button', { name: 'Edit' }).click();
    await page.fill('#recipe-name-input', 'Soup 2');
    await page.locator('#recipe-edit-modal').getByRole('button', { name: 'Save Recipe' }).click();
    expect((await stored(page, 'mt_recipes')).map(r => r.name)).toEqual(['Soup 2']);
  });

  test('a deleted food, weigh-in, exercise or saved food can be put back with Undo, once', async ({ page }) => {
    await seedWith(page, {
      mt_logs: [{ date: '2026-12-01', entries: [food('Apple'), food('Bread'), food('Cheese')] }],
      mt_weight_log: [{ date: '2026-11-28', weight: 80 }, { date: '2026-11-29', weight: 81 }, { date: '2026-11-30', weight: 82 }],
      mt_exercise_log: [{ id: 'one', date: '2026-12-01', name: 'Run', duration_min: 10, kcal_burned: 100 },
        { id: 'two', date: '2026-12-01', name: 'Swim', duration_min: 10, kcal_burned: 50 }],
      mt_custom_foods: [{ id: 'f1', name: 'Saved one', kcal: 1, protein: 1, carbs: 1, fat: 1 }, { id: 'f2', name: 'Saved two', kcal: 2, protein: 1, carbs: 1, fat: 1 }],
    });
    await page.goto('/');
    // Food: back in the same place
    await row(page, 'Bread').getByTitle('Delete').click();
    await expect(page.locator('#toast')).toContainText('Deleted');
    await undo(page).click();
    expect(await names(page)).toEqual(['Apple', 'Bread', 'Cheese']);
    await expect(page.locator('#toast')).toContainText('Restored');
    await expect(undo(page)).toHaveCount(0);
    // The list changed meanwhile: added back to the same day
    await row(page, 'Apple').getByTitle('Delete').click();
    await page.evaluate(() => { const l = JSON.parse(localStorage.getItem('mt_logs')); l[0].entries.push({ name: 'Toast', meal: 'Lunch', kcal: 5 }); localStorage.setItem('mt_logs', JSON.stringify(l)); });
    await undo(page).click();
    expect(await names(page)).toEqual(['Bread', 'Cheese', 'Toast', 'Apple']);
    // Already put back elsewhere: Undo adds no second copy
    await row(page, 'Toast').getByTitle('Delete').click();
    await page.evaluate(() => { const l = JSON.parse(localStorage.getItem('mt_logs')); l[0].entries.push({ name: 'Toast', meal: 'Lunch', kcal: 5 }); localStorage.setItem('mt_logs', JSON.stringify(l)); });
    await undo(page).click();
    expect((await names(page)).filter(n => n === 'Toast')).toHaveLength(1);

    // Weigh-in
    await page.evaluate(() => openWeightHistory());
    await page.locator('#weight-history-list button[title="Delete"]').nth(1).click();
    expect((await stored(page, 'mt_weight_log')).map(e => e.weight)).toEqual([80, 82]);
    await undo(page).click();
    expect((await stored(page, 'mt_weight_log')).map(e => e.weight)).toEqual([80, 81, 82]);
    await expect(page.locator('#weight-history-list button[title="Delete"]')).toHaveCount(3);
    await page.locator('#weight-history-modal .modal-close').click();

    // Exercise
    await page.locator('#exercise-list .exercise-entry').filter({ hasText: 'Run' }).locator('button').click();
    expect((await stored(page, 'mt_exercise_log')).map(e => e.id)).toEqual(['two']);
    await undo(page).click();
    expect((await stored(page, 'mt_exercise_log')).map(e => e.id)).toEqual(['one', 'two']);
    await expect(page.locator('#exercise-list')).toContainText('Run');

    // Saved food, and an Undo that cannot be stored claims nothing
    await openView(page, 'Settings');
    await page.locator('#saved-foods-header').click();
    await page.locator('#custom-foods-list .log-entry').filter({ hasText: 'Saved one' }).locator('button').click();
    await undo(page).click();
    expect((await stored(page, 'mt_custom_foods')).map(f => f.id)).toEqual(['f1', 'f2']);
    await page.locator('#custom-foods-list .log-entry').filter({ hasText: 'Saved two' }).locator('button').click();
    await page.evaluate(() => {
      const real = Storage.prototype.setItem;
      Storage.prototype.setItem = function (k, v) { if (k === 'mt_custom_foods') throw new DOMException('full', 'QuotaExceededError'); return real.call(this, k, v); };
    });
    await undo(page).click();
    expect((await stored(page, 'mt_custom_foods')).map(f => f.id)).toEqual(['f1']);
    await expect(page.locator('#storage-full-notice')).toBeVisible();
    await expect(page.locator('#toast')).not.toContainText('Restored');
  });

  test('Back and Escape close the top sheet, and leave the app only when nothing is open', async ({ page }) => {
    await seedWith(page, {});
    await page.goto('/manifest.json');
    await page.goto('/');
    const isOpen = id => page.locator('#' + id);
    // One sheet: Back closes it and stays in the app
    await page.getByRole('button', { name: '📅 History' }).click();
    await expect(isOpen('date-modal')).toHaveClass(/\bopen\b/);
    await page.goBack();
    await expect(isOpen('date-modal')).not.toHaveClass(/\bopen\b/);
    expect(page.url()).not.toContain('manifest');
    // Escape closes it too, and takes its history entry with it
    await page.getByRole('button', { name: '📅 History' }).click();
    await page.keyboard.press('Escape');
    await expect(isOpen('date-modal')).not.toHaveClass(/\bopen\b/);
    // Macro History, and the Targets button no longer opens it underneath
    await page.locator('#dashboard-card').click({ position: { x: 10, y: 10 } });
    await expect(isOpen('view-history')).toHaveClass(/\bopen\b/);
    await page.goBack();
    await expect(isOpen('view-history')).not.toHaveClass(/\bopen\b/);
    await page.getByRole('button', { name: '✎ Targets' }).click();
    await page.locator('#edit-targets-modal').getByRole('button', { name: /Save/ }).click();
    await expect(isOpen('edit-targets-modal')).not.toHaveClass(/\bopen\b/);
    await expect(isOpen('view-history')).not.toHaveClass(/\bopen\b/);
    // Stacked: ingredient sheet over the recipe editor
    await openView(page, 'Recipes');
    await page.getByRole('button', { name: '+ New' }).click();
    await page.getByRole('button', { name: '+ Manual' }).click();
    await expect(isOpen('ingredient-modal')).toHaveClass(/\bopen\b/);
    await page.goBack();
    await expect(isOpen('ingredient-modal')).not.toHaveClass(/\bopen\b/);
    await expect(isOpen('recipe-edit-modal')).toHaveClass(/\bopen\b/);
    await page.getByRole('button', { name: '+ Manual' }).click();
    await page.keyboard.press('Escape');
    await expect(isOpen('ingredient-modal')).not.toHaveClass(/\bopen\b/);
    await expect(isOpen('recipe-edit-modal')).toHaveClass(/\bopen\b/);
    await page.goBack();
    await expect(isOpen('recipe-edit-modal')).not.toHaveClass(/\bopen\b/);
    // Escape in a date field is the date picker's, not the sheet's
    await openView(page, 'Today');
    await page.evaluate(() => localStorage.setItem('mt_logs', JSON.stringify([{ date: '2026-12-01', entries: [{ name: 'Apple', meal: 'Lunch', kcal: 1 }] }])));
    await page.evaluate(() => renderToday());
    await row(page, 'Apple').getByTitle('Edit').click();
    await page.locator('#edit-date').focus();
    await page.keyboard.press('Escape');
    await expect(isOpen('edit-entry-modal')).toHaveClass(/\bopen\b/);
    await page.locator('#edit-entry-modal .modal-close').click();
    // A reload with a sheet open leaves no entry that swallows the next Back
    await page.getByRole('button', { name: '📅 History' }).click();
    await page.reload();
    await expect(page.locator('#view-today')).toHaveClass(/\bactive\b/);
    await page.waitForTimeout(200);
    // With nothing open, Back leaves the app as before
    await page.goBack();
    await expect(page).toHaveURL(/manifest\.json$/);
  });

  test('a sync result that arrives during an Undo waits for it instead of taking it away', async ({ page }) => {
    await seedWith(page, { mt_logs: [{ date: '2026-12-01', entries: [food('Apple'), food('Bread')] }] });
    await page.addInitScript(() => localStorage.setItem('syncServerUrl', 'https://sync.test'));
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
    await page.route('https://sync.test/**', route => {
      const req = route.request();
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
      if (req.method() !== 'POST') return route.fulfill({ status: 404, headers: cors, body: '' });
      return route.fulfill({ status: 200, contentType: 'application/json', headers: cors, body: '{"ok":true}' });
    });
    await page.goto('/');
    await row(page, 'Apple').getByTitle('Delete').click();
    await expect(undo(page)).toHaveCount(1);
    await page.evaluate(() => syncFoodLog());
    await page.waitForTimeout(500); // the reply has arrived
    await expect(undo(page)).toHaveCount(1);
    await undo(page).click();
    expect(await names(page)).toEqual(['Apple', 'Bread']);
    await expect(page.locator('#toast')).toHaveText('Synced to server', { timeout: 6000 });
  });

  test('the Sync button reports success only when the server kept the upload', async ({ page }) => {
    await seedWith(page, {});
    await page.addInitScript(() => localStorage.setItem('syncServerUrl', 'https://sync.test'));
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
    let reply = { status: 200, body: '{"ok":true}' };
    await page.route('https://sync.test/**', route => {
      const req = route.request();
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
      if (req.method() !== 'POST') return route.fulfill({ status: 404, headers: cors, body: '' });
      return route.fulfill({ status: reply.status, contentType: 'application/json', headers: cors, body: reply.body });
    });
    await page.goto('/');
    const sync = async () => { await page.evaluate(() => { document.getElementById('toast').textContent = ''; syncFoodLog(); }); };
    await sync();
    await expect(page.locator('#toast')).toHaveText('Synced to server');
    reply = { status: 409, body: JSON.stringify({ error: 'This server uses two-way sync. Update the app and sync again.' }) };
    await sync();
    await expect(page.locator('#toast')).toHaveText('Sync failed: This server uses two-way sync. Update the app and sync again.');
    reply = { status: 500, body: '<html>Internal Server Error</html>' };
    await sync();
    await expect(page.locator('#toast')).toContainText('Sync failed');
    await expect(page.locator('#toast')).toContainText('500');
  });

  // The sync server (#29) refuses some uploads with a plain-text reason rather than JSON
  test('a refused sync shows the server\'s plain-text reason as text, trimmed and cut short', async ({ page }) => {
    await seedWith(page, {});
    await page.addInitScript(() => localStorage.setItem('syncServerUrl', 'https://sync.test'));
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
    let reply;
    await page.route('https://sync.test/**', route => {
      const req = route.request();
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
      if (req.method() !== 'POST') return route.fulfill({ status: 404, headers: cors, body: '' });
      return route.fulfill({ status: reply.status, contentType: 'text/plain', headers: cors, body: reply.body });
    });
    await page.goto('/');
    const sync = () => page.evaluate(() => { document.getElementById('toast').textContent = ''; syncFoodLog(); });
    reply = { status: 413, body: '  Upload too large:\n the limit is 5 MB  \n' };
    await sync();
    await expect(page.locator('#toast')).toHaveText('Sync failed: Upload too large: the limit is 5 MB');
    reply = { status: 400, body: 'Bad <b>request</b> ' + 'x'.repeat(400) };
    await sync();
    await expect(page.locator('#toast')).toContainText('Sync failed: Bad <b>request</b> xxx');
    expect(await page.locator('#toast b').count()).toBe(0); // shown as text, never as markup
    expect((await page.locator('#toast').textContent()).length).toBe('Sync failed: '.length + 200);
    reply = { status: 413, body: '' };
    await sync();
    await expect(page.locator('#toast')).toHaveText('Sync failed — the server refused the upload (error 413)');
  });
});

test.describe('targets wizard on a later day', () => {
  test.use({ timezoneId: 'Europe/London' });
  test.beforeEach(async ({}, testInfo) => {
    test.skip(!onEnginePhone(testInfo), 'does not depend on screen size');
  });

  test('a new user who comes back another day is offered it; an existing user is not', async ({ page }) => {
    await page.clock.install({ time: new Date('2026-12-01T12:00:00Z') });
    await page.goto('/');
    await expect(page.locator('#tour-welcome-backdrop')).toHaveClass(/\bopen\b/);
    await page.clock.setSystemTime(new Date('2026-12-03T12:00:00Z'));
    await page.reload();
    await page.locator('#tour-welcome-backdrop').getByRole('button', { name: 'Skip Tutorial' }).click();
    const wizard = page.locator('#onboarding-backdrop');
    await expect(wizard).toHaveClass(/\bopen\b/);
    // A reload before it is finished or closed does not lose it
    await page.reload();
    await expect(wizard).toHaveClass(/\bopen\b/);
    await page.keyboard.press('Escape');
    await expect(wizard).not.toHaveClass(/\bopen\b/);
    await page.reload();
    await expect(page.locator('#view-today')).toHaveClass(/\bactive\b/);
    await expect(wizard).not.toHaveClass(/\bopen\b/);

    // Someone who set a day's targets (no saved settings, nothing logged) is never shown it uninvited
    await page.evaluate(() => {
      localStorage.clear();
      localStorage.setItem('mt_tour_complete', '1');
      localStorage.setItem('mt_daily_targets', JSON.stringify({ '2026-12-01': { kcal: 1800, protein: 120, carbs: 180, fat: 60, fibre: 30 } }));
    });
    await page.reload();
    await expect(page.locator('#view-today')).toHaveClass(/\bactive\b/);
    await page.waitForTimeout(100);
    await expect(wizard).not.toHaveClass(/\bopen\b/);
  });
});

// The fake camera needs its own browser (launch flags cannot be set per test).
test.describe('camera', () => {
  let browser, page, errors;
  test.beforeEach(async ({ playwright, browserName, baseURL }, testInfo) => {
    test.skip(testInfo.project.name !== DAY_PROJECT || browserName !== 'chromium', 'fake camera is Chromium only');
    browser = await playwright.chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
    const { viewport, userAgent, deviceScaleFactor, isMobile, hasTouch } = testInfo.project.use;
    const context = await browser.newContext({ viewport, userAgent, deviceScaleFactor, isMobile, hasTouch, baseURL,
      serviceWorkers: 'block', permissions: ['camera'], timezoneId: 'Europe/London' });
    await context.route(url => url.hostname !== '127.0.0.1' && url.hostname !== 'localhost', route => route.abort());
    errors = [];
    await watchCsp(context, errors); // a policy violation fails the test like an error
    page = await context.newPage();
    page.on('pageerror', err => errors.push(err.message));
    await seedWith(page, {});
    await page.addInitScript(() => {
      window.__detects = 0;
      window.__streams = [];
      // Stand-in for the platform detector (headless Chromium has none); __code is "in view"
      window.BarcodeDetector = class {
        static getSupportedFormats() { return Promise.resolve(window.__formats || ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'itf', 'qr_code']); }
        detect() {
          window.__detects++;
          if (window.__detectFails) return Promise.reject(new DOMException('Barcode detection service unavailable.', 'NotSupportedError'));
          return Promise.resolve(window.__code ? [{ rawValue: window.__code }] : []);
        }
      };
      const gum = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia = async c => {
        if (window.__slowCamera) await new Promise(r => setTimeout(r, 400));
        const s = await gum(c); window.__streams.push(s); return s;
      };
    });
    await page.route('https://world.openfoodfacts.org/**', route => route.fulfill({ status: 200, contentType: 'application/json',
      headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ status: 1, product: { product_name: 'Test beans', nutriments: { 'energy-kcal_100g': 80 } } }) }));
  });
  test.afterEach(async () => {
    if (!browser) return;
    await browser.close();
    browser = null;
    expect(errors, 'uncaught errors on the page').toEqual([]);
  });
  const live = page => page.evaluate(() => window.__streams.filter(s => s.getTracks().some(t => t.readyState === 'live')).length);
  const setHidden = (page, hidden) => page.evaluate(h => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => h });
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => h ? 'hidden' : 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);

  test('the camera is released on leaving Log Food, when hidden, and when started then left', async () => {
    await page.goto('/');
    await openView(page, 'Log Food');
    const btn = page.locator('[onclick="toggleScan()"]');
    await expect(btn).toHaveText('Start Camera');
    expect(await live(page)).toBe(0);
    await btn.click();
    await expect.poll(() => live(page)).toBe(1);
    await expect(btn).toHaveText('Stop Camera');
    // About 9 reads a second (it used to be about 120)
    const d0 = await page.evaluate(() => window.__detects);
    await page.waitForTimeout(1000);
    expect(await page.evaluate(() => window.__detects) - d0).toBeLessThan(20);
    await openView(page, 'Today');
    expect(await live(page)).toBe(0);
    const d1 = await page.evaluate(() => window.__detects);
    await page.waitForTimeout(300);
    expect(await page.evaluate(() => window.__detects)).toBe(d1);

    // Hidden: released; shown again on Log Food: started again
    await openView(page, 'Log Food');
    await btn.click();
    await expect.poll(() => live(page)).toBe(1);
    await setHidden(page, true);
    expect(await live(page)).toBe(0);
    await setHidden(page, false);
    await expect.poll(() => live(page)).toBe(1);

    // Camera permission still pending when the user moves on: released when it arrives
    await btn.click();
    expect(await live(page)).toBe(0);
    await page.evaluate(() => { window.__slowCamera = true; });
    await btn.click();
    await openView(page, 'Today');
    await page.waitForTimeout(700);
    expect(await page.evaluate(() => window.__streams.length)).toBe(4); // the late one arrived
    expect(await live(page)).toBe(0);
  });

  test('a barcode not found after the user moved to another Log tab does not restart the camera', async () => {
    await page.route('https://world.openfoodfacts.org/**', async route => {
      await new Promise(r => setTimeout(r, 600));
      route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: '{"status":0}' });
    });
    await page.goto('/');
    await openView(page, 'Log Food');
    await page.locator('[onclick="toggleScan()"]').click();
    await expect.poll(() => live(page)).toBe(1);
    await page.evaluate(() => { window.__code = '5000169005743'; });
    await expect(page.locator('#scan-status')).toHaveText('Looking up barcode…');
    await page.evaluate(() => { window.__code = null; });
    await page.getByRole('button', { name: '🔍 Search' }).click();
    await page.waitForTimeout(1200);
    expect(await live(page)).toBe(0);
    expect(await page.evaluate(() => scanActive)).toBe(false);
  });

  test('scanning keeps going after the weight sheet closes, and the recipe scanner always lets go', async () => {
    await page.goto('/');
    await openView(page, 'Log Food');
    await page.locator('[onclick="toggleScan()"]').click();
    await expect.poll(() => live(page)).toBe(1);
    await page.evaluate(() => { window.__code = '5000169005743'; });
    await expect(page.locator('#weight-modal')).toHaveClass(/\bopen\b/);
    await page.evaluate(() => { window.__code = null; });
    await page.locator('#weight-modal .modal-close').click();
    await expect.poll(() => page.evaluate(() => scanActive)).toBe(true);
    await expect.poll(() => live(page)).toBe(1);
    await openView(page, 'Recipes');
    expect(await live(page)).toBe(0);

    // Recipe ingredient scanner: closed with the backdrop, with Back, and by a scanned item
    await page.getByRole('button', { name: '+ New' }).click();
    await page.getByRole('button', { name: '+ Scan' }).click();
    await expect.poll(() => live(page)).toBe(1);
    await page.locator('#ingredient-modal').click({ position: { x: 5, y: 5 } });
    await expect(page.locator('#ingredient-modal')).not.toHaveClass(/\bopen\b/);
    expect(await live(page)).toBe(0);
    await page.getByRole('button', { name: '+ Scan' }).click();
    await expect.poll(() => live(page)).toBe(1);
    await page.goBack();
    expect(await live(page)).toBe(0);
    await expect(page.locator('#recipe-edit-modal')).toHaveClass(/\bopen\b/);
    await page.getByRole('button', { name: '+ Scan' }).click();
    await expect.poll(() => live(page)).toBe(1);
    await page.evaluate(() => { window.__code = '5000169005743'; });
    await expect(page.locator('#ing-weight-final')).toBeVisible();
    expect(await live(page)).toBe(0);
  });

  const UNAVAILABLE = 'Barcode scanning isn’t available in this browser right now. Check your connection, or use Search or Manual.';

  test('a built-in detector that keeps failing hands over to the bundled reader, or says scanning is unavailable', async () => {
    await page.goto('/');
    expect(await page.evaluate(() => typeof ZXing)).toBe('undefined'); // not loaded at start-up
    await openView(page, 'Log Food');
    await page.evaluate(() => { window.__detectFails = true; });
    const btn = page.locator('[onclick="toggleScan()"]');
    await btn.click();
    // About ten failed reads, then the bundled reader (from vendor/) takes over with its own camera
    await expect.poll(() => page.evaluate(() => typeof ZXing)).toBe('object');
    await expect(page.locator('#scan-status')).toHaveText('Point camera at a barcode');
    await expect.poll(() => live(page)).toBe(1);
    expect(await page.evaluate(() => window.__streams.length)).toBe(2);
    await btn.click();
    expect(await live(page)).toBe(0);

    // The bundled reader cannot be loaded either: a plain message, camera off, ready to try again
    await page.route('**/vendor/zxing-0.23.0/**', route => route.abort());
    await page.reload();
    await openView(page, 'Log Food');
    await page.evaluate(() => { window.__detectFails = true; });
    await btn.click();
    await expect(page.locator('#scan-status')).toHaveText(UNAVAILABLE);
    expect(await live(page)).toBe(0);
    await expect(btn).toHaveText('Start Camera');
    expect(await page.evaluate(() => scanActive)).toBe(false);
    // Same for the recipe ingredient scanner (the detector is already known to fail)
    await openView(page, 'Recipes');
    await page.getByRole('button', { name: '+ New' }).click();
    await page.getByRole('button', { name: '+ Scan' }).click();
    await expect(page.locator('#ing-scan-status')).toHaveText(UNAVAILABLE);
    expect(await live(page)).toBe(0);
  });

  test('with no built-in detector the bundled reader scans a barcode, and nothing comes from another site', async () => {
    const elsewhere = [];
    page.on('request', r => { const u = new URL(r.url()); if (u.hostname !== '127.0.0.1' && !u.hostname.endsWith('openfoodfacts.org')) elsewhere.push(r.url()); });
    await page.addInitScript(() => {
      delete window.BarcodeDetector;
      // The camera shows an EAN-13 barcode (5000169005743), drawn on a canvas
      const L = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011'];
      const R = L.map(c => c.replace(/./g, b => b === '0' ? '1' : '0'));
      const G = R.map(c => [...c].reverse().join(''));
      const PARITY = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'];
      const d = '5000169005743'.split('').map(Number);
      let bits = '101';
      for (let i = 1; i <= 6; i++) bits += (PARITY[d[0]][i - 1] === 'L' ? L : G)[d[i]];
      bits += '01010';
      for (let i = 7; i <= 12; i++) bits += R[d[i]];
      bits += '101';
      navigator.mediaDevices.getUserMedia = async () => {
        const c = document.createElement('canvas'); c.width = 640; c.height = 360;
        const ctx = c.getContext('2d');
        const draw = () => { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, 640, 360); ctx.fillStyle = '#000';
          [...bits].forEach((b, i) => { if (b === '1') ctx.fillRect(130 + i * 4, 80, 4, 200); }); };
        draw(); setInterval(draw, 100);
        const s = c.captureStream(10); window.__streams.push(s); return s;
      };
    });
    await page.goto('/');
    await openView(page, 'Log Food');
    await page.locator('[onclick="toggleScan()"]').click();
    await expect(page.locator('#weight-modal')).toHaveClass(/\bopen\b/, { timeout: 10000 });
    await expect(page.locator('#weight-modal')).toContainText('Test beans');
    expect(await page.evaluate(() => [...document.scripts].map(s => s.src).filter(Boolean))).toEqual([expect.stringMatching(/\/vendor\/zxing-0\.23\.0\/index\.min\.js$/)]);
    expect(elsewhere).toEqual([]);
  });
});

// The service worker, in a browser that allows it (the normal fixture blocks it)
test.describe('offline and updates', () => {
  let browser, context, errors;
  test.beforeEach(async ({ playwright, browserName, baseURL }, testInfo) => {
    test.skip(testInfo.project.name !== DAY_PROJECT || browserName !== 'chromium', 'one engine is enough for these');
    process.env.PW_EXPERIMENTAL_SERVICE_WORKER_NETWORK_EVENTS = '1'; // lets context.route see the worker's requests
    browser = await playwright.chromium.launch();
    const { viewport, userAgent, deviceScaleFactor, isMobile, hasTouch } = testInfo.project.use;
    context = await browser.newContext({ viewport, userAgent, deviceScaleFactor, isMobile, hasTouch, baseURL, serviceWorkers: 'allow' });
    errors = [];
    context.on('page', p => p.on('pageerror', err => errors.push(err.message)));
    await watchCsp(context, errors); // a policy violation fails the test like an error
    await context.route(url => url.hostname !== '127.0.0.1' && url.hostname !== 'localhost', route => route.abort());
  });
  test.afterEach(async () => {
    if (!browser) return;
    await browser.close();
    browser = null;
    expect(errors, 'uncaught errors on the page').toEqual([]);
  });
  const version = p => p.locator('#app-version').textContent();

  test('a home-screen icon that fails to download never stops the app being stored for offline use', async () => {
    await context.route('**/icon-512.png', route => route.fulfill({ status: 500, body: 'no' }));
    const page = await context.newPage();
    await page.goto('/');
    await page.waitForFunction(() => navigator.serviceWorker.controller);
    const keys = await page.evaluate(async () => (await caches.open((await caches.keys()).find(k => /^macro-tracker-\d/.test(k)))).keys().then(r => r.map(x => new URL(x.url).pathname)));
    expect(keys).toEqual(expect.arrayContaining(['/', '/manifest.json', '/icon-192.png', '/icon-maskable-512.png', '/apple-touch-icon.png']));
    expect(keys).not.toContain('/icon-512.png');
  });

  test('the first visit never reloads itself, and the app then opens offline from any app address', async () => {
    const page = await context.newPage();
    let loads = 0;
    page.on('load', () => loads++);
    await page.goto('/');
    const v = await version(page);
    await page.locator('#tour-welcome-backdrop').getByRole('button', { name: 'Skip Tutorial' }).click();
    await page.locator('#ob-weight').fill('82');
    await page.waitForFunction(() => navigator.serviceWorker.controller); // installed and in charge
    await page.waitForTimeout(500);
    expect(loads).toBe(1);
    await expect(page.locator('#ob-weight')).toHaveValue('82');
    await expect(page.locator('#update-notice')).toHaveCount(0);
    const keys = await page.evaluate(async () => (await caches.open((await caches.keys()).find(k => /^macro-tracker-\d/.test(k)))).keys().then(r => r.map(x => new URL(x.url).pathname)));
    expect(keys).toContain('/');
    expect(keys).not.toContain('/index.html'); // the page is stored once

    // Offline. setOffline alone does not reach the service worker's own requests in every
    // Playwright/Chromium pair (with CI's 1.56.1 the worker still reached the server, so
    // /no-such-page got the server's 404 page), so every request is also refused here.
    await context.setOffline(true);
    await context.route('**/*', route => route.abort('internetdisconnected'));
    for (const path of ['/', '/?x=1', '/index.html?utm_source=x', '/no-such-page']) {
      const p = await context.newPage();
      await p.goto(path);
      await expect(p.locator('#app-version'), `${path} opened ${p.url()} "${await p.title()}"`).toHaveText(v, { timeout: 5000 });
      await p.close();
    }
  });

  test('a stalled connection opens the stored app after about 2.5 s, and an error page never replaces it', async () => {
    const page = await context.newPage();
    await page.addInitScript(() => { localStorage.setItem('mt_tour_complete', '1'); localStorage.setItem('mt_onboarding_offered', '1'); });
    await page.goto('/');
    await page.waitForFunction(() => navigator.serviceWorker.controller);
    const v = await version(page);
    let mode = 'stall';
    await context.route(url => url.pathname === '/', async route => {
      if (!route.request().serviceWorker()) return route.continue();
      if (mode === 'stall') { await new Promise(r => setTimeout(r, 8000)); return route.abort('timedout').catch(() => {}); }
      return route.fulfill({ status: 503, contentType: 'text/html', body: '<h1>Service Unavailable</h1>' });
    });
    const t = Date.now();
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    const took = Date.now() - t;
    expect(took).toBeGreaterThan(2000);
    expect(took).toBeLessThan(5000);
    expect(await version(page)).toBe(v);
    mode = '503';
    await page.goto('/?after=503');
    expect(await version(page)).toBe(v);
    expect(await page.evaluate(async () => (await (await caches.match('/')).text()).includes('id="app-version"'))).toBe(true);
  });

  // A nutrition label drawn in the page, read through the real "Upload Label" path
  async function scanLabel(page) {
    const png = Buffer.from(await page.evaluate(() => {
      const c = document.createElement('canvas'); c.width = 640; c.height = 220;
      const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, 640, 220); x.fillStyle = '#000'; x.font = '34px sans-serif';
      x.fillText('Energy 1046kJ / 250kcal', 20, 70); x.fillText('Protein 12g', 20, 150);
      return c.toDataURL('image/png').split(',')[1];
    }), 'base64');
    const choosing = page.waitForEvent('filechooser');
    const done = page.evaluate(() => ocrFromFile());
    const chooser = await choosing;
    await chooser.setFiles({ name: 'label.png', mimeType: 'image/png', buffer: png });
    await done;
    await expect(page.locator('#ocr-status')).not.toContainText('failed');
    await expect(page.locator('#ocr-raw-text')).toHaveValue(/250\s*kcal/i);
  }

  test('label scanning runs under the page policy, and offline after its first use', async () => {
    test.setTimeout(120000);
    const page = await context.newPage();
    await page.addInitScript(() => { localStorage.setItem('mt_tour_complete', '1'); localStorage.setItem('mt_onboarding_offered', '1'); });
    const workers = [];
    page.on('worker', w => workers.push(w.url()));
    await page.goto('/');
    await page.waitForFunction(() => navigator.serviceWorker.controller);
    await scanLabel(page);
    // Its worker is started from its own file (not a blob: copy, which the policy does not allow)
    expect(workers).toEqual([expect.stringMatching(/\/vendor\/tesseract-5\.1\.1\/worker\.min\.js$/)]);

    await context.setOffline(true);
    await context.route('**/*', route => route.abort('internetdisconnected'));
    const offline = await context.newPage();
    await offline.goto('/');
    await scanLabel(offline);
  });

  test('an update from the version before the policy shows "new version is ready", and tapping it opens the new version under the policy', async () => {
    const html = fs.readFileSync(require('path').join(__dirname, '..', 'index.html'), 'utf8');
    const sw = fs.readFileSync(require('path').join(__dirname, '..', 'sw.js'), 'utf8');
    const v = html.match(/Version (\d{4}-\d{2}-\d{2}\.\d+)/)[1];
    // The previous version: no policy, an older version number
    const oldHtml = html.replace(/<!-- Content-Security-Policy\.[\s\S]*?-->\n<meta http-equiv="Content-Security-Policy"[^>]*>\n/, '').split(v).join('2026-01-01.1');
    expect(oldHtml).not.toContain('http-equiv="Content-Security-Policy"');
    let old = true;
    await context.route(url => url.pathname === '/' || url.pathname === '/sw.js', route => {
      if (!old) return route.continue();
      const isSw = new URL(route.request().url()).pathname === '/sw.js';
      return route.fulfill({ status: 200, contentType: isSw ? 'text/javascript' : 'text/html', body: isSw ? sw.split(v).join('2026-01-01.1') : oldHtml });
    });
    const page = await context.newPage();
    await page.addInitScript(() => { localStorage.setItem('mt_tour_complete', '1'); localStorage.setItem('mt_onboarding_offered', '1'); });
    await page.goto('/');
    await page.waitForFunction(() => navigator.serviceWorker.controller);
    await expect(page.locator('#app-version')).toHaveText('Version 2026-01-01.1');
    old = false;
    await page.evaluate(() => navigator.serviceWorker.getRegistration().then(r => r.update()));
    const notice = page.locator('#update-notice');
    await expect(notice).toBeVisible({ timeout: 10000 });
    await notice.click();
    await expect(page.locator('#app-version')).toHaveText('Version ' + v);
    expect(await page.locator('meta[http-equiv="Content-Security-Policy"]').count()).toBe(1);
  });
});

// ─── Phone layout ────────────────────────────────────────────────────────────

const PHONE_SIZES = [[320, 568], [360, 640], [390, 844], [844, 390], [768, 1024]];

// Every stored key and value, so a tour can be shown to leave data untouched.
function storageSnapshot(page) {
  return page.evaluate(() => {
    const o = {};
    for (let i = 0; i < localStorage.length; i++) o[localStorage.key(i)] = localStorage.getItem(localStorage.key(i));
    return o;
  });
}

// Steps through the whole tour. At every step the Exit, Back and Next/Finish
// buttons must be fully above the bottom nav, inside the screen and the thing
// a tap on their centre would hit.
async function walkTour(page, label) {
  for (let i = 0; i < 15; i++) {
    // The tooltip slides into place, later on a slow machine: wait until it has stopped moving
    await page.waitForTimeout(350);
    await expect.poll(() => page.evaluate(() => new Promise(done => {
      const at = () => JSON.stringify(document.getElementById('tour-tooltip').getBoundingClientRect());
      const before = at();
      setTimeout(() => done(before === at()), 150);
    })), { timeout: 5000 }).toBe(true);
    // It slides from wherever it last was, perhaps off this screen. A busy machine can hold it
    // still mid-slide, so also wait until it has arrived where the app put it.
    await expect.poll(() => page.evaluate(() => {
      const t = document.getElementById('tour-tooltip'), b = t.getBoundingClientRect();
      return !t.getAnimations().some(a => a.playState === 'running') &&
        Math.abs(b.left - parseFloat(t.style.left)) < 1 && Math.abs(b.top - parseFloat(t.style.top)) < 1;
    }), { timeout: 5000 }).toBe(true);
    const r = await page.evaluate(() => {
      const nav = document.querySelector('nav').getBoundingClientRect();
      const desktop = matchMedia('(min-width: 1024px)').matches;
      const out = { limit: desktop ? innerHeight : nav.top, last: document.getElementById('tour-next-btn').textContent.trim() === 'Finish', bad: [] };
      for (const sel of ['.tour-exit-btn', '#tour-back-btn', '#tour-next-btn']) {
        const e = document.querySelector(sel), b = e.getBoundingClientRect();
        if (!b.width) continue; // Back is hidden on step 1
        const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
        if (!(hit === e || e.contains(hit))) out.bad.push(sel + ' is covered by ' + (hit && (hit.id || hit.tagName)));
        if (b.bottom > out.limit + 0.5) out.bad.push(sel + ' bottom ' + Math.round(b.bottom) + ' is below ' + Math.round(out.limit));
        if (b.top < 0 || b.left < 0 || b.right > innerWidth + 0.5) out.bad.push(sel + ' is off screen');
        if (b.height < 44 - 0.5) out.bad.push(sel + ' is only ' + Math.round(b.height) + 'px tall');
      }
      return out;
    });
    expect(r.bad, `${label}, step ${i + 1}`).toEqual([]);
    if (r.last) return;
    await page.locator('#tour-next-btn').dispatchEvent('click');
  }
  throw new Error('tour never reached Finish');
}

test.describe('phone layout', () => {
  test('tour buttons stay above the nav on small screens, sideways and with larger text', async ({ page }, testInfo) => {
    test.skip(!onSizingPhone(testInfo), 'sets its own screen sizes');
    test.setTimeout(180_000);
    await page.goto('/');
    for (const text of [100, 130]) {
      for (const [w, h] of text === 100 ? PHONE_SIZES : [[320, 568], [360, 640], [844, 390], [320, 460]]) {
        await page.setViewportSize({ width: w, height: h });
        await page.evaluate(t => {
          document.documentElement.style.cssText += `;-webkit-text-size-adjust:${t}%;text-size-adjust:${t}%`;
        }, text);
        await page.evaluate(() => { document.getElementById('tour-welcome-backdrop').classList.remove('open'); tourStep = 0; tourShowStep(); });
        await walkTour(page, `${w}x${h} text ${text}%`);
        await page.evaluate(() => document.getElementById('tour-overlay').classList.remove('active'));
      }
    }
  });

  test('tour leaves stored data exactly as it was, for a returning user and a new one', async ({ page }, testInfo) => {
    test.skip(!onSizingPhone(testInfo), 'does not depend on screen size');
    // Returning user with real entries.
    await seedWith(page, { mt_logs: { [new Date().toLocaleDateString('en-CA')]: { entries: [{ name: 'Mine', kcal: 100, protein: 1, carbs: 2, fat: 3, weight: 50, meal: 'Lunch', time: '12:00' }] } }, mt_weight_log: [{ date: '2026-01-01', weight: 80 }] });
    await page.goto('/');
    await openView(page, 'Settings');
    const before = await storageSnapshot(page);
    await page.getByRole('button', { name: /Take the tour again/ }).click();
    await expect(page.locator('#tour-overlay')).toHaveClass(/\bactive\b/);
    await walkTour(page, 'returning user');
    await page.locator('#tour-next-btn').dispatchEvent('click'); // Finish
    await expect(page.locator('#tour-overlay')).not.toHaveClass(/\bactive\b/);
    expect(await storageSnapshot(page)).toEqual(before);

    // New user: only the "tour done" flag may appear.
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    const fresh = await storageSnapshot(page);
    await page.getByRole('button', { name: 'Start Tour' }).click();
    await walkTour(page, 'new user');
    await page.locator('#tour-next-btn').dispatchEvent('click');
    await expect(page.locator('#tour-overlay')).not.toHaveClass(/\bactive\b/);
    const after = await storageSnapshot(page);
    delete after.mt_tour_complete;
    expect(after).toEqual(fresh);
  });
});

test('the tour welcome screen\'s buttons can be reached sideways and with larger text', async ({ page }, testInfo) => {
  test.skip(!onSizingPhone(testInfo), 'sets its own screen sizes');
  for (const [w, h, scale] of [[844, 390, 1.3], [568, 320, 1], [320, 568, 1.3]]) {
    await page.setViewportSize({ width: w, height: h });
    await page.goto('/');
    await expect(page.locator('#tour-welcome-backdrop')).toHaveClass(/\bopen\b/);
    // Larger text: every font in the welcome card scaled up
    await page.evaluate(s => document.querySelectorAll('#tour-welcome-modal *').forEach(e => { e.style.fontSize = parseFloat(getComputedStyle(e).fontSize) * s + 'px'; }), scale);
    await page.getByRole('button', { name: 'Start Tour' }).scrollIntoViewIfNeeded();
    const b = await page.getByRole('button', { name: 'Start Tour' }).boundingBox();
    expect(b.y + b.height, `${w}x${h} text ${scale * 100}%`).toBeLessThanOrEqual(h);
    await page.getByRole('button', { name: 'Start Tour' }).click();
    await expect(page.locator('#tour-overlay')).toHaveClass(/\bactive\b/);
    await page.evaluate(() => localStorage.clear());
  }
});

test.describe('phone fields', () => {
  test('every text, number, date, select and textarea field is 16px or more on a touch screen', async ({ page }, testInfo) => {
    test.skip(!testInfo.project.use.hasTouch, 'touch screens only');
    await seedReturningUser(page);
    await page.goto('/');
    // Open the sheets and tabs so their fields exist in the page, then measure all of them.
    const small = await page.evaluate(() => {
      document.querySelectorAll('.modal-backdrop, #onboarding-backdrop').forEach(e => e.style.display = 'flex');
      const out = [];
      document.querySelectorAll('input, select, textarea').forEach(e => {
        if (['checkbox', 'radio', 'range', 'hidden', 'file', 'button', 'submit'].includes(e.type)) return;
        const px = parseFloat(getComputedStyle(e).fontSize);
        if (px < 16) out.push((e.id || e.name || e.tagName) + ' ' + px + 'px');
      });
      return out;
    });
    expect(small).toEqual([]);
    expect(await page.locator('meta[name=viewport]').getAttribute('content')).not.toMatch(/maximum-scale|user-scalable/);
  });
});

test.describe('phone safe areas', () => {
  // Chromium has no notch, so the page's inset variables stand in for one.
  test('content keeps clear of the notch and side insets, and nothing moves without them', async ({ page }, testInfo) => {
    test.skip(!onSizingPhone(testInfo), 'sets its own screen sizes');
    await seedReturningUser(page);
    await page.goto('/');
    const measure = async () => { await page.waitForTimeout(200); return page.evaluate(() => {
      const r = s => document.querySelector(s).getBoundingClientRect();
      document.getElementById('weight-modal').classList.add('open');
      const m = { title: r('#today-date-label'), nav: r('nav button'), navLast: r('nav button:last-child'), view: r('#view-today .section-header'),
        sheetTitle: r('#weight-modal .modal-title'), sheetBtn: r('#weight-modal .btn-primary') };
      document.getElementById('weight-modal').classList.remove('open');
      document.getElementById('view-history').classList.add('open');
      m.hist = r('.history-header .history-back');
      document.getElementById('view-history').classList.remove('open');
      const o = {};
      for (const k in m) o[k] = { left: Math.round(m[k].left), top: Math.round(m[k].top), right: Math.round(m[k].right) };
      return o;
    }); };
    const setInsets = (t, l, r) => page.evaluate(([t, l, r]) => {
      const s = document.documentElement.style;
      s.setProperty('--safe-top', t + 'px'); s.setProperty('--safe-left', l + 'px'); s.setProperty('--safe-right', r + 'px');
    }, [t, l, r]);

    await page.setViewportSize({ width: 390, height: 844 });
    const plain = await measure();
    expect(await page.evaluate(() => getComputedStyle(document.getElementById('app')).padding)).toBe('0px');
    await setInsets(47, 0, 0);
    const notch = await measure();
    expect(notch.title.top, 'Today title starts below the status bar').toBeGreaterThanOrEqual(47);
    expect(notch.title.top - plain.title.top).toBe(47);
    expect(notch.hist.top, 'History back button starts below the status bar').toBeGreaterThanOrEqual(47);

    await setInsets(0, 0, 0);
    await page.setViewportSize({ width: 844, height: 390 });
    const plainSide = await measure();
    await setInsets(0, 59, 59);
    const side = await measure();
    for (const k of ['title', 'nav', 'sheetTitle', 'hist']) expect(side[k].left, `${k} is clear of the left inset`).toBeGreaterThanOrEqual(59);
    expect(side.navLast.right, 'nav is clear of the right inset').toBeLessThanOrEqual(844 - 59);
    expect(side.sheetBtn.right, 'sheet button is clear of the right inset').toBeLessThanOrEqual(844 - 59);
    await setInsets(0, 0, 0);
    const back = await measure();
    expect(back).toEqual(plainSide);
    expect(back.nav.left).toBe(0);
  });
});

test.describe('phone tap targets', () => {
  test('Edit and Delete on a logged food, an exercise and a weigh-in are 44px with a clear gap, in rows no taller than before', async ({ page }) => {
    const today = new Date().toLocaleDateString('en-CA');
    const f = (name, extra) => ({ name, meal: 'Lunch', kcal: 100, protein: 1, carbs: 1, fat: 1, ...extra });
    await seedWith(page, {
      mt_logs: [{ date: today, entries: [f('Apple'), f('A very long name that has to be shortened because it is far wider than the screen allows', { weight: 150 })] }],
      mt_exercise_log: [{ id: 'one', date: today, name: 'Run', duration_min: 10, kcal_burned: 100 }],
      mt_weight_log: [{ date: '2026-11-28', weight: 80 }, { date: '2026-11-29', weight: 81 }],
    });
    await page.goto('/');
    const sizes = async sel => page.locator(sel).evaluateAll(els => els.map(e => { const r = e.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height), l: r.left, r: r.right }; }));
    for (const title of ['Edit', 'Delete']) {
      for (const b of await sizes(`#food-log-list .log-entry [title="${title}"]`)) {
        expect(b.w, `${title} width`).toBeGreaterThanOrEqual(44);
        expect(b.h, `${title} height`).toBeGreaterThanOrEqual(44);
      }
    }
    const pair = await page.locator('#food-log-list .log-entry').first().evaluate(row => {
      const e = row.querySelector('[title=Edit]').getBoundingClientRect(), d = row.querySelector('[title=Delete]').getBoundingClientRect();
      return { gap: d.left - e.right, row: row.getBoundingClientRect().height };
    });
    expect(pair.gap, 'gap between Edit and Delete').toBeGreaterThanOrEqual(8);
    expect(pair.row, 'row height (was about 56)').toBeLessThanOrEqual(60);
    // the name still shows its start and the weight is kept on screen (see MOB-15)
    await expectNoHorizontalOverflow(page);
    // exercise delete
    const ex = await sizes('#exercise-list [title=Delete], .exercise-entry [title=Delete]');
    expect(ex.length).toBeGreaterThan(0);
    for (const b of ex) { expect(b.w).toBeGreaterThanOrEqual(44); expect(b.h).toBeGreaterThanOrEqual(44); }
    // weigh-in delete
    await page.evaluate(() => openWeightHistory());
    const wd = await sizes('#weight-history-list [title=Delete]');
    expect(wd.length).toBe(2);
    for (const b of wd) { expect(b.w).toBeGreaterThanOrEqual(44); expect(b.h).toBeGreaterThanOrEqual(44); }
    const rowH = await page.locator('#weight-history-list > div').first().evaluate(e => e.getBoundingClientRect().height);
    // Rows are as tall as their 44px Delete (plus the 1px line), so neighbouring Deletes never overlap
    expect(rowH, 'weigh-in row height (was about 40)').toBeLessThanOrEqual(45);
    const overlap = await page.locator('#weight-history-list [title=Delete]').evaluateAll(bs => bs[0].getBoundingClientRect().bottom - bs[1].getBoundingClientRect().top);
    expect(overlap, 'neighbouring weigh-in Delete buttons overlap').toBeLessThanOrEqual(0);
  });
});

test.describe('phone long names', () => {
  const LONG = 'Tesco0123456789012345678901234567890123456789012345678901234567890123456789012345678';
  test('a long name with no spaces wraps, and the logged weight stays visible', async ({ page }) => {
    const today = new Date().toLocaleDateString('en-CA');
    await seedWith(page, {
      mt_logs: [{ date: today, entries: [{ name: LONG, meal: 'Lunch', kcal: 100, protein: 1, carbs: 1, fat: 1, weight: 150 },
        { name: 'Tesco Finest Slow Cooked Beef Brisket With Smoked Paprika And Red Wine 400g', meal: 'Dinner', kcal: 100, protein: 1, carbs: 1, fat: 1, weight: 275 }] }],
      mt_custom_foods: [{ id: 'f1', name: LONG, kcal: 1, protein: 1, carbs: 1, fat: 1 }],
      mt_recipes: [{ id: 'r1', name: LONG, totalWeight: 100, totalNutrition: { kcal: 100, protein: 1, carbs: 1, fat: 1 },
        ingredients: [{ name: LONG, weight: 100, kcal: 100, protein: 1, carbs: 1, fat: 1 }] }],
    });
    await page.goto('/');
    // Today: the weight is on screen next to the macros, not behind the shortened name
    await expectNoHorizontalOverflow(page);
    for (const row of await page.locator('#food-log-list .log-entry').all()) {
      const w = row.locator('.log-macros');
      await expect(w).toContainText(/\d+g · P /);
      const b = await w.locator('span').boundingBox();
      expect(b.x, 'logged weight is on screen').toBeGreaterThanOrEqual(0);
      expect(b.x + b.width, 'logged weight is on screen').toBeLessThanOrEqual(page.viewportSize().width);
    }
    // Log Food > Search lists the saved food
    await openView(page, 'Log Food');
    await page.getByRole('button', { name: /Search/ }).click();
    await page.locator('#search-input').fill('Tesco0123');
    await expect(page.locator('#search-results .result-name').first()).toContainText('Tesco0123');
    await expectNoHorizontalOverflow(page);
    // Recipes list and the Edit Recipe sheet
    await openView(page, 'Recipes');
    await expectNoHorizontalOverflow(page);
    await page.evaluate(() => openEditRecipe(0));
    const m = await page.locator('#recipe-edit-modal .modal').evaluate(e => ({ sw: e.scrollWidth, cw: e.clientWidth }));
    expect(m.sw, 'Edit Recipe sheet scrolls sideways').toBeLessThanOrEqual(m.cw);
  });
});

test.describe('phone keyboards', () => {
  test('number fields ask for the right keyboard', async ({ page }) => {
    await seedReturningUser(page);
    await page.goto('/');
    const modes = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll('input[type=number]')].map(e => [e.id, e.getAttribute('inputmode')])));
    for (const id of ['weight-input', 'edit-weight', 'manual-protein', 'qa-fibre', 'ex-duration', 'set-protein', 'weight-today-input']) expect(modes[id], id).toMatch(/^(decimal|numeric)$/);
    // Fields that take decimals (kcal and mg too: they are read with parseFloat) get a decimal point
    for (const id of ['weight-input', 'manual-protein', 'qa-fibre', 'edit-kcal', 'weight-today-input', 'manual-kcal', 'qa-kcal', 'ai-res-kcal', 'manual-sodium', 'qa-cholesterol']) expect(modes[id], id).toBe('decimal');
    for (const id of ['ex-duration', 'set-kcal', 'water-custom-input', 'if-custom-hours']) expect(modes[id], id).toBe('numeric');
    expect(Object.entries(modes).filter(([id, m]) => !m && id !== 'ob-custom-adj-input')).toEqual([]);
  });

  test('Enter in a sheet does what its button does, once, with the same checks', async ({ page }) => {
    const today = new Date().toLocaleDateString('en-CA');
    const f = name => ({ name, meal: 'Lunch', kcal: 100, protein: 1, carbs: 1, fat: 1, weight: 100 });
    await seedWith(page, { mt_logs: [{ date: today, entries: [f('Apple'), f('Bread')] }] });
    await page.goto('/');
    const entries = () => stored(page, 'mt_logs').then(l => (l && l[0] ? l[0].entries : []));
    // Weight sheet: two quick Enters add one entry
    await page.evaluate(() => showWeightModal({ name: 'Rice', kcal: 130, protein: 3, carbs: 28, fat: 0.3 }));
    await page.fill('#weight-input', '150');
    await page.press('#weight-input', 'Enter');
    await page.press('#weight-input', 'Enter').catch(() => {});
    await expect(page.locator('#weight-modal')).not.toHaveClass(/\bopen\b/);
    expect((await entries()).filter(e => e.name === 'Rice').length).toBe(1);
    // Edit sheet: Enter saves, and the "out of date" check still stops it
    await page.locator('#food-log-list .log-entry').filter({ hasText: 'Bread' }).getByTitle('Edit').click();
    await page.evaluate(() => { const l = JSON.parse(localStorage.getItem('mt_logs')); l[0].entries[1].kcal = 999; localStorage.setItem('mt_logs', JSON.stringify(l)); });
    await page.fill('#edit-name', 'Bread X');
    await page.press('#edit-kcal', 'Enter');
    await expect(page.locator('#toast')).toContainText('out of date');
    await expect(page.locator('#edit-entry-modal')).toHaveClass(/\bopen\b/);
    expect((await entries()).map(e => e.name)).toEqual(['Apple', 'Bread', 'Rice']);
    await page.locator('#edit-entry-modal .modal-close').click();
    await page.locator('#food-log-list .log-entry').filter({ hasText: 'Bread' }).getByTitle('Edit').click();
    await page.waitForTimeout(450);
    await page.fill('#edit-name', 'Bread Y');
    await page.press('#edit-kcal', 'Enter');
    await expect(page.locator('#edit-entry-modal')).not.toHaveClass(/\bopen\b/);
    expect((await entries()).map(e => e.name)).toContain('Bread Y');
    // Quick Add: Enter logs it; Manual: Enter logs without saving a food
    await openView(page, 'Log Food');
    await page.getByRole('button', { name: /Quick/ }).click();
    await page.fill('#qa-name', 'QA snack'); await page.fill('#qa-kcal', '250'); await page.fill('#qa-protein', '1'); await page.fill('#qa-carbs', '1'); await page.fill('#qa-fat', '1');
    await page.press('#qa-fat', 'Enter');
    await expect.poll(async () => (await entries()).some(e => e.name === 'QA snack')).toBe(true);
    // Enter in a search box still searches (its own handler), and in a pan weight box does nothing
    await page.getByRole('button', { name: /Search/ }).click();
    await page.fill('#search-input', 'zzzz');
    await page.press('#search-input', 'Enter');
    expect((await entries()).length).toBe(4);
  });
});

test.describe('Ko-fi card', () => {
  const shown = (page, id) => page.locator(id).evaluate(e => getComputedStyle(e).display !== 'none');
  test('never floats over content on a phone or tablet, and a dismissal is remembered for 30 days', async ({ page }, testInfo) => {
    test.skip(!onSizingPhone(testInfo), 'sets its own screen sizes');
    await seedReturningUser(page);
    await page.goto('/');
    for (const [w, h] of [[320, 568], [390, 844], [844, 390], [768, 1024], [1023, 768], [1366, 500]]) {
      await page.setViewportSize({ width: w, height: h });
      expect(await shown(page, '#kofi-overlay'), `floating card at ${w}x${h}`).toBe(false);
      expect(await shown(page, '#kofi-mobile-card'), `inline card at ${w}x${h}`).toBe(true);
      expect(await page.locator('#kofi-mobile-card').evaluate(e => getComputedStyle(e).position), 'inline card is in the page flow').toBe('static');
    }
    // Desktop: the floating card shows in the sidebar, clear of the nav buttons
    await page.setViewportSize({ width: 1440, height: 900 });
    expect(await shown(page, '#kofi-overlay')).toBe(true);
    expect(await shown(page, '#kofi-mobile-card')).toBe(false);
    const gap = await page.evaluate(() => document.getElementById('kofi-overlay').getBoundingClientRect().top - document.querySelector('nav button:last-child').getBoundingClientRect().bottom);
    expect(gap).toBeGreaterThan(0);
    // Dismiss: gone now, still gone after a reload, and a stored time
    expect(await page.evaluate(() => localStorage.getItem('mt_kofi_dismissed'))).toBeNull();
    await page.locator('#kofi-overlay .kofi-close').click();
    expect(await shown(page, '#kofi-overlay')).toBe(false);
    expect(Number(await page.evaluate(() => localStorage.getItem('mt_kofi_dismissed')))).toBeGreaterThan(Date.now() - 60_000);
    await page.reload();
    expect(await shown(page, '#kofi-overlay')).toBe(false);
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await shown(page, '#kofi-mobile-card')).toBe(false);
    // 31 days later it is offered again; 29 days later it is not
    for (const [days, again] of [[29, false], [31, true]]) {
      await page.evaluate(d => localStorage.setItem('mt_kofi_dismissed', String(Date.now() - d * 86400000)), days);
      await page.reload();
      expect(await shown(page, '#kofi-mobile-card'), `${days} days after`).toBe(again);
    }
    // It is a preference, not backup data: Export leaves it out, Clear All Data removes it
    await page.evaluate(() => localStorage.setItem('mt_kofi_dismissed', String(Date.now())));
    await openDataSection(page);
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export JSON' }).click()]);
    const file = testInfo.outputPath('kofi-backup.json');
    await download.saveAs(file);
    expect(fs.readFileSync(file, 'utf8')).not.toContain('kofi');
    page.on('dialog', d => d.accept());
    await Promise.all([page.waitForEvent('load'), page.getByRole('button', { name: 'Clear All Data' }).click()]);
    expect(await page.evaluate(() => localStorage.getItem('mt_kofi_dismissed'))).toBeNull();
  });
});

test('tapping the label text shown after a label scan says "Copied" instead of throwing an error', async ({ page }, testInfo) => {
  test.skip(!onSizingPhone(testInfo), 'does not depend on screen size');
  await seedReturningUser(page);
  await page.goto('/');
  await page.evaluate(() => {
    document.getElementById('ocr-raw-output').style.display = 'block';
    document.getElementById('ocr-raw-text').value = 'Energy 1046kJ / 250kcal';
  });
  await page.locator('#ocr-raw-text').evaluate(e => e.click()); // any uncaught error fails the test (see pageErrors)
  await expect(page.locator('#toast')).toContainText('Copied');
});

test('the page avoids newer syntax that stops old iPhones and Android browsers (inset, ?., ??)', async ({}, testInfo) => {
  test.skip(testInfo.project.name !== 'android-galaxy-s8', 'reads the source only');
  const lines = fs.readFileSync(require('path').join(__dirname, '..', 'index.html'), 'utf8').split('\n');
  const hits = [];
  lines.forEach((l, i) => {
    if (/^\s*(\/\/|\*|\/\*)/.test(l)) return;
    if (/[\w)\]]\?\.[\w[(]/.test(l) || /\?\? /.test(l) || /(^|[\s;"'{])inset:\s*[\d-]/.test(l)) hits.push(`line ${i + 1}: ${l.trim().slice(0, 80)}`);
  });
  expect(hits).toEqual([]);
});

// ─── Keeping data on iPhone, and installing ─────────────────────────────────
// Not about screen size: these run on one phone project and set the browser they pretend to be.

const IPHONE_SAFARI = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const DESKTOP_CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const REAL_DATA = () => ({ mt_logs: [dayWith(new Date().toLocaleDateString('en-CA'), 300)] });

// navigator.storage as a browser that answers persisted() with `persisted` and persist() with `grant`
// grant: true (agrees), false (says no) or 'never' (leaves the question open, as Firefox does
// while its own prompt waits for the person)
async function mockKeepData(page, persisted, grant) {
  await page.addInitScript(({ persisted, grant }) => {
    window.__persistCalls = 0;
    window.__persisted = persisted;
    // On the prototype, so the stand-in also takes effect in Safari (WebKit)
    const target = window.StorageManager ? StorageManager.prototype : navigator.storage;
    Object.defineProperty(target, 'persisted', { configurable: true, value: () => Promise.resolve(window.__persisted) });
    Object.defineProperty(target, 'persist', { configurable: true, value: () => {
      window.__persistCalls++;
      if (grant === 'never') return new Promise(() => {});
      if (grant) window.__persisted = true;
      return Promise.resolve(window.__persisted);
    } });
  }, { persisted, grant });
}
// The installed app: navigator.standalone (iOS) and display-mode: standalone
async function mockStandalone(page) {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'standalone', { configurable: true, value: true });
    const mm = window.matchMedia.bind(window);
    window.matchMedia = q => q.includes('display-mode: standalone') ? { matches: true, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} } : mm(q);
  });
}
const noticeShown = page => page.locator('#ios-storage-notice').isVisible();

test.describe('keeping data and installing', () => {
  test.beforeEach(async ({}, testInfo) => {
    test.skip(!onEnginePhone(testInfo), 'does not depend on screen size');
  });

  test.describe('in Safari on an iPhone', () => {
    test.use({ userAgent: IPHONE_SAFARI });

    test('the storage notice shows once for someone with data, and a dismissal is remembered', async ({ page }, testInfo) => {
      await seedWith(page, REAL_DATA());
      await page.goto('/');
      const notice = page.locator('#ios-storage-notice');
      await expect(notice).toBeVisible();
      await expect(notice).toContainText('Safari can delete a website\'s saved data if you use Safari for 7 days without using that website.');
      await expect(notice).toContainText('may open empty');
      // Shown once: not on the next launch, even without a tap on Dismiss
      await page.reload();
      await page.waitForTimeout(200);
      expect(await noticeShown(page)).toBe(false);
      // 91 days later it comes back; 89 days later it does not
      for (const [days, again] of [[89, false], [91, true]]) {
        await page.evaluate(d => localStorage.setItem('mt_ios_storage_notice', String(Date.now() - d * 86400000)), days);
        await page.reload();
        await page.waitForTimeout(200);
        expect(await noticeShown(page), `${days} days later`).toBe(again);
      }
      // Its Export button makes a backup and the notice goes, remembered across reloads
      const [download] = await Promise.all([page.waitForEvent('download'), notice.getByRole('button', { name: 'Export backup' }).click()]);
      await download.saveAs(testInfo.outputPath('notice-backup.json'));
      await expect(notice).toBeHidden();
      expect(Number(await page.evaluate(() => localStorage.getItem('mt_last_export')))).toBeGreaterThan(Date.now() - 60_000);
      await page.reload();
      await page.waitForTimeout(200);
      expect(await noticeShown(page)).toBe(false);
      // Dismiss also hides it and is remembered
      await page.evaluate(() => localStorage.setItem('mt_ios_storage_notice', String(Date.now() - 100 * 86400000)));
      await page.reload();
      await notice.getByRole('button', { name: 'Dismiss' }).click();
      await expect(notice).toBeHidden();
      await page.reload();
      await page.waitForTimeout(200);
      expect(await noticeShown(page)).toBe(false);
    });

    test('no notice for a new user, in the installed app, or during the tour', async ({ page }) => {
      // New user: the welcome screen, no notice, nothing stored for it
      await page.goto('/');
      await expect(page.locator('#tour-welcome-backdrop')).toHaveClass(/\bopen\b/);
      await page.waitForTimeout(200);
      expect(await noticeShown(page)).toBe(false);
      // Mid-tour: the demo records are data, but this is not the person's own
      await page.getByRole('button', { name: 'Start Tour' }).click();
      await expect(page.locator('#tour-overlay')).toHaveClass(/\bactive\b/);
      await page.evaluate(() => maybeShowIOSStorageNotice());
      expect(await noticeShown(page)).toBe(false);
      expect(await page.evaluate(() => localStorage.getItem('mt_ios_storage_notice'))).toBeNull();
      // A returning user who starts the tour again: the notice goes away
      await page.evaluate(() => { localStorage.clear(); sessionStorage.clear(); });
      await seedWith(page, REAL_DATA());
      await page.reload();
      await expect(page.locator('#ios-storage-notice')).toBeVisible();
      await openView(page, 'Settings');
      await page.getByRole('button', { name: /Take the tour again/ }).click();
      expect(await noticeShown(page)).toBe(false);
    });

    test('the installed iPhone app never shows the notice', async ({ page }) => {
      await mockStandalone(page);
      await seedWith(page, REAL_DATA());
      await page.goto('/');
      await page.waitForTimeout(300);
      expect(await noticeShown(page)).toBe(false);
    });

    test('Settings gives the real iPhone install steps with the export-first advice', async ({ page }) => {
      await seedWith(page, REAL_DATA());
      await page.goto('/');
      await openDataSection(page);
      const row = page.locator('#install-row');
      await expect(row).toContainText('tap the Share button, then choose “Add to Home Screen”.');
      await expect(row).toContainText('so it may open empty. If you have logged anything here, export a backup first');
      await expect(row.getByRole('button')).toHaveCount(0);
    });

    test('Settings says whether the browser keeps the data and when the last backup was exported', async ({ page }, testInfo) => {
      await mockKeepData(page, false, true);
      await seedWith(page, REAL_DATA());
      await page.goto('/');
      await openDataSection(page);
      await expect(page.locator('#storage-keep-line')).toHaveText('Your browser hasn\'t agreed to keep Macrolog\'s data, so it can clear it, for example when the device is short of space. Safari can also delete it if you use Safari for 7 days without using Macrolog.');
      await expect(page.locator('#storage-backup-line')).toHaveText('No backup recorded yet on this device.');
      // Asking from Settings is the person's own choice; here the browser agrees
      expect((await page.getByRole('button', { name: 'Ask browser to keep data' }).boundingBox()).height, 'a full-size tap target').toBeGreaterThanOrEqual(44);
    await page.getByRole('button', { name: 'Ask browser to keep data' }).click();
      await expect(page.locator('#storage-keep-line')).toHaveText('Your browser has agreed to keep Macrolog\'s data on this device. Even so, Safari can also delete it if you use Safari for 7 days without using Macrolog.');
      await expect(page.getByRole('button', { name: 'Ask browser to keep data' })).toBeHidden();
      const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export JSON' }).click()]);
      await download.saveAs(testInfo.outputPath('settings-backup.json'));
      await expect(page.locator('#storage-backup-line')).toHaveText(/^Last backup exported on this device: .*\d{2}:\d{2}.*\.$/);
      await page.reload();
      await openDataSection(page);
      await expect(page.locator('#storage-backup-line')).toHaveText(/^Last backup exported on this device: /);
    });
  });

  test('Install in Settings uses the browser\'s own offer, and the browser\'s banner is not blocked', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name.startsWith('iphone'), 'an iPhone takes the iPhone path, tested in "in Safari on an iPhone"');
    await seedReturningUser(page);
    await page.goto('/');
    await openDataSection(page);
    const row = page.locator('#install-row');
    // Before the browser offers to install: the menu, never "your browser can't"
    await expect(row).toHaveText('To install, open your browser\'s menu and look for “Install app” or “Add to Home screen”. Not every browser offers this.');
    const prevented = await page.evaluate(() => {
      const e = new Event('beforeinstallprompt', { cancelable: true });
      e.prompt = () => { window.__prompted = (window.__prompted || 0) + 1; return Promise.resolve(); };
      e.userChoice = Promise.resolve({ outcome: 'dismissed' });
      window.dispatchEvent(e);
      return e.defaultPrevented;
    });
    expect(prevented, 'the browser\'s own install offer is left alone').toBe(false);
    await row.getByRole('button', { name: 'Install app' }).click();
    expect(await page.evaluate(() => window.__prompted)).toBe(1);
    // An offer can be used once; afterwards the menu steps show again
    await expect(row.getByRole('button')).toHaveCount(0);
    await expect(row).toContainText('open your browser\'s menu');
  });

  test('the tour\'s last step never says the browser cannot install', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name.startsWith('iphone'), 'an iPhone takes the iPhone path, tested in "in Safari on an iPhone"');
    await page.goto('/');
    await page.evaluate(() => { document.getElementById('tour-welcome-backdrop').classList.remove('open'); tourStep = TOUR_STEPS.length - 1; tourShowStep(); });
    const widget = page.locator('.tour-install-widget');
    await expect(widget).toContainText('open your browser\'s menu and look for “Install app”');
    await expect(widget).not.toContainText('support');
    // The offer arrives while the step is showing: the button appears
    await page.evaluate(() => {
      const e = new Event('beforeinstallprompt');
      e.prompt = () => Promise.resolve();
      e.userChoice = Promise.resolve({ outcome: 'accepted' });
      window.dispatchEvent(e);
    });
    await expect(widget.getByRole('button', { name: /Install App/ })).toBeVisible();
    await page.evaluate(() => tourFinish());
  });

  test('the installed app shows no install entry', async ({ page }) => {
    await mockStandalone(page);
    await seedReturningUser(page);
    await page.goto('/');
    await openDataSection(page);
    await expect(page.locator('#install-row')).toBeEmpty();
  });

  test('the manifest is valid, has real PNG icons of the right sizes, and does not lock rotation', async ({ page, request }) => {
    const res = await request.get('/manifest.json');
    expect(res.status()).toBe(200);
    const manifest = JSON.parse(await res.text());
    expect(manifest.orientation).toBeUndefined();
    expect(manifest.id).toBe('/');
    const pngSize = async path => {
      const r = await request.get('/' + path);
      expect(r.status(), path).toBe(200);
      const b = await r.body();
      expect(b.subarray(1, 4).toString(), path + ' is a PNG').toBe('PNG');
      expect(b.length, path + ' is small').toBeLessThan(40_000);
      return b.readUInt32BE(16) + 'x' + b.readUInt32BE(20);
    };
    expect(manifest.icons.map(i => [i.src, i.type, i.purpose])).toEqual([
      ['icon-192.png', 'image/png', 'any'], ['icon-512.png', 'image/png', 'any'], ['icon-maskable-512.png', 'image/png', 'maskable']]);
    for (const icon of manifest.icons) expect(await pngSize(icon.src)).toBe(icon.sizes);
    await page.goto('/');
    const apple = await page.locator('link[rel="apple-touch-icon"]').getAttribute('href');
    expect(await pngSize(apple)).toBe('180x180');
  });

  test('the status-bar colour follows the chosen theme', async ({ page }) => {
    await seedReturningUser(page);
    await page.emulateMedia({ colorScheme: 'light' });
    await page.goto('/');
    const color = () => page.locator('meta[name="theme-color"]').getAttribute('content');
    expect(await color()).toBe('#0f0f13'); // dark is the default
    for (const [theme, want] of [['light', '#f5f5f7'], ['auto', '#f5f5f7'], ['dark', '#0f0f13']]) {
      await page.evaluate(t => setTheme(t), theme);
      expect(await color(), theme).toBe(want);
    }
    await page.evaluate(() => setTheme('auto'));
    await page.emulateMedia({ colorScheme: 'dark' });
    await expect.poll(color).toBe('#0f0f13');
    await page.reload();
    expect(await color()).toBe('#0f0f13');
    await page.emulateMedia({ colorScheme: 'light' });
    await expect.poll(color).toBe('#f5f5f7');
  });

  test('no notice on Android or a desktop browser', async ({ browser }, testInfo) => {
    test.skip(testInfo.project.name.startsWith('iphone'), 'an iPhone takes the iPhone path, tested in "in Safari on an iPhone"');
    for (const ua of [undefined, DESKTOP_CHROME]) {
      const context = await browser.newContext(ua ? { userAgent: ua } : {});
      const violations = [];
      await watchCsp(context, violations);
      const page = await context.newPage();
      await seedWith(page, REAL_DATA());
      await page.goto('/');
      await page.waitForTimeout(300);
      expect(await noticeShown(page), ua || 'Android').toBe(false);
      expect(await page.evaluate(() => localStorage.getItem('mt_ios_storage_notice'))).toBeNull();
      expect(violations).toEqual([]);
      await context.close();
    }
  });

  test('the browser is asked to keep the data once, after a real save, and a no is respected', async ({ page }, testInfo) => {
    await mockKeepData(page, false, false);
    await seedReturningUser(page);
    await page.goto('/');
    await page.waitForTimeout(200);
    expect(await page.evaluate(() => window.__persistCalls), 'not on load').toBe(0);
    await quickAdd(page, SNACK);
    await expect.poll(() => page.evaluate(() => localStorage.getItem('mt_persist_asked'))).toBe('denied');
    expect(await page.evaluate(() => window.__persistCalls)).toBe(1);
    await page.reload();
    await quickAdd(page, { ...SNACK, name: 'Second snack' });
    await page.waitForTimeout(200);
    expect(await page.evaluate(() => window.__persistCalls), 'a no is not asked again').toBe(0);
    await openDataSection(page);
    // On an iPhone the line also gives Safari's own 7-day rule
    const safari = testInfo.project.name.startsWith('iphone') ? ' Safari can also delete it if you use Safari for 7 days without using Macrolog.' : '';
    await expect(page.locator('#storage-keep-line')).toHaveText('Your browser hasn\'t agreed to keep Macrolog\'s data, so it can clear it, for example when the device is short of space.' + safari);
  });

  test('a request the browser leaves unanswered is not made again with every save', async ({ page }) => {
    await mockKeepData(page, false, 'never');
    await seedReturningUser(page);
    await page.goto('/');
    await quickAdd(page, SNACK);
    await expect.poll(() => page.evaluate(() => window.__persistCalls)).toBe(1);
    expect(await page.evaluate(() => localStorage.getItem('mt_persist_asked'))).toBe('asked');
    await quickAdd(page, { ...SNACK, name: 'Second snack' });
    await page.waitForTimeout(200);
    expect(await page.evaluate(() => window.__persistCalls), 'not asked again on the next save').toBe(1);
    await page.reload();
    await quickAdd(page, { ...SNACK, name: 'Third snack' });
    await page.waitForTimeout(200);
    expect(await page.evaluate(() => window.__persistCalls), 'not asked again after the reload').toBe(0);
    await openDataSection(page);
    await expect(page.getByRole('button', { name: 'Ask browser to keep data' }), 'the person can still ask from Settings').toBeVisible();
  });

  // 'asked': the tab's request was never answered (Firefox waits for the person)
  for (const inTab of ['denied', 'asked']) {
    test(`a request made in the browser tab ('${inTab}') does not stop the installed app asking once`, async ({ page }) => {
      await mockKeepData(page, false, false);
      await mockStandalone(page);
      await seedReturningUser(page);
      await page.addInitScript(v => { if (!sessionStorage.getItem('mt_t_pref')) { sessionStorage.setItem('mt_t_pref', '1'); localStorage.setItem('mt_persist_asked', v); } }, inTab);
      await page.goto('/');
      await quickAdd(page, SNACK);
      await expect.poll(() => page.evaluate(() => localStorage.getItem('mt_persist_asked'))).toBe('denied-app');
      expect(await page.evaluate(() => window.__persistCalls)).toBe(1);
      await page.reload();
      await quickAdd(page, { ...SNACK, name: 'Second snack' });
      await page.waitForTimeout(200);
      expect(await page.evaluate(() => window.__persistCalls), 'asked once in the app, then never again').toBe(0);
    });
  }

  test.describe('in Safari on a Mac', () => {
    test.use({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15' });
    test('Settings names Add to Dock and shows no Safari notice', async ({ page }) => {
      await seedWith(page, REAL_DATA());
      await page.goto('/');
      await openDataSection(page);
      await expect(page.locator('#install-row')).toHaveText('To install in Safari on a Mac (macOS Sonoma or later), choose File › Add to Dock.');
      expect(await noticeShown(page)).toBe(false);
    });
  });

  test('the new flags are device preferences: a new user is still new, export leaves them out, Clear All Data removes them', async ({ page }, testInfo) => {
    await page.addInitScript(() => {
      if (sessionStorage.getItem('mt_test_seeded')) return;
      sessionStorage.setItem('mt_test_seeded', '1');
      localStorage.setItem('mt_last_export', String(Date.now()));
      localStorage.setItem('mt_persist_asked', 'denied');
      localStorage.setItem('mt_ios_storage_notice', String(Date.now()));
    });
    await page.goto('/');
    await expect(page.locator('#tour-welcome-backdrop')).toHaveClass(/\bopen\b/);
    expect(await page.evaluate(() => hasExistingUserData())).toBe(false);
    await page.getByRole('button', { name: 'Skip Tutorial' }).click();
    await page.evaluate(() => { if (typeof closeTDEEWizard === 'function') closeTDEEWizard(); });
    await openDataSection(page);
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export JSON' }).click()]);
    const file = testInfo.outputPath('flags-backup.json');
    await download.saveAs(file);
    const text = fs.readFileSync(file, 'utf8');
    for (const k of ['last_export', 'persist_asked', 'ios_storage_notice', 'lastExport']) expect(text).not.toContain(k);
    page.on('dialog', d => d.accept());
    await Promise.all([page.waitForEvent('load'), page.getByRole('button', { name: 'Clear All Data' }).click()]);
    expect(await page.evaluate(() => ['mt_last_export', 'mt_persist_asked', 'mt_ios_storage_notice'].map(k => localStorage.getItem(k)))).toEqual([null, null, null]);
  });
});

// ─── Keyboard and screen readers ─────────────────────────────────────────────

// Today's log has two entries, and there is a saved food and a recipe.
async function seedA11y(page) {
  await page.addInitScript(targets => {
    if (sessionStorage.getItem('mt_test_seeded')) return;
    sessionStorage.setItem('mt_test_seeded', '1');
    const d = new Date(), p = n => String(n).padStart(2, '0');
    const today = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
    localStorage.setItem('mt_tour_complete', '1');
    localStorage.setItem('mt_onboarding_offered', '1');
    localStorage.setItem('mt_settings', JSON.stringify(targets));
    localStorage.setItem('mt_logs', JSON.stringify([{ date: today, notes: '', entries: [
      { id: 'a1', name: 'Porridge oats', meal: 'Breakfast', kcal: 300, protein: 10, carbs: 50, fat: 6, weight: 80 },
      { id: 'a2', name: 'Banana', meal: 'Snacks', kcal: 90, protein: 1, carbs: 23, fat: 0, weight: 100 }] }]));
    localStorage.setItem('mt_custom_foods', JSON.stringify([{ id: 'c1', name: 'My oats', kcal: 370, protein: 12, carbs: 60, fat: 7 }]));
    localStorage.setItem('mt_recipes', JSON.stringify([{ id: 'r1', name: 'Chilli', totalWeight: 1200, ingredients: [],
      totalNutrition: { kcal: 1500, protein: 120, carbs: 100, fat: 50 } }]));
  }, TARGETS);
}

// Where keyboard focus is, and the dialog (if any) it is in
function focusAt(page) {
  return page.evaluate(() => {
    const a = document.activeElement;
    const d = a && a.closest('[role="dialog"]');
    const ids = d && (d.getAttribute('aria-labelledby') || '').split(' ').filter(Boolean);
    return {
      inDialog: !!d,
      dialog: d ? (d.getAttribute('aria-label') || ids.map(i => document.getElementById(i).textContent).join(' ')).trim() : null,
      modal: d ? d.getAttribute('aria-modal') : null,
      label: a === document.body ? 'BODY' : (a.getAttribute('aria-label') || a.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 50),
    };
  });
}

// Opened with Enter on `opener`: focus moves into a named modal dialog, Tab and Shift+Tab never
// leave it, the page behind is hidden from screen readers, Escape closes it and focus is back.
async function expectKeyboardDialog(page, opener, name, what) {
  await opener.focus();
  await page.keyboard.press('Enter');
  let f = await focusAt(page);
  expect(f.inDialog, `${what}: focus moved into the dialog`).toBe(true);
  expect(f.modal, what).toBe('true');
  expect(f.dialog, what).toContain(name);
  expect(await page.locator('#view-today').getAttribute('aria-hidden'), `${what}: page behind hidden`).toBe('true');
  for (const key of ['Tab', 'Tab', 'Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab']) {
    for (let i = 0; i < 6; i++) {
      await page.keyboard.press(key);
      f = await focusAt(page);
      expect(f.inDialog, `${what}: ${key} stayed in the dialog (at "${f.label}")`).toBe(true);
    }
  }
  await page.keyboard.press('Escape');
  await expect.poll(() => page.evaluate(() => overlayStack.length), what).toBe(0);
  await expect(opener, `${what}: focus is back on the opener`).toBeFocused();
  expect(await page.locator('#view-today').getAttribute('aria-hidden'), what).toBeNull();
}

// Presses Tab until focus is on something matching `sel`
async function tabUntil(page, sel, max = 150, key = 'Tab') {
  const trail = [];
  for (let i = 0; i < max; i++) {
    await page.keyboard.press(key);
    const at = await page.evaluate(q => {
      const a = document.activeElement;
      return { hit: a.matches(q), name: a === document.body ? 'BODY' : a.tagName.toLowerCase() + (a.id ? '#' + a.id : '') + ' "' + (a.getAttribute('aria-label') || a.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 20) + '"' };
    }, sel);
    if (at.hit) return true;
    trail.push(at.name);
  }
  // Where Tab went instead, for the failure message
  test.info().annotations.push({ type: 'Tab went to', description: [...new Set(trail)].join(', ') });
  console.log(`Tab never reached ${sel}; it went to: ${[...new Set(trail)].join(', ')}`);
  return false;
}

test.describe('keyboard and screen readers', () => {
  test.beforeEach(async ({ page }, testInfo) => {
    test.skip(!onEnginePhone(testInfo), 'does not depend on screen size');
    await seedA11y(page);
    await page.goto('/');
    await page.keyboard.press('Tab'); // keyboard user from here on
  });

  test('sheets are dialogs: focus goes in, Tab stays inside, Escape closes and focus comes back', async ({ page }) => {
    await expectKeyboardDialog(page, page.locator('button[onclick="showDatePicker()"]'), 'History', 'date sheet');
    await expectKeyboardDialog(page, page.locator('#food-log-list .log-entry').first().locator('button[title="Edit"]'), 'Edit Entry', 'edit entry');
    await expectKeyboardDialog(page, page.locator('#view-today').getByRole('button', { name: /Targets/ }), 'Edit Targets', 'targets');
    // Nested: a recipe's ingredient sheet goes back to its button in the recipe sheet, then to "+ New"
    await openView(page, 'Recipes');
    const add = page.locator('button[onclick="openCreateRecipe()"]');
    await add.focus();
    await page.keyboard.press('Enter');
    const search = page.locator('#recipe-edit-modal button[onclick="addRecipeIngredient(\'manual\')"]');
    await search.focus();
    await page.keyboard.press('Enter');
    expect((await focusAt(page)).dialog).toContain('Add Ingredient');
    await page.keyboard.press('Escape');
    await expect(search).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(add).toBeFocused();
    // One sheet straight after another: Log opens the weight sheet, which goes back to Log
    await openView(page, 'Log Food');
    await page.locator('#view-log .tabs').getByRole('button', { name: /Manual/ }).click();
    await page.keyboard.press('Tab');
    for (const [id, v] of [['manual-name', 'Toast'], ['manual-kcal', '250'], ['manual-protein', '8'], ['manual-carbs', '40'], ['manual-fat', '5']]) await page.fill('#' + id, v);
    const logOnly = page.locator('#log-manual').getByRole('button', { name: 'Log', exact: true });
    await logOnly.focus();
    await page.keyboard.press('Enter');
    expect((await focusAt(page)).inDialog).toBe(true);
    await page.keyboard.press('Escape');
    await expect(logOnly).toBeFocused();
  });

  test('Tab reaches rows, days, recipes, wizard choices and Settings sections, and Enter or Space works', async ({ page }) => {
    // Today: the macro rows and the card's own way to Macro History
    expect(await tabUntil(page, '#macro-bars .bar-row, .bar-row'), 'a macro row').toBe(true);
    await page.keyboard.press('Enter');
    await expect(page.locator('#macro-breakdown-modal [role="dialog"]')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect.poll(() => page.evaluate(() => !!document.activeElement.closest('.bar-row')), 'focus back on the row').toBe(true);
    // The card's own way to Macro History comes before its rows, so back from the row. (Tab onwards
    // only gets there by going round past the end of the page, which Firefox does not do.)
    expect(await tabUntil(page, '#dashboard-card .sr-only-focusable', 20, 'Shift+Tab'), 'Macro history').toBe(true);
    await page.keyboard.press('Enter');
    await expect(page.locator('#view-history')).toHaveClass(/\bopen\b/);
    await page.keyboard.press('Escape');
    // A calendar day, chosen with Space
    await page.locator('button[onclick="showDatePicker()"]').focus();
    await page.keyboard.press('Enter');
    expect(await tabUntil(page, '#date-modal .cal-day:not(.today)[role="button"]'), 'a calendar day').toBe(true);
    const day = await page.evaluate(() => document.activeElement.getAttribute('onclick').match(/'(.+)'/)[1]);
    await page.keyboard.press(' ');
    await expect.poll(() => page.evaluate(() => viewingDate)).toBe(day);
    // A search result opens the weight sheet
    await openView(page, 'Log Food');
    await page.locator('#view-log .tabs').getByRole('button', { name: /Search/ }).click();
    await page.fill('#search-input', 'My oats');
    await expect(page.locator('#search-results .result-item').first()).toBeVisible();
    await page.locator('#search-input').focus();
    expect(await tabUntil(page, '#search-results .result-item'), 'a search result').toBe(true);
    await page.keyboard.press('Enter');
    await expect(page.locator('#weight-modal')).toHaveClass(/\bopen\b/);
    await page.keyboard.press('Escape');
    // A recipe. The menu is chosen from the keyboard, which moves focus to the page's heading, so Tab
    // goes on into the page (from a menu button left focused by a tap, Tab only reaches the page by
    // going round past the end, which Firefox does not do)
    const openViewByKey = async label => {
      await navButton(page, label).focus();
      await page.keyboard.press('Enter');
      const view = page.locator(`#view-${VIEWS.find(x => x.nav === label).view}`);
      await expect(view).toHaveClass(/\bactive\b/);
      await expect(view.locator('[aria-level="1"]').first()).toBeFocused();
    };
    await openViewByKey('Recipes');
    expect(await tabUntil(page, '.recipe-card [role="button"]'), 'a recipe').toBe(true);
    await page.keyboard.press('Enter');
    await expect(page.locator('#recipe-log-modal')).toHaveClass(/\bopen\b/);
    await page.keyboard.press('Escape');
    // Settings: the three folded sections
    await openViewByKey('Settings');
    // Each opened section's own controls come next, before the next section
    const inside = { 'appearance-body': ['#theme-btn-light', 'theme button'], 'data-body': ['button[onclick*="exportData"]', 'Export JSON'] };
    for (const body of ['custom-foods-list', 'appearance-body', 'data-body']) {
      const header = page.locator(`#${body}`).locator('xpath=..').locator('[role="button"][aria-expanded]').first();
      expect(await tabUntil(page, `[aria-expanded]:not(button)`) && await header.evaluate(h => h === document.activeElement), body).toBe(true);
      await page.keyboard.press('Enter');
      await expect(page.locator('#' + body)).toBeVisible();
      await expect(header).toHaveAttribute('aria-expanded', 'true');
      if (inside[body]) expect(await tabUntil(page, inside[body][0]), inside[body][1]).toBe(true);
    }
    // Wizard choices
    await page.evaluate(() => {
      openTDEEWizard();
      document.querySelectorAll('.onboarding-step').forEach(s => s.classList.remove('active'));
      document.getElementById('ob-step-2').classList.add('active');
    });
    expect(await tabUntil(page, '.activity-option[data-mult="1.55"]'), 'an activity').toBe(true);
    await page.keyboard.press(' ');
    await expect(page.locator('.activity-option[data-mult="1.55"]')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.activity-option[data-mult="1.2"]')).toHaveAttribute('aria-pressed', 'false');
    expect(await page.evaluate(() => obActivityMult)).toBe(1.55);
  });

  test('every field on every view and sheet has a name of its own, not just a placeholder', async ({ page }) => {
    const unnamed = new Set(), seen = new Set();
    const steps = [
      () => openView(page, 'Log Food'),
      () => page.evaluate(() => ['scan', 'search', 'manual', 'quickadd', 'ai'].forEach((t, i) => switchLogTab(t, document.querySelectorAll('#view-log .tab')[i]))),
      () => page.evaluate(() => { switchView('settings'); toggleSavedFoods(); toggleAppearance(); toggleData(); }),
      () => page.evaluate(() => { switchView('fasting'); openTDEEWizard(); }),
      () => page.evaluate(() => { closeTDEEWizard(); openEditEntry(todayKey(), 0); }),
      () => page.evaluate(() => { closeModal('edit-entry-modal'); openEditTargets(); }),
      () => page.evaluate(() => { closeModal('edit-targets-modal'); openExerciseModal(); }),
      () => page.evaluate(() => { closeModal('exercise-modal'); showWeightModal({ name: 'Oats', kcal: 370, protein: 12, carbs: 60, fat: 7 }); }),
      () => page.evaluate(() => { closeModal('weight-modal'); showRecipeOptions(0); }),
      () => page.evaluate(() => { closeModal('recipe-log-modal'); openCreateRecipe(); addRecipeIngredient('manual'); }),
    ];
    for (const step of [async () => {}, ...steps]) {
      await step();
      const fields = await page.evaluate(() => Array.from(document.querySelectorAll('input:not([type=hidden]):not([type=file]), select, textarea')).map(el => {
        const by = (el.getAttribute('aria-labelledby') || '').split(' ').filter(Boolean).map(i => (document.getElementById(i) || {}).textContent || '').join(' ');
        const name = (el.getAttribute('aria-label') || by || Array.from(el.labels || []).map(l => l.textContent).join(' ')).trim();
        return [el.id || el.outerHTML.slice(0, 60), name];
      }));
      for (const [id, name] of fields) { seen.add(id); if (name) unnamed.delete(id); else unnamed.add(id); }
    }
    expect(seen.size, 'fields checked').toBeGreaterThan(90);
    expect([...unnamed], 'fields with no name').toEqual([]);
    // A visible label now goes with its field: tapping it puts the cursor there
    await page.evaluate(() => { closeModal('ingredient-modal'); closeModal('recipe-edit-modal'); });
    await openView(page, 'Log Food');
    await page.evaluate(() => switchLogTab('manual', document.querySelectorAll('#view-log .tab')[2]));
    await page.locator('label[for="manual-kcal"]').click();
    await expect(page.locator('#manual-kcal')).toBeFocused();
    await expect(page.locator('#manual-kcal')).toHaveAttribute('aria-required', 'true');
  });

  test('Edit and Delete say which food, and symbol buttons have names', async ({ page }) => {
    const log = page.locator('#food-log-list');
    for (const name of ['Porridge oats', 'Banana']) {
      await expect(log.getByRole('button', { name: `Edit ${name}`, exact: true })).toHaveCount(1);
      await expect(log.getByRole('button', { name: `Delete ${name}`, exact: true })).toHaveCount(1);
    }
    await page.evaluate(() => showDatePicker());
    for (const name of ['Close', 'Previous month', 'Next month']) await expect(page.locator('#date-modal').getByRole('button', { name, exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    // Nothing on screen is a button with no name
    const unnamed = await page.evaluate(() => Array.from(document.querySelectorAll('button, [role="button"]'))
      .filter(b => b.getClientRects().length && !(b.getAttribute('aria-label') || b.textContent).trim()).map(b => b.outerHTML.slice(0, 80)));
    expect(unnamed).toEqual([]);
    // Today is the current page in the nav, headings and landmarks are there
    await expect(page.locator('nav[aria-label="Main"] button[aria-current="page"]')).toHaveText('Today');
    await expect(page.getByRole('main')).toHaveCount(1);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Today');
    await openView(page, 'Recipes');
    await expect(page.locator('nav button[aria-current="page"]')).toHaveText('Recipes');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Recipes');
  });

  test('choosing a page from the keyboard moves focus to its heading; with a tap it is read out', async ({ page }) => {
    await navButton(page, 'Trends').focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#view-trends [aria-level="1"]')).toBeFocused();
    await navButton(page, 'Settings').click();
    await expect(page.locator('#a11y-status')).toHaveText('Settings');
  });

  test('the live region reads out a confirmation politely and an error at once', async ({ page }) => {
    await openView(page, 'Log Food');
    await page.locator('#view-log .tabs').getByRole('button', { name: /Quick/ }).click();
    await page.locator('#log-quickadd').getByRole('button', { name: 'Add to Log' }).click();
    await expect(page.locator('#a11y-alert')).toHaveText(/./);
    expect(await page.locator('#a11y-alert').getAttribute('aria-live')).toBe('assertive');
    await page.fill('#qa-name', 'Apple');
    await page.fill('#qa-kcal', '52');
    await page.locator('#log-quickadd').getByRole('button', { name: 'Add to Log' }).click();
    await expect(page.locator('#a11y-status')).toHaveText('Added Apple');
    expect(await page.locator('#a11y-status').getAttribute('aria-live')).toBe('polite');
    // Loading states: a search says how it is going
    await page.locator('#view-log .tabs').getByRole('button', { name: /Search/ }).click();
    await page.fill('#search-input', 'My oats');
    await page.keyboard.press('Enter');
    await expect(page.locator('#a11y-status')).toHaveText(/\d+ results?$/);
  });

  test('a keyboard user sees a focus ring on fields and switches; a mouse user does not', async ({ page }) => {
    await openView(page, 'Log Food');
    await page.locator('#view-log .tabs').getByRole('button', { name: /Quick/ }).click();
    const ring = loc => loc.evaluate(el => getComputedStyle(el).outlineStyle + ' ' + getComputedStyle(el).outlineWidth);
    await page.locator('#qa-name').click();
    expect(await ring(page.locator('#qa-name')), 'mouse').toMatch(/^none/);
    await page.keyboard.press('Tab');
    expect(await ring(page.locator('#qa-kcal')), 'keyboard').toBe('solid 2px');
    await openView(page, 'Settings');
    const sw = page.locator('#view-settings .toggle-switch:visible input').first();
    await sw.focus();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Shift+Tab');
    expect(await sw.evaluate(el => getComputedStyle(el.nextElementSibling).outlineStyle)).toBe('solid');
  });
});

// Things that used to sit on top of each other: each now has its own place (measured by boxes)
test.describe('nothing sits on top of anything else', () => {
  const overlap = (a, b) => a && b && a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
  test.beforeEach(async ({ page }, testInfo) => {
    test.skip(!['android-pixel-7', 'android-narrow-320', 'iphone-se', 'firefox-android', ...COMPUTERS].includes(testInfo.project.name), 'small phones, one phone and a computer per engine');
    await seedA11y(page);
    await page.goto('/');
  });

  test('a message and the "new version is ready" button', async ({ page }) => {
    await page.evaluate(() => { showUpdateNotice(); toast('Added Porridge oats with a fairly long name to see it wrap'); });
    await page.waitForTimeout(400);
    const t = await page.locator('#toast').boundingBox(), n = await page.locator('#update-notice').boundingBox();
    expect(overlap(t, n), JSON.stringify({ t, n })).toBe(false);
    expect(t.y, 'toast still on screen').toBeGreaterThan(0);
  });

  test('the storage-full and damaged-data notices together', async ({ page }) => {
    await page.evaluate(() => ['data-problem-notice', 'storage-full-notice'].forEach(id => { document.getElementById(id).style.display = 'block'; }));
    const a = await page.locator('#data-problem-notice').boundingBox(), b = await page.locator('#storage-full-notice').boundingBox();
    expect(overlap(a, b), JSON.stringify({ a, b })).toBe(false);
    await expect(page.locator('#storage-full-notice').getByRole('button', { name: 'Dismiss' })).toBeInViewport();
    // One alone is where it always was
    await page.evaluate(() => { document.getElementById('data-problem-notice').style.display = 'none'; });
    expect(Math.round((await page.locator('#storage-full-notice').boundingBox()).y)).toBe(Math.round(a.y));
  });

  test('an Undo toast never covers a sheet\'s main button, and Undo still works', async ({ page }) => {
    await page.locator('#food-log-list').getByRole('button', { name: 'Delete Banana' }).click();
    await expect(page.locator('#toast .toast-action')).toBeVisible();
    const before = await page.locator('#toast .toast-action').boundingBox();
    for (const [open, sheet] of [
      [() => showWeightModal({ name: 'Oats', kcal: 370, protein: 12, carbs: 60, fat: 7 }), '#weight-modal'],
      [() => openEditEntry(todayKey(), 0), '#edit-entry-modal'],
      [() => openExerciseModal(), '#exercise-modal'],
    ]) {
      await page.evaluate(open);
      await page.waitForTimeout(350);
      const main = page.locator(`${sheet} [data-enter]`);
      await main.evaluate(b => b.scrollIntoView({ block: 'nearest' }));
      const u = await page.locator('#toast .toast-action').boundingBox(), m = await main.boundingBox();
      expect(overlap(u, m), `${sheet}: ${JSON.stringify({ u, m })}`).toBe(false);
      await expectNotCovered(main, `${sheet} main button`);
      await page.evaluate(() => closeTopOverlay());
    }
    expect(before.y, 'with no sheet open the toast stays at the bottom').toBeGreaterThan(page.viewportSize().height / 2);
    await page.evaluate(() => openExerciseModal());
    await page.locator('#toast .toast-action').click();
    await expect(page.locator('#toast')).toContainText('Restored');
    expect((await stored(page, 'mt_logs'))[0].entries.map(e => e.name)).toEqual(['Porridge oats', 'Banana']);
  });
});

// ─── Seeing: colour contrast, text size, charts and motion ───────────────────
const lum = hex => { const c = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(v => v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

test.describe('seeing: contrast', () => {
  test('the theme colours keep their contrast in Dark, Light and Auto on a light phone', async ({ page }, testInfo) => {
    test.skip(!onSizingPhone(testInfo), 'does not depend on screen size');
    await seedA11y(page);
    const vars = ['--bg', '--bg2', '--bg3', '--text', '--muted', '--accent', '--accent2', '--kcal', '--protein', '--carbs', '--fat', '--fibre', '--danger', '--sugar-warn', '--water', '--ok', '--border-ctl'];
    for (const [theme, scheme] of [['dark', 'dark'], ['light', 'light'], ['auto', 'light'], ['auto', 'dark']]) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.goto('/');
      await page.evaluate(t => applyTheme(t), theme);
      const v = await page.evaluate(names => { const s = getComputedStyle(document.documentElement); return Object.fromEntries(names.map(n => [n, s.getPropertyValue(n).trim()])); }, vars);
      const label = `${theme}/${scheme}`;
      // Text colours against every surface they are drawn on (4.5:1)
      const texts = ['--text', '--muted', '--accent2', '--kcal', '--protein', '--carbs', '--fat', '--fibre', '--danger', '--sugar-warn', '--water', '--ok'];
      const surfaces = ['--bg', '--bg2'];
      for (const t of texts) for (const s of surfaces) expect(ratio(v[t], v[s]), `${label} ${t} on ${s}`).toBeGreaterThanOrEqual(4.5);
      // Muted text and the lilac tab label also sit on the grey button/tab surface
      for (const t of ['--text', '--muted', '--accent2', '--water']) expect(ratio(v[t], v['--bg3']), `${label} ${t} on --bg3`).toBeGreaterThanOrEqual(4.5);
      // White button label on the accent
      expect(ratio('#ffffff', v['--accent']), `${label} white on accent`).toBeGreaterThanOrEqual(4.5);
      // Field outlines and switch tracks (3:1) and bar fills against their track
      for (const s of ['--bg', '--bg2']) expect(ratio(v['--border-ctl'], v[s]), `${label} field outline on ${s}`).toBeGreaterThanOrEqual(3);
      for (const t of ['--protein', '--carbs', '--fat', '--fibre', '--kcal']) expect(ratio(v[t], v['--bg3']), `${label} ${t} bar on its track`).toBeGreaterThanOrEqual(3);
    }
  });
});

// LAYOUT_PROBLEMS (what is wrong with the layout right now) is in helpers/layout.js

test.describe('seeing: text size', () => {
  test('text sizes follow the browser\'s font-size setting and are unchanged at the default', async ({ page }, testInfo) => {
    test.skip(!onSizingPhone(testInfo), 'does not depend on screen size');
    await seedA11y(page);
    await page.goto('/');
    // No font size in the stylesheet or in an inline style is in fixed pixels any more
    const fixed = await page.evaluate(() => {
      const out = [];
      for (const sheet of document.styleSheets) for (const r of sheet.cssRules) {
        if (r.style && /px/.test(r.style.getPropertyValue('font-size'))) out.push(r.selectorText);
      }
      document.querySelectorAll('[style*="font-size"]').forEach(e => { if (/font-size:\s*[\d.]+px/.test(e.getAttribute('style'))) out.push(e.id || e.tagName); });
      return out;
    });
    expect(fixed).toEqual([]);
    const sizes = () => page.evaluate(() => ({
      nav: parseFloat(getComputedStyle(document.querySelector('nav button')).fontSize),
      title: parseFloat(getComputedStyle(document.querySelector('.card-title')).fontSize),
      bar: parseFloat(getComputedStyle(document.querySelector('.bar-text')).fontSize),
    }));
    expect(await sizes()).toEqual({ nav: 10, title: 13, bar: 12 });
    await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
    expect(await sizes()).toEqual({ nav: 20, title: 26, bar: 24 });
  });

  test('on a touch screen the fields stay 16px or more at the default and grow with larger text', async ({ page }, testInfo) => {
    test.skip(!onSizingPhone(testInfo), 'touch screen');
    await seedA11y(page);
    await page.goto('/');
    await openView(page, 'Log Food');
    await page.getByRole('button', { name: /Manual/ }).click();
    const px = () => page.locator('#manual-name').evaluate(e => parseFloat(getComputedStyle(e).fontSize));
    expect(await px()).toBe(16);
    await page.evaluate(() => { document.documentElement.style.fontSize = '130%'; });
    expect(await px()).toBeCloseTo(20.8, 1);
  });

  test('nothing scrolls sideways, is cut off or overlaps at 130% and 160% text on a small phone', async ({ page }, testInfo) => {
    test.skip(!onSizingPhone(testInfo), 'sets its own screen sizes');
    test.setTimeout(120_000);
    await seedA11y(page);
    const closeAll = () => { document.querySelectorAll('.modal-backdrop.open').forEach(b => closeModal(b.id)); try { closeMacroBreakdown(); } catch (e) {} try { closeHistoryScreen(); } catch (e) {} try { closeTDEEWizard(); } catch (e) {} };
    const states = {
      'Today': () => switchView('today', document.querySelectorAll('nav button')[0]),
      'Log Food, Scan': () => switchView('log', document.querySelectorAll('nav button')[1]),
      'Log Food, Search': () => switchLogTab('search', document.querySelectorAll('#view-log .tab')[1]),
      'Log Food, Manual': () => switchLogTab('manual', document.querySelectorAll('#view-log .tab')[2]),
      'Log Food, Quick Add': () => switchLogTab('quickadd', document.querySelectorAll('#view-log .tab')[3]),
      'Recipes': () => switchView('recipes', document.querySelectorAll('nav button')[2]),
      'Settings': () => { switchView('settings', document.querySelectorAll('nav button')[3]); toggleAppearance(); toggleData(); },
      'Trends': () => switchView('trends', document.querySelectorAll('nav button')[4]),
      'Trends, table open': () => { switchView('trends', document.querySelectorAll('nav button')[4]); document.querySelector('#trends-table details').open = true; },
      'Fasting': () => switchView('fasting', document.querySelectorAll('nav button')[5]),
      'History': () => { switchView('today', document.querySelectorAll('nav button')[0]); openHistoryScreen(); },
      'Edit targets': () => { openEditTargets(); },
      'Edit entry': () => { openEditEntry(todayKey(), 0); },
      'Date picker': () => { showDatePicker(); },
      'Add food': () => { showWeightModal({ name: 'Oats', kcal: 370, protein: 12, carbs: 60, fat: 7, fibre: 9, sugar: 1 }); },
      'New recipe': () => { openCreateRecipe(); },
      'Weight history': () => { openWeightHistory(); },
      'Exercise': () => { openExerciseModal(); },
      'Calories breakdown': () => { showMacroBreakdown('kcal', 'Calories', 'kcal'); },
      'Targets wizard': () => { openTDEEWizard(); },
    };
    await page.goto('/');
    for (const [w, h] of [[390, 844], [320, 568]]) {
      await page.setViewportSize({ width: w, height: h });
      for (const scale of [100, 130, 160]) {
        await page.evaluate(s => { document.documentElement.style.fontSize = s + '%'; }, scale);
        for (const [name, run] of Object.entries(states)) {
          await page.evaluate(closeAll);
          await page.evaluate(run);
          await page.waitForTimeout(name === 'History' ? 500 : 120);
          const problems = await page.evaluate('(' + LAYOUT_PROBLEMS.trim() + ')()');
          expect(problems, `${name} at ${w}x${h}, text ${scale}%`).toEqual([]);
        }
      }
    }
  });

  test('a bottom menu that wraps at larger text covers no sheet button, toast or "new version" button', async ({ page }, testInfo) => {
    test.skip(!onSizingPhone(testInfo), 'sets its own screen sizes');
    await seedA11y(page);
    await page.goto('/');
    for (const [w, h] of [[390, 844], [320, 568]]) {
      await page.setViewportSize({ width: w, height: h });
      for (const scale of [100, 130, 160]) {
        await page.evaluate(s => { document.documentElement.style.fontSize = s + '%'; }, scale);
        await page.waitForTimeout(50);
        const where = `${w}x${h}, text ${scale}%`;
        // Toast and "new version" button sit above the menu
        await page.evaluate(() => { showUpdateNotice(); toast('Saved'); });
        await page.waitForTimeout(400); // the toast slides up into place
        const notices = await page.evaluate(() => {
          const navTop = document.querySelector('nav').getBoundingClientRect().top;
          const out = ['toast', 'update-notice'].map(id => document.getElementById(id).getBoundingClientRect().bottom - navTop);
          document.getElementById('update-notice').remove(); placeToast();
          return out;
        });
        expect(Math.max(...notices), `${where}: toast or update button behind the menu`).toBeLessThanOrEqual(0);
        // The last button of a sheet, scrolled to the bottom, is not under the menu
        for (const open of [() => openEditTargets(), () => openExerciseModal(), () => showWeightModal({ name: 'Oats', kcal: 370, protein: 12, carbs: 60, fat: 7 })]) {
          const covered = await page.evaluate('(' + open + ')();(' + (() => {
            const m = [...document.querySelectorAll('.modal-backdrop.open .modal')].pop();
            m.scrollTop = 1e6;
            const b = [...m.querySelectorAll('button')].filter(x => x.getClientRects().length).pop();
            const r = b.getBoundingClientRect();
            const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
            const res = b.contains(hit) ? '' : b.textContent.trim() + ' under ' + (hit && hit.closest('nav') ? 'the menu' : hit && hit.tagName);
            document.querySelectorAll('.modal-backdrop.open').forEach(x => closeModal(x.id));
            return res;
          }) + ')()');
          expect(covered, where).toBe('');
        }
      }
    }
  });
});

test.describe('seeing: reduced motion', () => {
  test('with reduced motion asked for, sheets, bars and cards do not animate, but the spinner still turns', async ({ page }, testInfo) => {
    test.skip(!onSizingPhone(testInfo), 'does not depend on screen size');
    await seedA11y(page);
    const motion = () => page.evaluate(() => {
      document.body.insertAdjacentHTML('beforeend', '<div id="spin-probe" class="spinner"></div>');
      const dur = s => Math.max(...s.split(',').map(x => parseFloat(x) * (x.trim().endsWith('ms') ? 1 : 1000)));
      const get = sel => { const cs = getComputedStyle(document.querySelector(sel)); return { transition: dur(cs.transitionDuration), animation: dur(cs.animationDuration), delay: dur(cs.transitionDelay) }; };
      const out = { history: get('#view-history'), bar: get('.bar-fill'), ring: get('#kcal-ring'), toast: get('#toast'), spinner: get('#spin-probe'), tourCard: get('#tour-tooltip') };
      document.getElementById('spin-probe').remove();
      return out;
    });
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.goto('/');
    const normal = await motion();
    expect(normal.history.transition).toBeGreaterThan(100);
    expect(normal.bar.transition).toBeGreaterThan(100);
    expect(normal.spinner.animation).toBeGreaterThan(100);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const reduced = await motion();
    for (const k of ['history', 'bar', 'ring', 'toast']) {
      expect(reduced[k].transition, `${k} transition`).toBeLessThan(1);
      expect(reduced[k].delay, `${k} delay`).toBeLessThan(1);
    }
    expect(reduced.spinner.animation, 'spinner still turns').toBeGreaterThan(100);
    // The history sheet still opens and closes
    await page.evaluate(() => openHistoryScreen());
    await expect(page.locator('#view-history')).toHaveClass(/\bopen\b/);
    await expect(page.locator('#view-history')).toBeVisible();
    await page.evaluate(() => closeHistoryScreen());
    await expect(page.locator('#view-history')).toBeHidden();
  });
});

test.describe('seeing: charts', () => {
  async function seedCharts(page) {
    await seedA11y(page);
    await page.goto('/');
    await page.evaluate(() => {
      const key = back => { const d = new Date(); d.setDate(d.getDate() - back); return d.toLocaleDateString('en-CA'); };
      const day = (back, kcal, p, c, f) => ({ date: key(back), notes: '', entries: [{ id: 'x' + back, name: 'Meal', meal: 'Lunch', kcal, protein: p, carbs: c, fat: f, weight: 100 }] });
      localStorage.setItem('mt_logs', JSON.stringify([day(0, 1500, 100, 150, 40), day(1, 2100, 120, 200, 70), day(3, 1800, 90, 180, 60)]));
      localStorage.setItem('mt_weight_log', JSON.stringify([{ date: key(3), weight: 76.4 }, { date: key(1), weight: 75.8 }, { date: key(0), weight: 75.5 }]));
    });
    await page.reload();
  }
  const cells = (page, id) => page.locator(`#${id} tbody tr`).evaluateAll(rows => rows.map(r => [...r.children].map(c => c.textContent.trim())));

  test('Trends has a text summary, a table of every day with data, and series that differ by more than colour', async ({ page }, testInfo) => {
    test.skip(!onSizingPhone(testInfo), 'does not depend on screen size');
    await seedCharts(page);
    await openView(page, 'Trends');
    const svg = page.locator('#trends-svg');
    await expect(svg).toHaveAttribute('role', 'img');
    const label = await svg.getAttribute('aria-label');
    expect(label).toContain('Average 1800 kcal a day over 3 days with food logged, against a target of 2000');
    expect(label).toContain('Weight 76.4 kg');
    expect(label).toContain('to 75.5 kg');
    // The table is behind a "Show as table" control a keyboard can use
    const summary = page.locator('#trends-table summary');
    await summary.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#trends-table table')).toBeVisible();
    const rows = await cells(page, 'trends-table');
    expect(rows.length).toBe(3); // the three days with food (all three also have a weigh-in)
    expect(rows.map(r => r.slice(1))).toContainEqual(['2100', '2000', '120', '200', '70', '75.8']);
    expect(rows.map(r => r.slice(1))).toContainEqual(['1500', '2000', '100', '150', '40', '75.5']);
    // Carbs and fat bars carry a stripe and a dot pattern on top of their colour; so do the legend swatches
    expect(await svg.locator('rect[fill="url(#tp-c)"]').count()).toBeGreaterThan(0);
    expect(await svg.locator('rect[fill="url(#tp-f)"]').count()).toBeGreaterThan(0);
    expect(await page.locator('.sw-c').count()).toBeGreaterThan(0);
    // The table stays open when the range changes
    await page.getByRole('button', { name: '2W' }).click();
    await expect(page.locator('#trends-table details')).toHaveAttribute('open', '');
    // 6 months and a year show weeks (beta): the summary and table say so
    await page.getByRole('button', { name: '6M' }).click();
    const weekly = await svg.getAttribute('aria-label');
    expect(weekly).toMatch(/^Calories and weight, \d+ weeks from /);
    expect(weekly).toMatch(/kcal a day over \d+ weeks? with food logged/);
    expect(weekly).toContain('kg in the week of');
    expect(weekly).not.toContain(' days');
    await expect(page.locator('#trends-table th').first()).toHaveText('Week of');
  });

  test('Macro History and the weight chart on Today have text alternatives with the right values', async ({ page }, testInfo) => {
    test.skip(!onSizingPhone(testInfo), 'does not depend on screen size');
    await seedCharts(page);
    // Weight chart on Today
    await expect(page.locator('#weight-chart-body svg')).toHaveAttribute('aria-label', /3 weigh-ins: 76.4 kg on .* to 75.5 kg on .*, lowest 75.5, highest 76.4/);
    await page.locator('#weight-chart-table summary').click();
    expect(await cells(page, 'weight-chart-table')).toEqual(expect.arrayContaining([[expect.any(String), '76.4'], [expect.any(String), '75.5']]));
    // Macro History: grams, kcal, percent
    await page.evaluate(() => openHistoryScreen());
    const svg = page.locator('#hist-chart-svg');
    await expect(svg).toHaveAttribute('role', 'img');
    expect(await svg.getAttribute('aria-label')).toContain('3 days with food logged, average 1800 kcal a day');
    await page.locator('#hist-table summary').click();
    expect((await cells(page, 'hist-table')).map(r => r.slice(1))).toContainEqual(['120', '200', '70', '420']);
    await page.getByRole('button', { name: 'kcal', exact: true }).click();
    expect((await cells(page, 'hist-table')).map(r => r.slice(1))).toContainEqual(['480', '800', '630', '2100', '2000']);
    await expect(page.locator('#hist-table details')).toHaveAttribute('open', '');
    await page.getByRole('button', { name: '% of Target' }).click();
    expect((await cells(page, 'hist-table')).map(r => r.slice(1))).toContainEqual(['2100', '2000', '105%']);
    expect(await svg.locator('rect[fill^="url(#hp-"]').count()).toBeGreaterThan(0);
  });
});

test.describe('seeing: docs site', () => {
  test('with reduced motion asked for, the docs landing page stops its scroll animations and smooth scrolling', async ({ page }, testInfo) => {
    test.skip(!onSizingPhone(testInfo), 'does not depend on screen size');
    const state = () => page.evaluate(() => ({ behavior: getComputedStyle(document.documentElement).scrollBehavior, animations: document.getAnimations().length }));
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.goto('/docs/index.html');
    expect((await state()).behavior).toBe('smooth');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/docs/index.html');
    expect(await state()).toEqual({ behavior: 'auto', animations: 0 });
  });

  test('the changelog has a main area and one top heading, and the feature pages do not skip heading levels', async ({ page }, testInfo) => {
    test.skip(!onSizingPhone(testInfo), 'does not depend on screen size');
    await page.goto('/docs/changelog.html');
    await expect(page.locator('main')).toHaveCount(1);
    await expect(page.locator('h1')).toHaveCount(1);
    await expect(page.getByRole('link', { name: 'Skip to content' })).toHaveCount(1);
    for (const f of ['trends', 'install', 'appearance']) {
      await page.goto(`/docs/${f}.html`);
      const levels = await page.locator('h1, h2, h3, h4').evaluateAll(hs => hs.map(h => +h.tagName[1]));
      levels.forEach((l, i) => { if (i) expect(l, `${f}: heading level ${l} after ${levels[i - 1]}`).toBeLessThanOrEqual(levels[i - 1] + 1); });
    }
  });
});

// ─── A sheet never leaves the app dead ───────────────────────────────────────
// The page behind an open sheet is inert; if that were ever left behind, no tap would work.
test.describe('closing a sheet, page or overlay leaves the app working', () => {
  test.beforeEach(async ({}, testInfo) => {
    test.skip(!onEnginePhone(testInfo), 'does not depend on screen size');
  });
  // Nothing left inert, hidden or marked, nothing on the stack, and a tap on the nav and on Today still work
  async function expectAlive(page, what) {
    await expect.poll(() => page.evaluate(() => overlayStack.length), what).toBe(0);
    const left = await page.evaluate(() => Array.from(document.querySelectorAll('body *'))
      .filter(e => e.inert || e.hasAttribute('data-behind-dialog') || (e.getAttribute('aria-hidden') === 'true' && !e.closest('svg') && !/chevron/.test(e.id) && !e.closest('#zen-macroline .sep')))
      .map(e => e.id || e.tagName));
    expect(left, `${what}: left inert or hidden`).toEqual([]);
    await openView(page, 'Recipes');
    await openView(page, 'Today');
    await page.locator('button[onclick="showDatePicker()"]').click();
    await expect(page.locator('#date-modal'), what).toHaveClass(/\bopen\b/);
    await page.locator('#date-modal .modal-close').click();
    await expect.poll(() => page.evaluate(() => overlayStack.length), what).toBe(0);
  }
  const sheet = page => page.evaluate(() => showWeightModal({ name: 'Oats', kcal: 370, protein: 12, carbs: 60, fat: 7 }));

  test('every way of closing, and one sheet straight after another', async ({ page }) => {
    await seedA11y(page);
    await page.goto('/');
    await sheet(page); await page.locator('#weight-modal .modal-close').click(); await expectAlive(page, 'Close');
    await sheet(page); await page.keyboard.press('Escape'); await expectAlive(page, 'Escape');
    await sheet(page); await page.evaluate(() => history.back()); await expectAlive(page, 'Back');
    await sheet(page); await page.mouse.click(5, 5); await expectAlive(page, 'backdrop');
    await sheet(page); await page.fill('#weight-input', '50'); await page.locator('#weight-modal [data-enter]').click(); await expectAlive(page, 'saved');
    await page.evaluate(() => showMacroBreakdown('kcal', 'Calories', 'kcal')); await page.mouse.click(5, 5); await expectAlive(page, 'breakdown');
    await page.evaluate(() => openHistoryScreen()); await page.locator('.history-back').click(); await expectAlive(page, 'Macro History');
    await page.evaluate(() => openTDEEWizard()); await page.locator('.ob-close-btn').click(); await expectAlive(page, 'wizard');
    await page.evaluate(() => { switchView('recipes'); openCreateRecipe(); addRecipeIngredient('manual'); });
    // Back closes only the top sheet. Escape waits until it has: in WebKit an Escape handled before Back
    // arrives leaves the recipe sheet open, which a fixed 100ms wait could not rule out on a busy computer
    await page.evaluate(() => history.back());
    await expect.poll(() => page.evaluate(() => overlayStack), 'nested: Back').toEqual(['recipe-edit-modal']);
    await page.keyboard.press('Escape'); await expectAlive(page, 'nested');
    // A sheet open while the nav is used to change view
    await sheet(page); await navButton(page, 'Settings').click(); await page.keyboard.press('Escape'); await expectAlive(page, 'view change');
    // Log opens the weight sheet straight away
    await openView(page, 'Log Food');
    await page.locator('#view-log .tabs').getByRole('button', { name: /Manual/ }).click();
    for (const [id, v] of [['manual-name', 'Toast'], ['manual-kcal', '250'], ['manual-protein', '8'], ['manual-carbs', '40'], ['manual-fat', '5']]) await page.fill('#' + id, v);
    await page.locator('#log-manual').getByRole('button', { name: 'Log', exact: true }).click();
    await expect(page.locator('#weight-modal')).toHaveClass(/\bopen\b/);
    await page.locator('#weight-modal [data-enter]').click();
    await expectAlive(page, 'Log then the weight sheet');
    // Saving fails because storage is full: the sheet stays open, the notice's buttons work over it
    await sheet(page); await page.fill('#weight-input', '50');
    await page.evaluate(() => { const real = Storage.prototype.setItem; Storage.prototype.setItem = function (k, v) { if (k === 'mt_logs') throw new DOMException('full', 'QuotaExceededError'); return real.call(this, k, v); }; });
    await page.locator('#weight-modal [data-enter]').click();
    await page.locator('#storage-full-notice').getByRole('button', { name: 'Dismiss' }).click();
    await expect(page.locator('#storage-full-notice')).toBeHidden();
    await page.locator('#weight-modal .modal-close').click();
    await expectAlive(page, 'storage full');
  });

  test('a new user through the welcome screen, the tour and the wizard', async ({ page }) => {
    await page.goto('/');
    await page.locator('#tour-welcome-backdrop').getByRole('button', { name: 'Start Tour' }).click();
    // The spotlight still lets a tap through to what it shows, as before: nothing behind the tour is inert
    expect(await page.evaluate(() => Array.from(document.querySelectorAll('#app > *')).some(e => e.inert))).toBe(false);
    for (let i = 0; i < 30 && await page.evaluate(() => overlayStack.includes('tour')); i++) await page.locator('#tour-next-btn').click();
    await expect(page.locator('#onboarding-backdrop')).toHaveClass(/\bopen\b/);
    await page.keyboard.press('Escape');
    await expectAlive(page, 'tour then wizard');
  });

  test('over Macro History the "new version" button can still be tapped; the IF label text is not a switch', async ({ page }) => {
    await seedA11y(page);
    await page.goto('/');
    await page.evaluate(() => { showUpdateNotice(); openHistoryScreen(); });
    const hit = await page.locator('#update-notice').evaluate(n => { const b = n.getBoundingClientRect(); return document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2) === n; });
    expect(hit, 'update button is on top and not inert').toBe(true);
    await page.locator('.history-back').click();
    // A tap on the words beside the fasting switch does nothing, as before (the switch itself still works)
    await openView(page, 'Fasting');
    await page.locator('#if-enabled-toggle-label').click();
    await expect(page.locator('#if-enabled-toggle')).not.toBeChecked();
    await expect(page.locator('#if-enabled-toggle')).toHaveAccessibleName('Enable IF Tracker');
  });
});

// ─── Speed: the food log and targets are parsed once and shared, never out of date ───
// Each test first draws a screen (so the parsed log is held in memory), then changes storage by
// one route, and checks that what is shown and read is what is stored now. MT_FREEZE_SHARED makes
// the shared copy read-only, so code that changed it in place would throw or lose its change.
test.describe('speed: what is shown is always what is stored', () => {
  test.use({ timezoneId: 'Europe/London' });
  test.beforeEach(async ({ page }, testInfo) => {
    test.skip(!onEnginePhone(testInfo), 'does not depend on screen size');
    await page.clock.install({ time: new Date('2026-12-01T12:00:00Z') });
    await page.addInitScript(() => { window.MT_FREEZE_SHARED = true; });
  });
  const food = (name, kcal = 100) => ({ id: 'id-' + name, name, meal: 'Lunch', kcal, protein: 1, carbs: 1, fat: 1, weight: 100 });
  const row = (page, name) => page.locator('#food-log-list .log-entry').filter({ hasText: name });
  const rows = page => page.locator('#food-log-list .log-entry');
  // What the app reads (shared or copied) equals the stored text, and the shared copy is in use
  const inStep = page => page.evaluate(() => {
    const raw = localStorage.getItem('mt_logs') || '[]';
    return JSON.stringify(readLogs()) === raw && JSON.stringify(getLogs()) === raw &&
      JSON.stringify(getDayLog('2026-12-01')) === JSON.stringify(JSON.parse(raw).find(d => d.date === '2026-12-01') || { date: '2026-12-01', entries: [] });
  });
  const writeLog = (page, days) => page.evaluate(d => localStorage.setItem('mt_logs', JSON.stringify(d)), days);

  test('a change written straight to storage, by this window or another, is shown at once', async ({ page }) => {
    await seedWith(page, { mt_logs: [{ date: '2026-12-01', entries: [food('Apple')] }] });
    await page.goto('/');
    await expect(rows(page)).toHaveCount(1);
    // Written directly, with no storage event (as the tour and Import do)
    await writeLog(page, [{ date: '2026-12-01', entries: [food('Apple'), food('Bread', 250)] }]);
    await page.evaluate(() => renderToday());
    await expect(rows(page)).toHaveCount(2);
    await expect(page.locator('#kcal-val')).toHaveText('350');
    expect(await inStep(page)).toBe(true);
    // Another window deletes Apple; this one redraws without it
    const other = await page.context().newPage();
    await other.goto('/');
    await row(other, 'Apple').getByTitle('Delete').click();
    await expect(rows(page)).toHaveCount(1);
    await expect(page.locator('#kcal-val')).toHaveText('250');
    expect(await inStep(page)).toBe(true);
    // And this window's delete reaches the other one
    await row(page, 'Bread').getByTitle('Delete').click();
    await expect(rows(other)).toHaveCount(0);
    expect(await inStep(other)).toBe(true);
    await other.close();
  });

  test('Import, the tour and Clear All Data change what is read, with nothing left over', async ({ page }, testInfo) => {
    await seedWith(page, { mt_logs: [{ date: '2026-12-01', entries: [food('Apple')] }] });
    await page.goto('/');
    await expect(rows(page)).toHaveCount(1);
    page.on('dialog', d => d.accept());
    await importFile(page, testInfo, 'speed.json', { logs: [{ date: '2026-12-01', entries: [food('Imported', 640)] }] });
    await expect(row(page, 'Imported')).toHaveCount(1);
    await expect(row(page, 'Apple')).toHaveCount(0);
    await expect(page.locator('#kcal-val')).toHaveText('640');
    expect(await inStep(page)).toBe(true);
    // The tour over an empty log adds its examples, and Restore takes them away again
    await writeLog(page, []);
    await page.evaluate(() => { renderToday(); tourStart(); });
    await expect(page.locator('#food-log-list')).toContainText('Porridge with Berries');
    expect(await inStep(page)).toBe(true);
    await page.evaluate(() => { restoreTourBackup(); renderToday(); });
    await expect(rows(page)).toHaveCount(0);
    expect(await page.evaluate(() => localStorage.getItem('mt_logs'))).toBe('[]');
    expect(await inStep(page)).toBe(true);
    // A returning user's tour leaves their own food on screen and in storage
    await writeLog(page, [{ date: '2026-12-01', entries: [food('Mine')] }]);
    await page.evaluate(() => { renderToday(); tourStart(); });
    await expect(row(page, 'Mine')).toHaveCount(1);
    await page.evaluate(() => { tourFinish(); renderToday(); });
    await expect(row(page, 'Mine')).toHaveCount(1);
    await expect(page.locator('#food-log-list')).not.toContainText('Porridge with Berries');
    expect(await inStep(page)).toBe(true);
    // Clear All Data: nothing is read back before the restart
    expect(await page.evaluate(() => { clearData(); return [readLogs().length, getDayLog('2026-12-01').entries.length, localStorage.getItem('mt_logs')]; })).toEqual([0, 0, null]);
  });

  test('a log damaged after it was read is reported and kept, not hidden by the earlier read', async ({ page }) => {
    await seedWith(page, { mt_logs: [{ date: '2026-12-01', entries: [food('Apple')] }] });
    await page.goto('/');
    await expect(rows(page)).toHaveCount(1);
    const damaged = JSON.stringify([{ date: '2026-12-01', entries: [food('Bread', 250), 5] }]);
    await page.evaluate(t => { localStorage.setItem('mt_logs', t); renderToday(); }, damaged);
    await expect(rows(page)).toHaveCount(1);
    await expect(row(page, 'Bread')).toHaveCount(1);
    await expect(page.locator('#data-problem-notice')).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem('mt_corrupt_mt_logs'))).toBe(damaged);
    // Read again: still the repaired copy, never a remembered one
    expect(await page.evaluate(() => readLogs()[0].entries.map(e => e.name))).toEqual(['Bread']);
    // Text that is not JSON at all reads as an empty log, every time
    await page.evaluate(() => { localStorage.setItem('mt_logs', '[{"date":"2026-12-01","entries":[{"name":"Cut'); renderToday(); });
    await expect(rows(page)).toHaveCount(0);
    expect(await page.evaluate(() => [readLogs().length, getDayLog('2026-12-01').entries.length, hasExistingUserData()])).toEqual([0, 0, true]);
  });

  test('a save that fails leaves what is shown and read equal to storage, even after changes in place', async ({ page }) => {
    await seedWith(page, { mt_logs: [{ date: '2026-12-01', entries: [food('Apple'), food('Bread', 200)] }] });
    await page.goto('/');
    await expect(rows(page)).toHaveCount(2);
    const before = await page.evaluate(() => localStorage.getItem('mt_logs'));
    await page.evaluate(() => {
      window.realSetItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function (k, v) {
        if (k === 'mt_logs') throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
        return window.realSetItem.call(this, k, v);
      };
    });
    // Add
    await page.evaluate(() => { showWeightModal({ name: 'Cheese', kcal: 400, protein: 25, carbs: 0, fat: 33 }); document.getElementById('weight-input').value = '50'; confirmLogFood(); renderToday(); });
    await expect(page.locator('#storage-full-notice')).toBeVisible();
    await expect(row(page, 'Cheese')).toHaveCount(0);
    // Edit
    await page.keyboard.press('Escape');
    await row(page, 'Apple').getByTitle('Edit').click();
    await page.fill('#edit-kcal', '555');
    await page.locator('#edit-entry-modal').getByRole('button', { name: 'Update', exact: true }).click();
    await expect(page.locator('#edit-entry-modal')).toHaveClass(/\bopen\b/);
    await page.keyboard.press('Escape');
    await page.evaluate(() => renderToday());
    await expect(page.locator('#kcal-val')).toHaveText('300');
    // Delete
    await row(page, 'Bread').getByTitle('Delete').click();
    await page.evaluate(() => renderToday());
    await expect(row(page, 'Bread')).toHaveCount(1);
    // A caller that changes its copy and never saves it changes nothing for anyone else
    expect(await page.evaluate(() => {
      const d = getDayLog('2026-12-01'); d.entries[0].kcal = 1; d.entries.push({ name: 'Ghost' });
      getFrequentFoods()[0].name = 'Ghost';
      return getDayLog('2026-12-01').entries.map(e => e.name + e.kcal).join();
    })).toBe('Apple100,Bread200');
    expect(await page.evaluate(() => localStorage.getItem('mt_logs'))).toBe(before);
    expect(await inStep(page)).toBe(true);
    // Room again: the same edit saves, and what is read follows it
    await page.evaluate(() => { Storage.prototype.setItem = window.realSetItem; });
    await row(page, 'Apple').getByTitle('Edit').click();
    await page.fill('#edit-kcal', '555');
    await page.locator('#edit-entry-modal').getByRole('button', { name: 'Update', exact: true }).click();
    await expect(page.locator('#kcal-val')).toHaveText('755');
    expect(await inStep(page)).toBe(true);
  });

  test('targets changed here, in another window or by sync, and a new day at midnight, are read fresh', async ({ page }) => {
    await page.clock.setSystemTime(new Date('2026-12-01T23:58:00Z'));
    await seedWith(page, {
      mt_logs: [{ date: '2026-12-01', entries: [{ ...food('Apple'), fibre: null }] }],
      mt_daily_targets: { '2026-12-01': { kcal: 2000, protein: 150, carbs: 200, fat: 70, fibre: 30 } },
    });
    await page.addInitScript(() => localStorage.setItem('syncServerUrl', 'https://sync.test'));
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
    let release;
    const replied = new Promise(r => { release = r; });
    await page.route('https://sync.test/**', async route => {
      const req = route.request();
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
      if (req.url().endsWith('/sync/food-log')) {
        await replied; // answers only once the screen has been drawn from the log
        return route.fulfill({ status: 200, contentType: 'application/json', headers: cors, body: JSON.stringify({ logs: [{ date: '2026-12-01', entries: [{ ...food('Apple'), fibre: 7 }] }] }) });
      }
      return route.fulfill({ status: 404, headers: cors, body: '' });
    });
    await page.goto('/');
    await expect(page.locator('#kcal-remaining')).toHaveText('1900');
    // One-way sync top-up: fibre filled in from the server
    release();
    await expect(page.locator('#macro-bars [aria-label^="Fibre 7 of"]')).toHaveCount(1);
    expect(await inStep(page)).toBe(true);
    // Today's targets edited here
    await page.evaluate(() => { openEditTargets(); document.getElementById('tgt-kcal').value = '1800'; saveEditTargets(); });
    await expect(page.locator('#kcal-remaining')).toHaveText('1700');
    // ... and by another window (written directly, no event in this one)
    await page.evaluate(() => { const d = JSON.parse(localStorage.getItem('mt_daily_targets')); d['2026-12-01'].kcal = 1600; localStorage.setItem('mt_daily_targets', JSON.stringify(d)); renderToday(); });
    await expect(page.locator('#kcal-remaining')).toHaveText('1500');
    // Midnight: another window has already logged on the new day; this one moves to it
    await page.evaluate(() => { const l = JSON.parse(localStorage.getItem('mt_logs')); l.push({ date: '2026-12-02', entries: [{ id: 'n', name: 'Night snack', meal: 'Snacks', kcal: 90, protein: 1, carbs: 1, fat: 1, weight: 30 }] }); localStorage.setItem('mt_logs', JSON.stringify(l)); });
    await page.clock.fastForward('03:00');
    await page.evaluate(() => checkDayRollover());
    await expect(row(page, 'Night snack')).toHaveCount(1);
    await expect(row(page, 'Apple')).toHaveCount(0);
    expect(await page.evaluate(() => [todayKey(), getTargetsForDate('2026-12-02').kcal === JSON.parse(localStorage.getItem('mt_daily_targets'))['2026-12-02'].kcal])).toEqual(['2026-12-02', true]);
    expect(await inStep(page)).toBe(true);
  });

  test('redrawing Trends and Macro History 20 times adds no listeners, and Show as table still works', async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'counts listeners through Chromium\'s DevTools protocol');
    const day = (date, kcal) => ({ date, entries: [{ ...food('Meal' + date, kcal) }] });
    await seedWith(page, { mt_logs: [day('2026-11-29', 1800), day('2026-11-30', 2100), day('2026-12-01', 1500)] });
    await page.goto('/');
    const cdp = await page.context().newCDPSession(page);
    const count = async sel => {
      const { result } = await cdp.send('Runtime.evaluate', { expression: `document.querySelector('${sel}')` });
      const { listeners } = await cdp.send('DOMDebugger.getEventListeners', { objectId: result.objectId });
      return listeners.length;
    };
    // Listeners still alive anywhere on the page, after a garbage collection
    const total = async () => { await cdp.send('HeapProfiler.collectGarbage'); return (await cdp.send('Performance.getMetrics')).metrics.find(m => m.name === 'JSEventListeners').value; };
    await cdp.send('Performance.enable');
    await openView(page, 'Trends');
    await page.evaluate(() => { renderTrends(); openHistoryScreen(); renderHistChart(); });
    const first = [await count('#trends-svg'), await count('#hist-chart-svg'), await total()];
    for (let i = 0; i < 20; i++) await page.evaluate(() => { renderTrends(); renderHistChart(); });
    expect([await count('#trends-svg'), await count('#hist-chart-svg'), await total()]).toEqual(first);
    // The chart tables still open and hold the days
    await page.locator('#hist-table summary').click();
    await expect(page.locator('#hist-table table')).toBeVisible();
    await page.evaluate(() => closeHistoryScreen());
    await page.locator('#trends-table summary').click();
    await expect(page.locator('#trends-table tbody tr')).toHaveCount(3);
  });
});

test.describe('speed: storage meter', () => {
  test.use({ timezoneId: 'Europe/London' });
  test.beforeEach(async ({ page }, testInfo) => {
    test.skip(!onEnginePhone(testInfo), 'does not depend on screen size');
    await page.clock.install({ time: new Date('2026-12-01T12:00:00Z') });
  });

  test('Settings says how much room the saved data takes, calmly, and stores nothing', async ({ page }) => {
    // A year of logging at about 3,500 characters a day
    await seedWith(page, {});
    await page.addInitScript(() => {
      if (localStorage.getItem('mt_logs')) return;
      const days = [];
      for (let i = 364; i >= 0; i--) {
        const d = new Date(2026, 11, 1 - i);
        const date = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
        days.push({ date, entries: [{ id: 'e' + i, name: 'x'.repeat(3400), meal: 'Lunch', kcal: 1, protein: 0, carbs: 0, fat: 0, fibre: 0 }] });
      }
      localStorage.setItem('mt_logs', JSON.stringify(days));
    });
    await page.goto('/');
    const before = await allStorage(page);
    await openDataSection(page);
    const line = page.locator('#storage-used-line');
    const used = await page.evaluate(() => { let n = 0; for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); n += k.length + localStorage.getItem(k).length; } return n; });
    await expect(line).toHaveText(`Macrolog's saved data uses ${(used / 1048576).toFixed(1)} MB of the roughly 5 MB a browser lets a website keep (${Math.round(used / 5242880 * 100)}%). At the rate you've been logging, there's room for about 3 more years.`);
    expect(await allStorage(page)).toEqual(before);
    // The wording at other sizes
    const say = (...a) => page.evaluate(a => storageMeterText(...a), a);
    expect(await say(2000, null, '2026-12-01', false)).toBe('Macrolog\'s saved data uses less than 0.1 MB of the roughly 5 MB a browser lets a website keep (under 1%). Plenty of room left.');
    expect(await say(10000, '2026-10-01', '2026-12-01', false)).toContain('room for well over 20 more years.');
    expect(await say(3000000, '2025-06-01', '2026-12-01', false)).toContain('(57%). At the rate you\'ve been logging, there\'s room for about another year. Exporting a backup now and then keeps your history safe.');
    expect(await say(4300000, '2023-12-01', '2026-12-01', false)).toContain('(82%). Space is running low: export a backup now');
    expect(await say(2000, null, '2026-12-01', true)).toContain('This device is also low on free space');
    // Saved foods and recipes do not grow by the day: a month of logging next to a large saved-food
    // list is not "running low" and not "about another year"
    expect(await say(300000, '2026-11-02', '2026-12-01', false, 100000)).toContain('room for about 4 more years.');
    expect(await say(600000, '2026-11-02', '2026-12-01', false, 60000)).toContain('room for about 6 more years.');
  });

  test('the years left are worked out from the logs that grow each day, not from saved foods', async ({ page }) => {
    // A month of light logging and a big saved-food list
    await seedWith(page, {
      mt_custom_foods: Array.from({ length: 400 }, (_, i) => ({ id: 'c' + i, name: 'Saved food ' + 'x'.repeat(900) + i, kcal: 100, protein: 1, carbs: 1, fat: 1, defaultWeight: 100 })),
    });
    await page.addInitScript(() => {
      if (localStorage.getItem('mt_logs')) return;
      const days = [];
      for (let i = 29; i >= 0; i--) {
        const d = new Date(2026, 11, 1 - i);
        const date = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
        days.push({ date, entries: [{ id: 'e' + i, name: 'x'.repeat(2000), meal: 'Lunch', kcal: 1, protein: 0, carbs: 0, fat: 0 }] });
      }
      localStorage.setItem('mt_logs', JSON.stringify(days));
    });
    await page.goto('/');
    await openDataSection(page);
    const line = page.locator('#storage-used-line');
    await expect(line).toContainText('(9%). At the rate you\'ve been logging, there\'s room for about 6 more years.');
  });
});

// ─── A computer: mouse, wheel, keyboard, printing ────────────────────────────

test.describe('on a computer', () => {
  test.use({ timezoneId: 'Europe/London' });
  const desktopOnly = testInfo => test.skip(!onComputer(testInfo), 'mouse and keyboard on a wide screen');
  const food = name => ({ id: 'id-' + name, name, meal: 'Lunch', kcal: 100, protein: 1, carbs: 1, fat: 1, weight: 100 });
  const names = async page => (await stored(page, 'mt_logs'))[0].entries.map(e => e.name);
  const row = (page, name) => page.locator('#food-log-list .log-entry').filter({ hasText: name });
  const seedDay = page => page.addInitScript(() => {
    if (sessionStorage.getItem('mt_test_seeded')) return;
    sessionStorage.setItem('mt_test_seeded', '1');
    const d = new Date(), p = n => String(n).padStart(2, '0');
    const today = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
    localStorage.setItem('mt_tour_complete', '1');
    localStorage.setItem('mt_onboarding_offered', '1');
    localStorage.setItem('mt_settings', JSON.stringify({ kcal: 2000, protein: 150, carbs: 200, fat: 70, fibre: 30, sugarLimit: 60 }));
    const f = n => ({ id: 'id-' + n, name: n, meal: 'Lunch', kcal: 100, protein: 1, carbs: 1, fat: 1, weight: 100 });
    localStorage.setItem('mt_logs', JSON.stringify([{ date: today, notes: '', entries: ['Apple', 'Bread', 'Cheese', 'Dates'].map(f) }]));
    localStorage.setItem('mt_exercise_log', JSON.stringify([{ id: 'x1', date: today, name: 'Run', duration_min: 10, kcal_burned: 100 }]));
    localStorage.setItem('mt_custom_foods', JSON.stringify([{ id: 'c1', name: 'Typed bar', kcal: 400, protein: 5, carbs: 50, fat: 20, barcode: '5000112637922' }]));
  });

  test('a double-click on Delete removes one food; Undo puts back every delete made while it shows', async ({ page }, testInfo) => {
    desktopOnly(testInfo);
    await seedDay(page);
    await page.goto('/');
    await row(page, 'Apple').getByTitle('Delete').dblclick();
    expect(await names(page)).toEqual(['Bread', 'Cheese', 'Dates']);
    await row(page, 'Cheese').getByTitle('Delete').click();
    await expect(page.locator('#toast')).toContainText('Deleted 2');
    await page.locator('#toast .toast-action').click();
    expect(await names(page)).toEqual(['Apple', 'Bread', 'Cheese', 'Dates']);
    await expect(page.locator('#toast')).toHaveText('Restored');
    // A delete after the Undo has gone starts afresh
    await row(page, 'Dates').getByTitle('Delete').click();
    await expect(page.locator('#toast')).toHaveText(/^DeletedUndo$/);
  });

  test('the mouse wheel over a number field scrolls the page and never changes the number', async ({ page }, testInfo) => {
    desktopOnly(testInfo);
    await page.setViewportSize({ width: 1280, height: 600 });
    await seedDay(page);
    await page.goto('/');
    await openView(page, 'Settings');
    await page.locator('#set-kcal').click();
    await page.mouse.wheel(0, 300);
    await expect.poll(() => page.locator('#view-settings').evaluate(v => v.scrollTop)).toBeGreaterThan(0);
    await expect(page.locator('#set-kcal')).toHaveValue('2000');
    await expect(page.locator('#set-kcal')).toBeFocused();
  });

  test('the menu shows the page chosen, closing Macro History or a sheet first', async ({ page }, testInfo) => {
    desktopOnly(testInfo);
    await seedDay(page);
    await page.goto('/');
    await page.locator('#dashboard-card').click({ position: { x: 8, y: 8 } });
    await expect(page.locator('#view-history')).toHaveClass(/\bopen\b/);
    await navButton(page, 'Trends').click();
    await expect(page.locator('#view-history')).not.toHaveClass(/\bopen\b/);
    await expect(page.locator('#view-trends')).toHaveClass(/\bactive\b/);
    await openView(page, 'Today');
    await page.evaluate(() => openExerciseModal());
    await expect(page.locator('#exercise-modal')).toHaveClass(/\bopen\b/);
    await navButton(page, 'Settings').click();
    await expect(page.locator('#exercise-modal')).not.toHaveClass(/\bopen\b/);
    await expect(page.locator('#view-settings')).toHaveClass(/\bactive\b/);
    await expect.poll(() => page.evaluate(() => [overlayStack.length, historyDepth])).toEqual([0, 0]);
  });

  test('Enter in a target saves it; leaving with unsaved targets says so and offers Save', async ({ page }, testInfo) => {
    desktopOnly(testInfo);
    await seedDay(page);
    await page.goto('/');
    await openView(page, 'Settings');
    await page.fill('#set-kcal', '2100');
    await page.locator('#set-kcal').press('Enter');
    await expect(page.locator('#toast')).toHaveText('Targets saved!');
    expect((await stored(page, 'mt_settings')).kcal).toBe(2100);
    // Leaving unchanged says nothing
    await openView(page, 'Trends');
    await expect(page.locator('#toast')).not.toContainText('not saved');
    await openView(page, 'Settings');
    await page.fill('#set-kcal', '2345');
    await openView(page, 'Trends');
    await expect(page.locator('#toast')).toContainText('Targets not saved');
    expect((await stored(page, 'mt_settings')).kcal).toBe(2100); // nothing saved silently
    await page.locator('#toast .toast-action').click();
    expect((await stored(page, 'mt_settings')).kcal).toBe(2345);
    // Back on Settings (its fields filled again from storage) before pressing Save: Save still
    // stores what was typed, and never says "saved" over the old values
    await openView(page, 'Settings');
    await page.fill('#set-kcal', '2222');
    await openView(page, 'Trends');
    await openView(page, 'Settings');
    await expect(page.locator('#set-kcal')).toHaveValue('2345');
    await page.locator('#toast .toast-action').click();
    await expect(page.locator('#toast')).toHaveText('Targets saved!');
    expect((await stored(page, 'mt_settings')).kcal).toBe(2222);
    await expect(page.locator('#set-kcal')).toHaveValue('2222');
  });

  test('with no camera, Log Food says so and a barcode can be typed', async ({ page }, testInfo) => {
    desktopOnly(testInfo);
    await page.addInitScript(() => {
      const none = () => Promise.reject(new DOMException('Requested device not found', 'NotFoundError'));
      if (window.MediaDevices) MediaDevices.prototype.getUserMedia = none; // so it also takes effect in Safari (WebKit)
      if (navigator.mediaDevices) navigator.mediaDevices.getUserMedia = none;
    });
    await seedDay(page);
    await page.goto('/');
    await openView(page, 'Log Food');
    // The beta opens Log Food on Search on a computer, so pick the Scan tab first
    await page.locator('#view-log .tabs').getByRole('button', { name: /Scan/ }).click();
    await page.locator('#log-scan').getByRole('button', { name: 'Start Camera' }).click();
    await expect(page.locator('#scan-status')).toContainText('No camera found');
    await expect(page.locator('#scan-status')).toContainText('Barcode from Image');
    await expect(page.locator('#scan-container')).toBeHidden(); // no empty viewfinder
    await expect(page.locator('#toast')).toHaveText('No camera found');
    await page.fill('#barcode-input', '12');
    await page.locator('#barcode-input').press('Enter');
    await expect(page.locator('#toast')).toContainText('Enter the 8 to 14 digits');
    await page.fill('#barcode-input', '5000112637922');
    await page.locator('#barcode-entry').getByRole('button', { name: 'Look up' }).click();
    await expect(page.locator('#weight-modal')).toHaveClass(/\bopen\b/);
    await expect(page.locator('#weight-modal')).toContainText('Typed bar');
    await expect(page.locator('#weight-input')).toBeFocused(); // a mouse user can type the grams at once
  });

  test('sheets open with the cursor in their main field with a mouse, and not on a touch screen', async ({ page }, testInfo) => {
    test.skip(!onComputer(testInfo) && !onEnginePhone(testInfo), 'one computer and one phone per engine');
    const mouse = onComputer(testInfo);
    await seedDay(page);
    await page.goto('/');
    const field = () => page.evaluate(() => document.activeElement.id);
    await row(page, 'Bread').getByTitle('Edit').click();
    await expect(page.locator('#edit-entry-modal')).toHaveClass(/\bopen\b/);
    if (mouse) {
      await expect.poll(field).toBe('edit-weight');
      await page.keyboard.type('150');
      await page.keyboard.press('Enter');
      await expect(page.locator('#edit-entry-modal')).not.toHaveClass(/\bopen\b/);
      expect((await stored(page, 'mt_logs'))[0].entries[1].weight).toBe(150);
      await page.evaluate(() => openExerciseModal());
      await expect.poll(field).toBe('ex-name');
      await page.keyboard.press('Escape');
    } else {
      await page.waitForTimeout(100);
      expect(await page.evaluate(() => /^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName))).toBe(false);
      // The phone's Log Food is unchanged: no barcode box while the camera may work
      expect(await page.evaluate(() => getComputedStyle(document.getElementById('barcode-entry')).display)).toBe('none');
    }
  });

  test('printing gives the whole page in black on white, without the menu or buttons', async ({ page }, testInfo) => {
    desktopOnly(testInfo);
    await page.setViewportSize({ width: 1280, height: 500 });
    await seedDay(page);
    await page.goto('/');
    await page.evaluate(() => document.documentElement.classList.add('theme-dark'));
    await page.emulateMedia({ media: 'print' });
    const m = await page.evaluate(() => ({
      nav: getComputedStyle(document.querySelector('nav')).display,
      button: getComputedStyle(document.querySelector('#food-log-list button')).display,
      color: getComputedStyle(document.querySelector('.log-name')).color,
      bg: getComputedStyle(document.body).backgroundColor,
      tall: document.documentElement.scrollHeight > innerHeight,
    }));
    expect(m).toEqual({ nav: 'none', button: 'none', color: 'rgb(0, 0, 0)', bg: 'rgb(255, 255, 255)', tall: true });
    // Macro History open: that is what prints
    await page.emulateMedia({ media: 'screen' });
    await page.locator('#dashboard-card').click({ position: { x: 8, y: 8 } });
    await page.emulateMedia({ media: 'print' });
    expect(await page.evaluate(() => [getComputedStyle(document.getElementById('app')).display, getComputedStyle(document.getElementById('view-history')).position]))
      .toEqual(['none', 'static']);
    // Beta: Bold's and Zen's calorie figure and macros are buttons on screen, and they print like the ring and bars
    await page.evaluate(() => closeHistoryScreen());
    for (const style of ['bold', 'zen']) {
      await page.evaluate(s => setStyle(s), style);
      const shown = await page.evaluate(() => [...document.querySelectorAll('#big-kcal-val, .bp, .zen-macro')]
        .filter(e => e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden').map(e => e.textContent.trim()));
      expect(shown.length, `${style}: figure and three macros printed (${shown.join(' | ')})`).toBe(4);
    }
  });

  test('the tour shows and points at what each step describes, in words for the device', async ({ page }, testInfo) => {
    test.skip(!onComputer(testInfo) && !onEnginePhone(testInfo), 'one computer and one phone per engine');
    const mouse = onComputer(testInfo);
    await page.goto('/');
    await page.locator('#tour-welcome-backdrop').getByRole('button', { name: 'Start Tour' }).click();
    const seen = {};
    for (let i = 0; i < 11; i++) {
      await page.waitForTimeout(150);
      const s = await page.evaluate(() => {
        const step = TOUR_STEPS[tourStep], t = step.getTarget(), r = t && t.getBoundingClientRect();
        return {
          title: document.getElementById('tour-tt-title').textContent, body: document.getElementById('tour-tt-body').textContent,
          view: document.querySelector('.view.active').id, want: step.view,
          onScreen: !t || (r.width > 0 && r.height > 0 && r.top >= 0 && r.bottom <= innerHeight + 1),
        };
      });
      seen[s.title] = s;
      if (s.want) expect(s.view, s.title).toBe('view-' + s.want);
      expect(s.onScreen, s.title + ': the highlighted part is on screen').toBe(true);
      if (i === 10) break;
      await page.locator('#tour-next-btn').click();
    }
    expect(seen['Log Food — Search'].onScreen).toBe(true);
    expect(seen['Saved Foods'].view).toBe('view-settings');
    const words = Object.values(seen).map(s => s.title + ' ' + s.body).join(' ');
    if (mouse) { expect(words).not.toMatch(/\btap\b/i); expect(words).toContain('Click this card'); expect(seen['Install Macrolog']).toBeTruthy(); }
    else { expect(words).not.toMatch(/\bclick\b/i); expect(words).toContain('Tap this card'); }
  });

  test('"Skip to menu" is first in the Tab order and takes focus to the menu', async ({ page }, testInfo) => {
    desktopOnly(testInfo);
    await seedDay(page);
    await page.goto('/');
    await page.keyboard.press('Tab');
    const skip = page.getByRole('button', { name: 'Skip to menu' });
    await expect(skip).toBeFocused();
    await expect(skip).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(navButton(page, 'Today')).toBeFocused();
  });

  test('controls respond to the pointer, and the calorie card\'s numbers can be selected', async ({ page }, testInfo) => {
    desktopOnly(testInfo);
    await seedDay(page);
    await page.goto('/');
    const border = loc => loc.evaluate(e => getComputedStyle(e).borderTopColor);
    const btn = page.getByRole('button', { name: '📅 History' });
    const before = await border(btn);
    await btn.hover();
    expect(await border(btn)).not.toBe(before);
    // Drag across the numbers: they are selected and Macro History stays shut
    const box = await page.locator('#kcal-remaining').boundingBox();
    await page.mouse.move(box.x - 30, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width + 2, box.y + box.height / 2, { steps: 5 });
    await page.mouse.up();
    expect(await page.evaluate(() => String(getSelection()))).toContain('1600');
    await expect(page.locator('#view-history')).not.toHaveClass(/\bopen\b/);
  });

  test('chart text is at least 11px in a 1024 wide window', async ({ page }, testInfo) => {
    desktopOnly(testInfo);
    await page.setViewportSize({ width: 1024, height: 768 });
    await seedDay(page);
    await page.goto('/');
    const smallest = sel => page.evaluate(sel => {
      const svg = document.querySelector(sel), k = svg.getBoundingClientRect().width / svg.viewBox.baseVal.width;
      return Math.min(...Array.from(svg.querySelectorAll('text')).map(t => parseFloat(t.getAttribute('font-size')) * k));
    }, sel);
    await openView(page, 'Trends');
    expect(await smallest('#trends-svg')).toBeGreaterThanOrEqual(11);
    await openView(page, 'Today');
    await page.locator('#dashboard-card').click({ position: { x: 8, y: 8 } });
    expect(await smallest('#hist-chart-svg')).toBeGreaterThanOrEqual(11);
  });

  test('a backup dropped on the window goes through the checked import; other files do nothing', async ({ page }, testInfo) => {
    desktopOnly(testInfo);
    await seedDay(page);
    await page.goto('/');
    const before = await allStorage(page);
    const drop = (name, type, text) => page.evaluate(([name, type, text]) => {
      const dt = new DataTransfer();
      dt.items.add(new File([text], name, { type }));
      const over = new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true });
      document.querySelector('#view-today').dispatchEvent(over);
      const ev = new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true });
      document.querySelector('#view-today').dispatchEvent(ev);
      return [over.defaultPrevented, ev.defaultPrevented];
    }, [name, type, text]);
    // Not a backup: turned away, nothing changes, the app stays
    expect(await drop('photo.png', 'image/png', 'x')).toEqual([true, true]);
    await expect(page.locator('#toast')).toContainText('Only a Macrolog backup file');
    expect(await drop('notes.json', 'application/json', '{"hello":1}')).toEqual([true, true]);
    await expect(page.locator('#toast')).toContainText('Nothing was imported');
    expect(await allStorage(page)).toEqual(before);
    // On Log Food the beta reads a dropped picture as a barcode: the backup import leaves it alone
    await openView(page, 'Log Food');
    expect(await drop('photo.png', 'image/png', 'x')).toEqual([true, true]);
    await expect(page.locator('#toast')).toContainText("Couldn't open that image"); // the barcode reader's word on a broken picture
    // ...but a backup dropped there still gets the import question
    const backup = JSON.stringify({ app: 'macrolog', settings: { kcal: 1800, protein: 120, carbs: 180, fat: 60 } });
    const asked = [];
    page.once('dialog', d => { asked.push(d.message()); d.dismiss(); });
    expect(await drop('macrolog-backup.json', 'application/json', backup)).toEqual([true, true]);
    await expect.poll(() => asked.length).toBe(1);
    expect(asked[0]).toContain('Import this backup?');
    await openView(page, 'Today');
    // A real backup: the same question as Import JSON; saying no changes nothing
    page.once('dialog', d => { asked.push(d.message()); d.dismiss(); });
    await drop('macrolog-backup.json', 'application/json', backup);
    await expect.poll(() => asked.length).toBe(2);
    expect(asked[1]).toContain('Import this backup?');
    expect(await allStorage(page)).toEqual(before);
    page.once('dialog', d => d.accept());
    await drop('macrolog-backup.json', 'application/json', backup);
    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('mt_settings')).kcal)).toBe(1800);
    await expect(page).toHaveURL(/127\.0\.0\.1/);
  });
});

// ─── Content-Security-Policy ────────────────────────────────────────────────
// Every test above already fails on a policy violation. These check what the policy blocks, and
// that the docs pages (which have their own stricter policy) still work.
test.describe('Content-Security-Policy', () => {
  test.beforeEach(async ({}, testInfo) => {
    test.skip(!onEnginePhone(testInfo), 'does not depend on screen size');
  });

  // Loads the app in a new context and returns the violations its page reports
  async function appWithPolicy(browser, userAgent) {
    const context = await browser.newContext(userAgent ? { userAgent, serviceWorkers: 'block' } : { serviceWorkers: 'block' });
    await context.route(url => url.hostname !== '127.0.0.1' && url.hostname !== 'localhost', route => route.abort());
    const violations = [];
    await watchCsp(context, violations);
    const page = await context.newPage();
    await page.goto('/');
    // Runs code the way an injected inline handler would (code from page.evaluate is exempt)
    const run = async code => {
      await page.evaluate(c => {
        const b = document.createElement('button');
        b.id = 'csp-probe'; b.textContent = 'probe'; b.setAttribute('onclick', c);
        b.style.cssText = 'position:fixed;top:0;left:0;width:60px;height:60px;z-index:2147483647';
        document.body.appendChild(b);
      }, code);
      await page.locator('#csp-probe').click({ force: true });
      const r = await page.evaluate(() => { const b = document.getElementById('csp-probe'); b.remove(); return window.__probe; });
      await page.waitForTimeout(150); // violation reports are sent after the event
      return r;
    };
    return { context, page, violations, run };
  }

  test('scripts, network and other loads are limited to what the app uses', async ({ browser }) => {
    const { context, run, violations } = await appWithPolicy(browser);
    expect(await run("var s = document.createElement('script'); s.src = 'https://cdn.example.com/x.js'; document.head.appendChild(s); window.__probe = 1;")).toBe(1);
    expect(await run("var i = document.createElement('img'); i.src = 'https://tracker.example.com/p.gif'; document.body.appendChild(i); window.__probe = 2;")).toBe(2);
    expect(await run("var f = document.createElement('iframe'); f.src = 'https://example.com/'; document.body.appendChild(f); window.__probe = 3;")).toBe(3);
    expect(await run("var b = document.createElement('base'); b.href = 'https://example.com/'; document.head.appendChild(b); var a = document.createElement('a'); a.href = 'x'; window.__probe = a.href;")).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/x$/);
    await expect.poll(() => violations.join('\n')).toContain('base-uri');
    const all = violations.join('\n');
    for (const what of ['cdn.example.com', 'tracker.example.com', 'frame-src', 'base-uri']) expect(all, what).toContain(what);
    await context.close();
  });

  // A label drawn in the page, read through the real "Upload Label" path; returns the status line
  async function scanLabelUpload(page) {
    const png = Buffer.from(await page.evaluate(() => {
      const c = document.createElement('canvas'); c.width = 640; c.height = 220;
      const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, 640, 220); x.fillStyle = '#000'; x.font = '34px sans-serif';
      x.fillText('Energy 1046kJ / 250kcal', 20, 70); x.fillText('Protein 12g', 20, 150);
      return c.toDataURL('image/png').split(',')[1];
    }), 'base64');
    const choosing = page.waitForEvent('filechooser');
    const done = page.evaluate(() => ocrFromFile());
    await (await choosing).setFiles({ name: 'label.png', mimeType: 'image/png', buffer: png });
    await done;
  }
  // Some browsers put the label reader's worker under the page's policy instead of giving it its own.
  // This serves the worker with the page's policy (or a given one) so current Chromium does the same.
  async function workerUnder(page, policy) {
    await page.route('**/vendor/tesseract-5.1.1/worker.min.js', async route => {
      const res = await route.fetch();
      await route.fulfill({ response: res, headers: { ...res.headers(), 'content-security-policy': policy } });
    });
  }

  test('the label reader still runs where its worker falls under the page policy', async ({ page, cspViolations }) => {
    test.setTimeout(60000);
    await page.goto('/');
    const policy = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content');
    expect(await page.locator('meta[http-equiv="Content-Security-Policy"]').count()).toBe(1);
    await workerUnder(page, policy);
    await scanLabelUpload(page);
    await expect(page.locator('#ocr-raw-text')).toHaveValue(/250\s*kcal/i);
    // Safari (WebKit) reports one refusal here: the reader's WebAssembly loader first tries to fetch
    // the copy built into its own file (a data: address), and when that is refused it reads the copy
    // in place. The scan above is the proof that it runs; any other refusal still fails the test.
    const builtInCopy = m => /connect-src/.test(m) && /connect to data:|blocked data\b/.test(m);
    cspViolations.splice(0, cspViolations.length, ...cspViolations.filter(m => !builtInCopy(m)));
  });

  test('a browser that refuses the label reader\'s WebAssembly gets a clear message, not a scan that never ends', async ({ page, cspViolations, pageErrors }) => {
    test.setTimeout(60000);
    await page.goto('/');
    await workerUnder(page, "script-src 'self'"); // no eval, so no WebAssembly
    await page.evaluate(() => { OCR_START_LIMIT_MS = 1500; });
    await scanLabelUpload(page);
    await expect(page.locator('#ocr-status')).toHaveText(/Label scan failed: the label reader couldn’t start in this browser/, { timeout: 15000 });
    await expect(page.locator('#ocr-progress-bar')).toBeHidden();
    // The refusal, and the worker's error that the browser passes to the page, are what this test causes
    cspViolations.length = 0;
    pageErrors.splice(0, pageErrors.length, ...pageErrors.filter(m => !/WebAssembly/.test(m)));
  });

  test('a label reader that cannot be fetched says to check the connection', async ({ page }) => {
    await page.goto('/');
    await page.route('**/vendor/tesseract-5.1.1/worker.min.js', route => route.fulfill({ status: 404, body: '' }));
    await scanLabelUpload(page);
    await expect(page.locator('#ocr-status')).toHaveText('Label scan failed: the label reader couldn’t load. Check your connection.');
  });

  // On the https site the browser itself refuses plain http except to this computer; a copy of the
  // app opened over http (like these tests) can still reach a server on the local network
  test('sync reaches a server on https, on this computer and on the local network', async ({ page }) => {
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
    const servers = ['https://macros.example.org', 'http://localhost:5001', 'http://127.0.0.1:5001', 'http://192.168.1.20:5001'];
    // Every server answers until the test ends. The app goes on syncing in the background (the sync it
    // starts as it opens, a retry a second later), so taking a server's route away while one of its
    // requests was on the way failed the test now and then ("Route is already handled"), and a request
    // that then reached the closed port was an error on the page in Safari's engine.
    const seen = Object.fromEntries(servers.map(s => [s, []]));
    for (const server of servers) {
      await page.route(server + '/**', route => {
        seen[server].push(route.request().method());
        return route.fulfill({ status: route.request().method() === 'OPTIONS' ? 204 : 200, contentType: 'application/json', headers: cors, body: '{"logs":[]}' });
      });
    }
    for (const server of servers) {
      await seedWith(page, {});
      await page.addInitScript(s => localStorage.setItem('syncServerUrl', s), server);
      await page.goto('/');
      await page.evaluate(() => fetchSyncFoodLog());
      await expect.poll(() => seen[server].length, server).toBeGreaterThan(0);
    }
  });

  test('every docs page and the 404 page work under their own policy', async ({ page, context, browserName }) => {
    if (browserName === 'chromium') await context.grantPermissions(['clipboard-read', 'clipboard-write']); // Chromium's names
    const pages = fs.readdirSync(require('path').join(__dirname, '..', 'docs')).filter(f => f.endsWith('.html'));
    expect(pages.length).toBeGreaterThan(5);
    for (const f of pages) {
      await page.goto('/docs/' + f);
      await expect(page.locator('meta[http-equiv="Content-Security-Policy"]'), f).toHaveAttribute('content', /object-src 'none'; base-uri 'none'/);
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      await page.waitForTimeout(100);
    }
    // Their scripts still run
    await page.goto('/docs/install.html');
    await expect(page.locator('.tab-pill.is-active')).toHaveCount(1);
    await page.goto('/docs/developer.html');
    const copy = page.locator('.copy-btn').first();
    await copy.evaluate(b => b.click());
    await expect(copy).toHaveText('Copied');
    await page.goto('/docs/index.html');
    await page.locator('.feature-card').first().scrollIntoViewIfNeeded();
    await expect(page.locator('.feature-card.is-visible').first()).toBeAttached();
    await page.goto('/404.html');
    await expect(page).toHaveURL(/\/$/);
  });
});

test.describe('follow-ups: recipes, saved foods, barcode, restore, Undo', () => {
  test.use({ timezoneId: 'Europe/London' });
  test.beforeEach(async ({ page }, testInfo) => {
    test.skip(!onEnginePhone(testInfo), 'does not depend on screen size');
    await page.clock.install({ time: new Date('2026-12-01T12:00:00Z') });
  });

  // On the beta a draft is shown as a draft (Draft badge, "Tap to complete") and opens its editor;
  // a finished recipe with no cooked weight (bad data) gets the "needs a cooked weight" card
  test('a recipe with no cooked weight (a beta draft) cannot be logged, says why, and is no longer a draft when completed', async ({ page }) => {
    const draft = { id: 'rd', name: 'Beta stew', totalWeight: 0, draft: true, savedAt: '2026-11-30T18:00:00.000Z', panEmpty: '', panPlusFood: '',
      totalNutrition: { kcal: 260, protein: 5.4, carbs: 56, fat: 0.6 },
      ingredients: [{ name: 'Rice', weight: 200, kcal: 130, protein: 2.7, carbs: 28, fat: 0.3 }] };
    const other = { id: 'ro', name: 'Old soup', totalWeight: 1000, servings: 4, note: 'kept', totalNutrition: { kcal: 500, protein: 20, carbs: 60, fat: 10 },
      ingredients: [{ name: 'Leek', weight: 1000, kcal: 50, protein: 2, carbs: 6, fat: 1 }] };
    await seedWith(page, { mt_recipes: [draft, other] });
    await page.goto('/');
    // Never a blank or endless figure, even if asked directly
    expect(await page.evaluate(r => Object.values(recipeNutritionForWeight(r, 100)), draft)).toEqual([0, 0, 0, 0, 0, 0, 0]);
    await openView(page, 'Recipes');
    const card = page.locator('.recipe-card').filter({ hasText: 'Beta stew' });
    await expect(card).toContainText('Draft');
    await expect(card).toContainText('Tap to complete');
    await expect(card).not.toContainText('0g total');
    // A finished recipe that lost its cooked weight cannot be logged either, and says why
    await page.evaluate(() => { const l = JSON.parse(localStorage.getItem('mt_recipes')); l.push({ ...l[0], id: 'rw', name: 'Weightless', draft: undefined }); localStorage.setItem('mt_recipes', JSON.stringify(l)); });
    await openView(page, 'Today');
    await openView(page, 'Recipes');
    const weightless = page.locator('.recipe-card').filter({ hasText: 'Weightless' });
    await expect(weightless).toContainText('needs a cooked weight');
    await weightless.locator('.recipe-name').click();
    await expect(page.locator('#toast')).toContainText('Tap Edit and enter its cooked weight');
    await expect(page.locator('#recipe-log-modal')).not.toHaveClass(/\bopen\b/);
    expect(await page.evaluate(() => localStorage.getItem('mt_logs'))).toBeNull();
    await page.evaluate(() => localStorage.setItem('mt_recipes', JSON.stringify(JSON.parse(localStorage.getItem('mt_recipes')).filter(r => r.id !== 'rw'))));
    // Completed here: finished, as the beta site saves a completed draft (its draft-only fields go),
    // so beta does not go on showing it as a draft that cannot be logged; any other field stays
    await page.evaluate(() => { const l = JSON.parse(localStorage.getItem('mt_recipes')); l[0].note = 'kept'; localStorage.setItem('mt_recipes', JSON.stringify(l)); });
    await openView(page, 'Today');
    await openView(page, 'Recipes');
    await card.getByRole('button', { name: 'Edit' }).click();
    await page.fill('#recipe-total-weight', '500');
    await page.locator('#recipe-edit-modal').getByRole('button', { name: 'Save Recipe' }).click();
    const saved = (await stored(page, 'mt_recipes'))[0];
    const { draft: _d, savedAt: _s, panEmpty: _e, panPlusFood: _f, ...finished } = draft;
    expect(saved).toEqual({ ...finished, note: 'kept', totalWeight: 500, totalNutrition: { kcal: 260, protein: 5.4, carbs: 56, fat: 0.6, fibre: 0, sugar: 0, sodium: 0 } });
    await expect(card).toContainText('500g total');
    await card.locator('.recipe-name').click();
    await page.fill('#recipe-weight-input', '100');
    await page.locator('#recipe-log-modal').getByRole('button', { name: 'Add to Log' }).click();
    const e = (await stored(page, 'mt_logs'))[0].entries[0];
    expect([e.name, e.kcal, e.protein, e.carbs, e.fat]).toEqual(['Beta stew', 52, 1.1, 11.2, 0.1]);
    // Servings cleared in the editor are gone; other fields stay
    await page.locator('.recipe-card').filter({ hasText: 'Old soup' }).getByRole('button', { name: 'Edit' }).click();
    await page.fill('#recipe-servings', '');
    await page.locator('#recipe-edit-modal').getByRole('button', { name: 'Save Recipe' }).click();
    const soup = (await stored(page, 'mt_recipes'))[1];
    expect([soup.servings, soup.note, soup.totalWeight]).toEqual([undefined, 'kept', 1000]);
  });

  test('"Save to your foods" in the edit sheet updates the figures it shows and keeps every other saved detail', async ({ page }) => {
    const granola = { id: 'cf1', name: 'Granola', kcal: 450, protein: 10, carbs: 60, fat: 18, fibre: 7, sugar: 20, satFat: 3, sodium: 0.2,
      potassium: 300, cholesterol: 0, barcode: '5012345678900', defaultWeight: 50, brand: 'Kept as it is' };
    const nuts = { id: 'cf2', name: 'Nuts', kcal: 600, protein: 20, carbs: 10, fat: 50 };
    await seedWith(page, { mt_custom_foods: [granola, nuts], mt_logs: [{ date: '2026-12-01', entries: [
      { id: 'e1', name: 'Granola', meal: 'Breakfast', weight: 50, kcal: 225, protein: 5, carbs: 30, fat: 9, fibre: 3.5, sugar: 10, sodium: 0.1, barcode: '5012345678900' },
      { id: 'e2', name: 'Nuts', meal: 'Snacks', weight: 30, kcal: 180, protein: 6, carbs: 3, fat: 15, fibre: 2.4, sugar: 1.2, sodium: 0.003 }] }] });
    await page.goto('/');
    const save = async (name, kcal) => {
      await page.locator('#food-log-list .log-entry').filter({ hasText: name }).getByTitle('Edit').click();
      await page.fill('#edit-kcal', kcal);
      await page.locator('#edit-entry-modal').getByRole('button', { name: 'Save to your foods', exact: true }).click();
    };
    await save('Granola', '250');
    await save('Nuts', '195');
    const [g, n] = await stored(page, 'mt_custom_foods');
    expect(g).toEqual({ ...granola, kcal: 500 });
    // A saved food without fibre, sugar or sodium takes them from the logged entry, per 100 g
    expect(n).toEqual({ ...nuts, kcal: 650, defaultWeight: 30, barcode: null, fibre: 8, sugar: 4, sodium: 0.01 });
  });

  test('a barcode lookup that never gets an answer gives up after 10 seconds, like search, and falls back as offline', async ({ page }) => {
    const remembered = { name: 'Remembered bar', kcal: 400, protein: 8, carbs: 50, fat: 18, defaultWeight: 40, barcode: '5000112637922' };
    await seedWith(page, { mt_barcode_cache: { '5000112637922': remembered } });
    let asked = 0;
    await page.route('https://world.openfoodfacts.org/api/v0/product/**', () => { asked++; }); // never answers
    await page.goto('/');
    await openView(page, 'Log Food');
    const lookUp = code => page.evaluate(c => { document.getElementById('barcode-input').value = c; lookupTypedBarcode(); }, code);
    // A remembered copy is used
    await lookUp('5000112637922');
    await expect(page.locator('#scan-status')).toHaveText('Looking up barcode…');
    await expect.poll(() => asked).toBe(1);
    await page.clock.runFor(9000);
    await expect(page.locator('#weight-modal')).not.toHaveClass(/\bopen\b/);
    await page.clock.runFor(1500);
    await expect(page.locator('#weight-modal')).toHaveClass(/\bopen\b/);
    await expect(page.locator('#weight-modal')).toContainText('Remembered bar');
    await page.locator('#weight-modal .modal-close').click();
    // With none, the usual "not found" message
    await lookUp('5000112637939');
    await expect.poll(() => asked).toBe(2);
    await page.clock.runFor(10500);
    await expect(page.locator('#scan-status')).toHaveText('Product not found — try search tab.');
    await expect(page.locator('#toast')).toHaveText('Barcode not found — try search');
  });

  test('the tour\'s Trends step describes the one chart Trends has', async ({ page }) => {
    await seedWith(page, {});
    await page.goto('/');
    const body = await page.evaluate(() => TOUR_STEPS.find(s => s.view === 'trends').body);
    // The beta's chart also has a 7-day average line, and ranges up to a year
    expect(body).toContain('One chart shows your calories, split into protein, carbs and fat, with a 7-day average and your weight');
    expect(body).toContain('2 weeks to a year');
    expect(body).not.toMatch(/charts/);
    expect(await page.locator('#view-trends svg#trends-svg').count()).toBe(1);
  });

  test('Restore pre-tour backup asks before an older backup replaces newer entries, and a second tap brings them back', async ({ page }) => {
    await seedWith(page, {});
    await page.goto('/');
    const dialogs = [];
    let answer = true;
    page.on('dialog', d => { dialogs.push(d.message()); answer ? d.accept() : d.dismiss(); });
    const restore = () => Promise.all([page.waitForEvent('load'), page.evaluate(() => restoreTourBackup())]);
    // Tour examples left behind: taken away with no question, as before
    await page.evaluate(() => tourStart());
    await expect(page.locator('#food-log-list')).toContainText('Porridge with Berries');
    await restore();
    expect(dialogs).toEqual([]);
    expect(Object.keys(await allStorage(page)).filter(k => /^mt_(logs|weight_log|water_log|tour_demo_active|restore_undo)$/.test(k))).toEqual([]);
    // An older version's backup, with newer food and a newer weigh-in logged since
    const food = (id, date) => ({ date, entries: [{ id, name: 'Food ' + id, meal: 'Lunch', kcal: 100, protein: 1, carbs: 1, fat: 1, weight: 100 }] });
    const older = { logs: [food('a', '2026-11-29')], weights: [{ date: '2026-11-29', weight: 80 }] };
    const now = { logs: [food('a', '2026-11-29'), food('b', '2026-12-01')], weights: [{ date: '2026-11-29', weight: 80 }, { date: '2026-12-01', weight: 79.5 }], water: { '2026-12-01': 750 } };
    await page.evaluate(({ older, now }) => {
      localStorage.setItem('mt_logs', JSON.stringify(now.logs));
      localStorage.setItem('mt_weight_log', JSON.stringify(now.weights));
      localStorage.setItem('mt_water_log', JSON.stringify(now.water));
      localStorage.setItem('mt_tour_backup_mt_logs', JSON.stringify(older.logs));
      localStorage.setItem('mt_tour_backup_mt_weight_log', JSON.stringify(older.weights));
    }, { older, now });
    const before = await allStorage(page);
    // Cancel changes nothing at all
    answer = false;
    await page.evaluate(() => restoreTourBackup());
    expect(dialogs).toHaveLength(1);
    expect(dialogs[0]).toContain('replaces your food log, weigh-ins on this device with that earlier copy, whose newest record is for');
    expect(dialogs[0]).toContain('Nov 29');
    expect(dialogs[0]).toContain('Anything logged since then will be replaced');
    expect(await allStorage(page)).toEqual(before);
    // OK puts the backup back and keeps what it replaced
    answer = true;
    await restore();
    let s = await allStorage(page);
    expect([JSON.parse(s.mt_logs), JSON.parse(s.mt_weight_log), s.mt_water_log]).toEqual([older.logs, older.weights, before.mt_water_log]);
    expect(Object.keys(s).filter(k => k.startsWith('mt_tour_backup_'))).toEqual([]);
    expect(JSON.parse(s.mt_restore_undo).data).toEqual({ mt_logs: before.mt_logs, mt_weight_log: before.mt_weight_log });
    // The same button again asks, then brings back exactly what was there
    await restore();
    expect(dialogs).toHaveLength(3);
    expect(dialogs[2]).toContain('Bring back what you had before the last restore');
    s = await allStorage(page);
    delete s.mt_ios_storage_notice; // an iPhone notes when it showed its storage notice
    const expected = { ...before };
    delete expected.mt_tour_backup_mt_logs; delete expected.mt_tour_backup_mt_weight_log;
    expect(s).toEqual(expected);
    // A backup holding everything there is now needs no question, and keeps no copy
    await page.evaluate(c => localStorage.setItem('mt_tour_backup_mt_logs', JSON.stringify(JSON.parse(localStorage.getItem('mt_logs')).concat([c]))), food('c', '2026-11-01'));
    await restore();
    expect(dialogs).toHaveLength(3);
    s = await allStorage(page);
    expect([JSON.parse(s.mt_logs).length, s.mt_restore_undo]).toEqual([3, undefined]);
  });

  test('a restore cut short by full storage changes nothing and keeps the backup', async ({ page }) => {
    await seedWith(page, {});
    await page.goto('/');
    page.on('dialog', d => d.accept());
    const older = [{ date: '2026-11-29', entries: [{ id: 'a', name: 'Food a', meal: 'Lunch', kcal: 100 }] }];
    const now = older.concat([{ date: '2026-12-01', entries: [{ id: 'b', name: 'Food b', meal: 'Lunch', kcal: 100 }] }]);
    await page.evaluate(({ older, now }) => {
      localStorage.setItem('mt_logs', JSON.stringify(now));
      localStorage.setItem('mt_weight_log', JSON.stringify([{ date: '2026-12-01', weight: 79 }]));
      localStorage.setItem('mt_tour_backup_mt_logs', JSON.stringify(older));
      localStorage.setItem('mt_tour_backup_mt_weight_log', JSON.stringify([{ date: '2026-11-29', weight: 80 }]));
      // The food log goes back, then the weigh-ins do not fit
      const real = Storage.prototype.setItem;
      Storage.prototype.setItem = function (k, v) { if (k === 'mt_weight_log') throw new DOMException('full', 'QuotaExceededError'); return real.call(this, k, v); };
    }, { older, now });
    const before = await allStorage(page);
    await page.evaluate(() => restoreTourBackup());
    await expect(page.locator('#restore-result')).toContainText('storage is full');
    // Nothing replaced, both backups still there, and no undo copy that a later tap could overwrite
    expect(await allStorage(page)).toEqual(before);
  });

  test('at start-up an older version\'s backup is put back only when it holds everything stored now', async ({ page }) => {
    const real = [{ date: '2026-12-01', entries: [{ id: 'r', name: 'Real food', meal: 'Lunch', kcal: 100 }] }];
    const ancient = [{ date: '2026-08-29', entries: [{ id: 'o', name: 'Old food', meal: 'Lunch', kcal: 50 }] }];
    // No tour running: the log is the user's own and the backup lacks it; the water backup holds all there is now
    await seedWith(page, { mt_logs: real, mt_tour_backup_mt_logs: ancient,
      mt_water_log: { '2026-08-29': 500 }, mt_tour_backup_mt_water_log: { '2026-08-29': 500, '2026-08-28': 250 } });
    await page.goto('/');
    await expect(page.locator('#food-log-list')).toContainText('Real food');
    expect(await stored(page, 'mt_logs')).toEqual(real);
    expect(await stored(page, 'mt_tour_backup_mt_logs')).toEqual(ancient); // kept for the Settings button, which asks
    expect(await stored(page, 'mt_water_log')).toEqual({ '2026-08-29': 500, '2026-08-28': 250 });
    expect(await stored(page, 'mt_tour_backup_mt_water_log')).toBeNull();
  });

  test('the Undo after a delete shows above the calorie breakdown and the targets wizard', async ({ page }) => {
    await seedWith(page, { mt_logs: [{ date: '2026-12-01', entries: [
      { id: 'a', name: 'Apple', meal: 'Lunch', kcal: 100, protein: 1, carbs: 1, fat: 1 },
      { id: 'b', name: 'Bread', meal: 'Lunch', kcal: 100, protein: 1, carbs: 1, fat: 1 }] }] });
    await page.goto('/');
    const undo = page.locator('#toast .toast-action');
    const onTop = () => page.evaluate(() => {
      const b = document.querySelector('#toast .toast-action'), r = b.getBoundingClientRect();
      return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === b;
    });
    const row = name => page.locator('#food-log-list .log-entry').filter({ hasText: name });
    await row('Apple').getByTitle('Delete').click();
    await page.evaluate(() => showMacroBreakdown('kcal', 'Calories', 'kcal'));
    await page.clock.runFor(400); // the toast's move to the top
    expect(await onTop()).toBe(true);
    await undo.click();
    await expect(row('Apple')).toHaveCount(1);
    await page.evaluate(() => closeMacroBreakdown());
    await row('Bread').getByTitle('Delete').click();
    await page.evaluate(() => openTDEEWizard());
    await page.clock.runFor(400);
    expect(await onTop()).toBe(true);
    await undo.click();
    await expect(row('Bread')).toHaveCount(1);
  });
});
