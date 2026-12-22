// Desktop extras: previous and next day, the sidebar's sync status, keyboard shortcuts and the
// wide layouts. Checked on one computer per engine (Chrome, Safari, Firefox); they need a mouse-and-keyboard window.
const { test: base, expect } = require('playwright/test');

const TARGETS = { kcal: 2000, protein: 150, carbs: 200, fat: 70, fibre: 30, sugarLimit: 60 };
// Not port 9: Firefox and WebKit refuse it (a blocked port) before page.route sees the request
const SYNC_URL = 'http://127.0.0.1:5999';

const test = base.extend({
  // Only the local test server is reachable; a test that wants a sync server adds its own route
  context: async ({ context }, use) => {
    await context.route(
      url => url.protocol.startsWith('http') && url.hostname !== '127.0.0.1' && url.hostname !== 'localhost',
      route => route.abort(),
    );
    await use(context);
  },
  pageErrors: [async ({ page }, use) => {
    const errors = [];
    page.on('pageerror', err => errors.push(err.message));
    await use(errors);
    expect(errors, 'uncaught errors on the page').toEqual([]);
  }, { auto: true }],
});

// Every group but the last needs the desktop layout with a mouse and keyboard: one computer per engine
const COMPUTERS = ['desktop-chrome', 'desktop-safari', 'desktop-firefox'];
const desktopOnly = () => test.beforeEach(async ({}, testInfo) => {
  test.skip(!COMPUTERS.includes(testInfo.project.name), 'desktop layout with a mouse and keyboard');
});

// Local calendar dates, as the app keys its days
function dayKey(offset) {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
const entry = (id, name, kcal) => ({ id, name, meal: 'Lunch', kcal, protein: 10, carbs: 20, fat: 5, weight: 100 });

async function seed(page, extra = {}) {
  await page.addInitScript(({ targets, extra }) => {
    if (!location.protocol.startsWith('http') || sessionStorage.getItem('mt_test_seeded')) return;
    sessionStorage.setItem('mt_test_seeded', '1');
    localStorage.setItem('mt_tour_complete', '1');
    localStorage.setItem('mt_onboarding_offered', '1');
    localStorage.setItem('mt_settings', JSON.stringify(targets));
    for (const k in extra) localStorage.setItem(k, typeof extra[k] === 'string' ? extra[k] : JSON.stringify(extra[k]));
  }, { targets: TARGETS, extra });
}

function nav(page, label) {
  return page.locator('nav').getByRole('button', { name: label, exact: true });
}
const activeView = page => page.evaluate(() => document.querySelector('.view.active').id);

test.describe('previous and next day', () => {
  desktopOnly();
  test('the arrows move a day at a time up to today, and Log Food says which day it adds to', async ({ page }) => {
    await seed(page, { mt_logs: [{ date: dayKey(-1), entries: [entry('y1', 'Yesterday soup', 250)] }, { date: dayKey(0), entries: [entry('t1', 'Today pasta', 600)] }] });
    await page.goto('/');
    const label = page.locator('#today-date-label');
    await expect(label).toHaveText('Today');
    await expect(page.locator('#day-next-btn')).toBeDisabled();
    await expect(page.locator('#day-today-btn')).toBeHidden();
    await expect(page.locator('#today-food-log-card')).toContainText('Today pasta');

    await page.locator('#day-prev-btn').click();
    await expect(label).not.toHaveText('Today');
    await expect(page.locator('#today-food-log-card')).toContainText('Yesterday soup');
    await expect(page.locator('#day-next-btn')).toBeEnabled();
    await expect(page.locator('#day-today-btn')).toBeVisible();

    // Log Food names the day food goes to, and can switch back to today
    await nav(page, 'Log Food').click();
    const note = page.locator('#log-date-note');
    await expect(note).toBeVisible();
    const yesterdayName = await page.evaluate(k => new Date(k + 'T00:00:00').toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' }), dayKey(-1));
    await expect(note).toContainText('Adding to ' + yesterdayName);
    // A screen reader hears it with the search box, and the weight sheet (Search, Scan, Frequent, Manual) says it too
    await expect(page.locator('#search-input')).toHaveAttribute('aria-describedby', 'log-date-text');
    await page.evaluate(() => showWeightModal({ name: 'Oats', kcal100: 380, protein100: 13, carbs100: 60, fat100: 7 }));
    await expect(page.locator('#weight-log-day')).toHaveText('Adding to ' + yesterdayName);
    await page.keyboard.press('Escape');
    await note.getByRole('button', { name: 'Add to today instead' }).click();
    await expect(note).toBeHidden();
    await expect(page.locator('#search-input')).not.toHaveAttribute('aria-describedby', /.*/);
    await page.evaluate(() => showWeightModal({ name: 'Oats', kcal100: 380, protein100: 13, carbs100: 60, fat100: 7 }));
    await expect(page.locator('#weight-log-day')).toBeHidden();
    await page.keyboard.press('Escape');
    await nav(page, 'Today').click();
    await expect(label).toHaveText('Today');

    // Next stops at today; Back to today returns from further back
    await page.locator('#day-prev-btn').click();
    await page.locator('#day-prev-btn').click();
    await page.locator('#day-next-btn').click();
    await expect(page.locator('#today-food-log-card')).toContainText('Yesterday soup');
    await page.locator('#day-today-btn').click();
    await expect(label).toHaveText('Today');
    await expect(page.locator('#day-next-btn')).toBeDisabled();
    // Nothing stored changed while moving between days
    expect(JSON.parse(await page.evaluate(() => localStorage.getItem('mt_logs'))).length).toBe(2);
  });

  test('the arrows are not shown on a phone-width window', async ({ page }) => {
    await page.setViewportSize({ width: 800, height: 900 });
    await seed(page);
    await page.goto('/');
    await expect(page.locator('#day-prev-btn')).toBeHidden();
    await expect(page.locator('#day-next-btn')).toBeHidden();
    await expect(page.locator('#side-foot')).toBeHidden();
  });
});

test.describe('keyboard shortcuts', () => {
  desktopOnly();
  test('number keys, / and the day keys work when no box has the cursor', async ({ page }) => {
    await seed(page, { mt_logs: [{ date: dayKey(-1), entries: [entry('y1', 'Yesterday soup', 250)] }] });
    await page.goto('/');
    await page.locator('#today-date-label').click(); // focus on the page, not a field

    await page.keyboard.press('2');
    expect(await activeView(page)).toBe('view-log');
    // Log Food puts the cursor in its search box on a computer; Esc leaves the box
    await expect(page.locator('#search-input')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.locator('#search-input')).not.toBeFocused();
    await page.keyboard.press('3');
    expect(await activeView(page)).toBe('view-recipes');
    await page.keyboard.press('6');
    expect(await activeView(page)).toBe('view-fasting');

    // / opens food search with the cursor in the box, and does not type itself
    await page.keyboard.press('/');
    expect(await activeView(page)).toBe('view-log');
    await expect(page.locator('#search-input')).toBeFocused();
    await expect(page.locator('#search-input')).toHaveValue('');
    // Typing digits in a box types them
    await page.keyboard.type('123');
    await expect(page.locator('#search-input')).toHaveValue('123');
    expect(await activeView(page)).toBe('view-log');

    // T goes to Today; ← and → move the day there
    await page.locator('#search-input').blur();
    await page.keyboard.press('t');
    expect(await activeView(page)).toBe('view-today');
    await page.keyboard.press('ArrowLeft');
    await expect(page.locator('#today-food-log-card')).toContainText('Yesterday soup');
    await page.keyboard.press('ArrowRight');
    await expect(page.locator('#today-date-label')).toHaveText('Today');
    await page.keyboard.press('ArrowRight'); // never past today
    await expect(page.locator('#today-date-label')).toHaveText('Today');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('t');
    await expect(page.locator('#today-date-label')).toHaveText('Today');

    // Ctrl and Cmd combinations stay the browser's
    await page.keyboard.press('Control+2');
    expect(await activeView(page)).toBe('view-today');
  });

  test('after a page key, Space cannot press a button on the page that was left', async ({ page }) => {
    await seed(page, { mt_water_log: { [dayKey(0)]: 500 } });
    await page.goto('/');
    await page.locator('#water-card button', { hasText: '+250ml' }).click();
    const water = () => page.evaluate(k => JSON.parse(localStorage.getItem('mt_water_log'))[k], dayKey(0));
    expect(await water()).toBe(750);
    await page.keyboard.press('3');
    expect(await activeView(page)).toBe('view-recipes');
    await expect(page.locator('#view-recipes [aria-level="1"]')).toBeFocused();
    await page.keyboard.press('Space');
    await page.keyboard.press('Enter');
    expect(await water()).toBe(750);
  });

  test('Next at today and Back to today leave focus on the page, not at the top', async ({ page }) => {
    await seed(page);
    await page.goto('/');
    await page.locator('#day-prev-btn').click();
    await page.locator('#day-next-btn').click();
    await expect(page.locator('#day-next-btn')).toBeDisabled();
    await expect(page.locator('#today-date-label')).toBeFocused();
    await page.locator('#day-prev-btn').click();
    await page.locator('#day-today-btn').click();
    await expect(page.locator('#today-date-label')).toBeFocused();
  });

  test('a recipe logged while another day is shown says which day', async ({ page }) => {
    const recipe = { id: 'r1', name: 'Curry', ingredients: [{ name: 'Rice', weight: 100, kcal100: 130, protein100: 3, carbs100: 28, fat100: 0.3 }], totalWeight: 100, servings: 1, totalNutrition: { kcal: 130, protein: 3, carbs: 28, fat: 0.3 } };
    await seed(page, { mt_recipes: [recipe] });
    await page.goto('/');
    await page.locator('#day-prev-btn').click();
    await nav(page, 'Recipes').click();
    await page.locator('#recipes-list .recipe-card').first().click();
    await expect(page.locator('#recipe-log-modal')).toHaveClass(/\bopen\b/);
    const yesterdayName = await page.evaluate(k => new Date(k + 'T00:00:00').toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' }), dayKey(-1));
    await expect(page.locator('#recipe-log-day')).toHaveText('Adding to ' + yesterdayName);
    await page.keyboard.press('Escape');
    await page.locator('#view-recipes [aria-level="1"]').click();
    await page.keyboard.press('t');
    await nav(page, 'Recipes').click();
    await page.locator('#recipes-list .recipe-card').first().click();
    await expect(page.locator('#recipe-log-day')).toBeHidden();
  });

  test('nothing happens with a sheet open, or in the notes box', async ({ page }) => {
    await seed(page);
    await page.goto('/');
    await page.getByRole('button', { name: /History/ }).first().click();
    await expect(page.locator('#date-modal')).toHaveClass(/\bopen\b/);
    await page.keyboard.press('2');
    expect(await activeView(page)).toBe('view-today');
    await expect(page.locator('#date-modal')).toHaveClass(/\bopen\b/);
    await page.keyboard.press('Escape');
    await expect(page.locator('#date-modal')).not.toHaveClass(/\bopen\b/);

    const notes = page.locator('#today-notes-card textarea');
    await notes.click();
    await page.keyboard.type('2 eggs/toast ?');
    await expect(notes).toHaveValue('2 eggs/toast ?');
    expect(await activeView(page)).toBe('view-today');
    await expect(page.locator('#shortcuts-modal')).not.toHaveClass(/\bopen\b/);
  });

  test('? lists them, numbered as the menu shows, and they can be turned off', async ({ page }) => {
    // Recipes hidden from the menu: 3 is then Settings
    await seed(page, { mt_display_prefs: { tabs: { recipes: false } } });
    await page.goto('/');
    await page.locator('#today-date-label').click();
    await page.keyboard.press('?');
    const sheet = page.locator('#shortcuts-modal');
    await expect(sheet).toHaveClass(/\bopen\b/);
    await expect(sheet.locator('tr', { hasText: 'Settings' }).locator('kbd')).toHaveText('3');
    await expect(sheet).not.toContainText('Recipes');
    await expect(sheet).not.toContainText('Sync now'); // no sync server set up
    await expect(nav(page, 'Settings')).toHaveAttribute('aria-keyshortcuts', '3');
    await page.keyboard.press('Escape');
    await page.keyboard.press('3');
    expect(await activeView(page)).toBe('view-settings');

    // Turned off: single keys do nothing, Esc still closes
    await page.locator('#side-keys').click();
    await expect(sheet).toHaveClass(/\bopen\b/);
    await sheet.locator('.toggle-switch').click();
    expect(await page.evaluate(() => localStorage.getItem('mt_shortcuts'))).toBe('off');
    await expect(page.locator('#shortcuts-off-note')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(sheet).not.toHaveClass(/\bopen\b/);
    await expect(page.locator('#side-keys')).toBeHidden();
    await page.keyboard.press('1');
    expect(await activeView(page)).toBe('view-settings');
    await expect(nav(page, 'Today')).not.toHaveAttribute('aria-keyshortcuts', /.*/);

    // Back on from Settings
    await page.locator('#settings-shortcuts-btn').click();
    await sheet.locator('.toggle-switch').click();
    expect(await page.evaluate(() => localStorage.getItem('mt_shortcuts'))).toBeNull();
    await page.keyboard.press('Escape');
    await expect(page.locator('#settings-shortcuts-btn')).toBeFocused(); // focus back where it was
    await page.keyboard.press('1');
    expect(await activeView(page)).toBe('view-today');
  });

  test('with Today hidden from the menu, the day keys still work on Today and are listed there', async ({ page }) => {
    await seed(page, { mt_display_prefs: { tabs: { today: false } } });
    await page.goto('/');
    expect(await activeView(page)).toBe('view-today'); // the app still opens on Today
    const label = page.locator('#today-date-label');
    await label.click();
    await page.keyboard.press('?');
    const sheet = page.locator('#shortcuts-modal');
    await expect(sheet).toContainText('Previous or next day');
    await expect(sheet).toContainText('Back to today');
    await page.keyboard.press('Escape');
    await page.keyboard.press('ArrowLeft');
    await expect(label).not.toHaveText('Today');
    await page.keyboard.press('t');
    await expect(label).toHaveText('Today');
    // On another page there is no Today to go back to, so T does nothing and the list leaves it out
    await page.keyboard.press('1');
    const now = await activeView(page);
    expect(now).not.toBe('view-today');
    await page.locator('.view.active [aria-level="1"]').first().click();
    await page.keyboard.press('t');
    expect(await activeView(page)).toBe(now);
    await page.keyboard.press('?');
    await expect(sheet).not.toContainText('Back to today');
  });
});

test.describe('sync status in the sidebar', () => {
  desktopOnly();
  test('hidden without a sync server', async ({ page }) => {
    await seed(page);
    await page.goto('/');
    await expect(page.locator('#side-sync')).toBeHidden();
    await expect(page.locator('#side-keys')).toBeVisible();
  });

  test('says when it last synced, and clicking it syncs', async ({ page }) => {
    let gets = 0;
    await page.route(SYNC_URL + '/**', route => {
      if (route.request().method() === 'GET') { gets++; return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ rev: 'r1', data: {} }) }); }
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ rev: 'r2' }) });
    });
    await seed(page, { syncServerUrl: SYNC_URL, mt_logs: [{ date: dayKey(0), entries: [entry('t1', 'Today pasta', 600)] }] });
    await page.goto('/');
    const status = page.locator('#side-sync');
    await expect(status).toBeVisible();
    await expect(status).toHaveAttribute('data-state', 'ok');
    await expect(page.locator('#side-sync-state')).toHaveText('Synced');
    await expect(page.locator('#side-sync-when')).toHaveText('just now');
    const before = gets;
    await status.click();
    await expect.poll(() => gets).toBeGreaterThan(before);
    await expect(status).toHaveAttribute('data-state', 'ok');
    // The time moves on without a sync
    await page.evaluate(() => {
      const b = JSON.parse(localStorage.getItem('mt_sync_base'));
      b.at = Date.now() - 5 * 60 * 1000;
      localStorage.setItem('mt_sync_base', JSON.stringify(b));
      renderSideSync(true);
    });
    await expect(page.locator('#side-sync-when')).toHaveText('5 min ago');
  });

  test('says why it is failing, and that it is paused', async ({ page }) => {
    await page.route(SYNC_URL + '/**', route => route.abort());
    await seed(page, { syncServerUrl: SYNC_URL });
    await page.goto('/');
    const status = page.locator('#side-sync');
    await expect(status).toHaveAttribute('data-state', 'failed');
    await expect(page.locator('#side-sync-state')).toHaveText('Sync failing');
    await expect(page.locator('#side-sync-when')).toHaveText('server offline?');
    await expect(status).toHaveAttribute('title', /^Sync failing since .* — server offline\? Click to sync now\.$/);
    await expect(status).toHaveAttribute('aria-label', 'Sync status: Sync failing (server offline?). Sync now');

    await page.evaluate(() => setSyncBadge('paused'));
    await expect(status).toHaveAttribute('data-state', 'paused');
    await expect(page.locator('#side-sync-state')).toHaveText('Sync paused');
    await expect(page.locator('#side-sync-when')).toHaveText('Needs your review');
    await expect(status).toHaveAttribute('aria-label', 'Sync status: Sync paused (Needs your review). Review');
    await expect(status).toHaveAttribute('title', 'Sync paused (Needs your review). Click to review.');

    // A failure noted by another tab shows here too, and the half-minute redraw keeps it
    await page.evaluate(() => { setSyncBadge(''); localStorage.setItem('mt_sync_failing', JSON.stringify({ since: Date.now(), text: 'Sync failing since Wed 10:00 — wrong API key' })); renderSideSync(); renderSideSync(); });
    await expect(page.locator('#side-sync-when')).toHaveText('wrong API key');
  });

  test('the Ko-fi card sits above the sidebar foot', async ({ page }) => {
    await page.route(SYNC_URL + '/**', route => route.abort());
    await seed(page, { syncServerUrl: SYNC_URL });
    await page.goto('/');
    await expect(page.locator('#side-sync')).toBeVisible();
    const kofi = page.locator('#kofi-overlay');
    await expect(kofi).toBeVisible();
    await page.waitForTimeout(500); // it slides in
    const k = await kofi.boundingBox(), f = await page.locator('#side-foot').boundingBox();
    expect(k.y + k.height).toBeLessThanOrEqual(f.y + 1);
    // Too short for the card, the foot and the menu: the card steps aside rather than cover Fasting
    await page.setViewportSize({ width: 1024, height: 560 });
    await expect(kofi).toBeHidden();
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(kofi).toBeVisible();
  });

  test('in a very short window the foot never covers the menu', async ({ page }) => {
    await page.route(SYNC_URL + '/**', route => route.abort());
    await seed(page, { syncServerUrl: SYNC_URL });
    await page.goto('/');
    const foot = page.locator('#side-foot'), fasting = nav(page, 'Fasting');
    await expect(page.locator('#side-keys')).toBeVisible();
    for (const height of [600, 470, 430, 380, 330]) {
      await page.setViewportSize({ width: 1280, height });
      await page.waitForTimeout(100);
      const f = await fasting.boundingBox();
      if (await foot.isVisible()) {
        const b = await foot.boundingBox();
        expect(b.y, 'foot top at ' + height + 'px').toBeGreaterThanOrEqual(f.y + f.height);
      }
    }
    // At its shortest the foot has stepped aside and Fasting can be clicked
    await expect(foot).toBeHidden();
    await fasting.click();
    expect(await activeView(page)).toBe('view-fasting');
    // Room again: everything is back
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(foot).toBeVisible();
    await expect(page.locator('#side-keys')).toBeVisible();
    await expect(page.locator('#side-sync-when')).toBeVisible();
  });

  test('looks unusable while a sheet is open, and hides during the tour', async ({ page }) => {
    await page.route(SYNC_URL + '/**', route => route.abort());
    await seed(page, { syncServerUrl: SYNC_URL });
    await page.goto('/');
    await page.getByRole('button', { name: /History/ }).first().click();
    await expect(page.locator('#side-foot')).toHaveCSS('opacity', '0.45');
    await page.keyboard.press('Escape');
    await expect(page.locator('#side-foot')).toHaveCSS('opacity', '1');
    // During the tour it is hidden (the tour only lets the menu through)
    await page.evaluate(() => document.getElementById('tour-overlay').classList.add('active'));
    await expect(page.locator('#side-foot')).toHaveCSS('visibility', 'hidden');
    await page.evaluate(() => document.getElementById('tour-overlay').classList.remove('active'));
    await expect(page.locator('#side-foot')).toHaveCSS('visibility', 'visible');
  });
});

test.describe('wide layouts', () => {
  desktopOnly();
  test('Meal Breakdown moves beside the calorie card, and Today has three columns on a large monitor', async ({ page }) => {
    await seed(page, { mt_logs: [{ date: dayKey(0), entries: [entry('t1', 'Today pasta', 600)] }] });
    await page.goto('/');
    const where = () => page.evaluate(() => document.getElementById('meal-breakdown-card').parentElement.className);
    await expect(page.locator('#meal-breakdown-card')).toBeVisible();
    expect(await where()).toBe('today-side');

    await page.setViewportSize({ width: 1920, height: 1080 });
    await expect.poll(where).toBe('today-main');
    const ring = await page.locator('#dashboard-card').boundingBox();
    const log = await page.locator('#today-food-log-card').boundingBox();
    const water = await page.locator('#water-card').boundingBox();
    expect(log.x).toBeGreaterThan(ring.x + ring.width);
    expect(water.x).toBeGreaterThan(log.x + log.width);
    expect(Math.abs(log.y - ring.y)).toBeLessThan(2); // the food log starts at the top

    await page.setViewportSize({ width: 1280, height: 800 });
    await expect.poll(where).toBe('today-side');
    await page.setViewportSize({ width: 800, height: 900 });
    await expect.poll(where).toBe('today-main');
    expect(await page.evaluate(() => document.getElementById('meal-breakdown-card').previousElementSibling.id)).toBe('dashboard-card');
  });

  test('recipes sit side by side', async ({ page }) => {
    const recipe = (id, name) => ({ id, name, ingredients: [{ name: 'Rice', weight: 100, kcal100: 130, protein100: 3, carbs100: 28, fat100: 0.3 }], totalWeight: 100, servings: 1, totalNutrition: { kcal: 130, protein: 3, carbs: 28, fat: 0.3 } });
    await seed(page, { mt_recipes: [recipe('r1', 'Curry'), recipe('r2', 'Chilli'), recipe('r3', 'Soup')] });
    await page.goto('/');
    await nav(page, 'Recipes').click();
    const cards = page.locator('#recipes-list > .recipe-card');
    await expect(cards).toHaveCount(3);
    const a = await cards.nth(0).boundingBox(), b = await cards.nth(1).boundingBox();
    expect(Math.abs(a.y - b.y)).toBeLessThan(2);
    expect(b.x).toBeGreaterThan(a.x + a.width);
  });
});

test.describe('phones, tablets and narrow windows', () => {
  test('the keys do nothing and the menu gets no key hints', async ({ page }, testInfo) => {
    test.skip(!['desktop-chrome', 'android-pixel-7'].includes(testInfo.project.name), 'one phone and one narrow computer window');
    if (testInfo.project.name === 'desktop-chrome') await page.setViewportSize({ width: 800, height: 900 });
    await seed(page, { mt_logs: [{ date: dayKey(-1), entries: [entry('y1', 'Yesterday soup', 250)] }] });
    await page.goto('/');
    await page.locator('#today-date-label').click();
    for (const key of ['3', '?', 'ArrowLeft', '/', 't']) await page.keyboard.press(key);
    expect(await activeView(page)).toBe('view-today');
    await expect(page.locator('#today-date-label')).toHaveText('Today');
    await expect(page.locator('#shortcuts-modal')).not.toHaveClass(/\bopen\b/);
    for (const b of await page.locator('nav button').all()) {
      expect(await b.getAttribute('aria-keyshortcuts')).toBeNull();
      expect(await b.getAttribute('data-key')).toBeNull();
      expect(await b.getAttribute('title')).toBeNull();
    }
    await expect(page.locator('#settings-shortcuts-btn')).toBeHidden();
    await expect(page.locator('#side-foot')).toBeHidden();
  });
});

test.describe('a touch screen wide enough for the sidebar', () => {
  // A tablet held sideways, such as an iPad Pro 11 (1194 x 834): it gets the desktop layout, with
  // finger-sized day arrows and sync status, and no keyboard shortcuts or key hints
  test.use({ viewport: { width: 1194, height: 834 }, isMobile: true, hasTouch: true });
  desktopOnly();
  test('the day arrows and sync status are finger-sized, and the keys stay off', async ({ page }) => {
    await page.route(SYNC_URL + '/**', route => route.abort());
    await seed(page, { syncServerUrl: SYNC_URL });
    await page.goto('/');
    for (const id of ['#day-prev-btn', '#day-next-btn', '#side-sync']) {
      const b = await page.locator(id).boundingBox();
      expect(b.height, id).toBeGreaterThanOrEqual(44);
    }
    expect((await page.locator('#day-prev-btn').boundingBox()).width).toBeGreaterThanOrEqual(44);
    await page.locator('#day-prev-btn').tap();
    await expect(page.locator('#day-today-btn')).toBeVisible();
    expect((await page.locator('#day-today-btn').boundingBox()).height).toBeGreaterThanOrEqual(44);
    await expect(page.locator('#side-keys')).toBeHidden();
    await expect(page.locator('#settings-shortcuts-btn')).toBeHidden();
    for (const b of await page.locator('nav button').all()) expect(await b.getAttribute('data-key')).toBeNull();
    await page.locator('#today-date-label').click();
    await page.keyboard.press('3');
    expect(await activeView(page)).toBe('view-today');
  });
});
