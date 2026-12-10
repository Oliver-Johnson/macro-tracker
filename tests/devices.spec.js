// Every screen on every device. tests/playwright.config.js lists the devices: small and large
// phones in each engine (Chrome on Android, Safari on iPhone, Firefox on Android), phones held
// sideways, tablets, a foldable, an iPad that gets the computer layout, and computers.
//
// With a full log (60 days, long names, very large numbers), each screen, sheet and overlay is
// checked at the normal text size and at 130%: nothing may scroll sideways, be cut off or drawn
// over other text (LAYOUT_PROBLEMS), and every control must be reachable: scrolled into view, it
// is on the screen, above the menu and the thing a tap on it hits. Phones and tablets are also
// turned sideways (and back) in the middle of a task, and computers are zoomed to 150%.
// On the beta the sweep also opens the beta's own screens (a recipe draft, Trends over 6 months and
// a year, a paused sync), and runs again in each of the beta's styles.
// The last part runs the app offline in every engine, with its service worker.
const fs = require('fs');
const path = require('path');
const { test, expect, watchCsp } = require('./helpers/fixtures');
const { LAYOUT_PROBLEMS } = require('./helpers/layout');

const ENGINE_PHONES = ['android-pixel-7', 'iphone-15-pro-max', 'firefox-android'];

// ─── A user with a full log ──────────────────────────────────────────────────
// Local calendar days (the app's days are local), 60 days of history, the longest names people
// type or scan, a name with no spaces, five-digit numbers, a long note, recipes, saved foods,
// weigh-ins, water, exercise and fasting. Seeded once per tab.
function seedFullLog() {
  if (!location.protocol.startsWith('http') || sessionStorage.getItem('mt_test_seeded')) return;
  sessionStorage.setItem('mt_test_seeded', '1');
  const L = (k, v) => localStorage.setItem(k, JSON.stringify(v));
  const pad = n => String(n).padStart(2, '0');
  const dk = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const daysAgo = i => { const d = new Date(); d.setHours(12, 0, 0, 0); d.setDate(d.getDate() - i); return d; };
  localStorage.setItem('mt_tour_complete', '1');
  localStorage.setItem('mt_onboarding_offered', '1');
  L('mt_settings', { kcal: 2000, protein: 150, carbs: 200, fat: 70, fibre: 30, sugarLimit: 60, waterTarget: 2500 });
  const longName = 'Finest Slow Cooked British Beef Brisket with Smoked Bacon, Caramelised Red Onion & Red Wine Gravy (Serves 2) 400g';
  const noSpace = 'Supercalifragilisticexpialidocious_ProteinBar_ChocolatePeanutButterCaramelCrunch_60g';
  let n = 0;
  const E = (name, meal, kcal, extra = {}) => ({ id: 'e' + (n++), name, meal, weight: 150, kcal, protein: Math.round(kcal / 20), carbs: Math.round(kcal / 10), fat: Math.round(kcal / 30), fibre: 3.4, sugar: 12.3, sodium: 0.4, ...extra });
  const logs = [];
  for (let i = 60; i >= 1; i--) {
    logs.push({ date: dk(daysAgo(i)), notes: i % 5 === 0 ? 'Felt fine' : '', entries: [
      E('Porridge with banana', 'Breakfast', 380), E('Chicken salad wrap', 'Lunch', 540),
      E('Spaghetti bolognese', 'Dinner', 760 + (i % 7) * 60), E('Apple', 'Snacks', 80)] });
  }
  const today = { date: dk(daysAgo(0)), entries: [], notes: 'Long note: ' + 'felt hungry in the afternoon after a long run, ate late and slept badly; remember to prep lunches on Sunday. '.repeat(6) };
  for (let i = 0; i < 9; i++) today.entries.push(E(i === 0 ? longName : i === 1 ? noSpace : 'Breakfast item ' + i, 'Breakfast', i === 2 ? 12345 : 210 + i, i === 2 ? { protein: 1234.5, carbs: 1234.5, fat: 987.6, weight: 12345 } : {}));
  for (let i = 0; i < 4; i++) today.entries.push(E(i === 0 ? longName : 'Lunch item ' + i, 'Lunch', 333));
  for (let i = 0; i < 4; i++) today.entries.push(E('Dinner item ' + i, 'Dinner', 456.7));
  for (let i = 0; i < 3; i++) today.entries.push(E(i === 0 ? noSpace : 'Snack ' + i, 'Snacks', 99));
  logs.push(today);
  L('mt_logs', logs);
  const weights = [], water = {};
  for (let i = 60; i >= 0; i--) { weights.push({ date: dk(daysAgo(i)), weight: Math.round((100 + Math.sin(i / 5) * 2 + i / 20) * 10) / 10 }); water[dk(daysAgo(i))] = 1500 + (i % 4) * 250; }
  water[dk(daysAgo(0))] = 12345;
  L('mt_weight_log', weights);
  L('mt_water_log', water);
  L('mt_exercise_log', [
    { id: 'x1', date: dk(daysAgo(0)), name: 'Very long exercise name: hill sprints, kettlebell circuit and a cool-down swim at the leisure centre', duration_min: 12345, kcal_burned: 12345 },
    { id: 'x2', date: dk(daysAgo(0)), name: 'Walk', duration_min: 30, kcal_burned: 120 }]);
  L('mt_if_settings', { enabled: true, windowHours: 8, startHour: 12 });
  const fasts = [];
  for (let i = 14; i >= 1; i--) { const s = daysAgo(i); s.setHours(20, 0, 0, 0); fasts.push({ date: dk(s), fastStart: s.toISOString(), fastEnd: new Date(s.getTime() + 16 * 3600e3).toISOString(), completed: i % 3 !== 0 }); }
  L('mt_if_log', fasts);
  const ing = (name, w) => ({ name, weight: w, kcal: 250, protein: 20, carbs: 20, fat: 10 });
  L('mt_recipes', [
    { id: 'r1', name: longName + ' (batch cook)', totalWeight: 12345, totalNutrition: { kcal: 12345, protein: 1234, carbs: 1234, fat: 987 }, ingredients: [ing(longName, 500), ing(noSpace, 250), ing('Onion', 100), ing('Garlic', 10), ing('Tinned tomatoes', 800), ing('Olive oil', 15)] },
    { id: 'r2', name: 'Chilli', totalWeight: 1500, totalNutrition: { kcal: 1800, protein: 120, carbs: 150, fat: 60 }, ingredients: [ing('Beef mince', 500), ing('Kidney beans', 400)] },
    { id: 'r3', name: noSpace, totalWeight: 800, totalNutrition: { kcal: 900, protein: 60, carbs: 80, fat: 30 }, ingredients: [ing('Oats', 200)] },
    // Only in the beta: a recipe saved as a draft has a card of its own (a Draft badge, Edit and delete)
    { id: 'r4', name: longName + ' (draft)', draft: true, totalWeight: 0, totalNutrition: { kcal: 750, protein: 60, carbs: 60, fat: 30 }, ingredients: [ing(longName, 300)], panEmpty: 1234, savedAt: new Date().toISOString() },
  ]);
  const saved = [{ id: 'c1', name: longName, kcal: 250, protein: 20, carbs: 20, fat: 10, defaultWeight: 400, barcode: '5000000000001' }, { id: 'c2', name: noSpace, kcal: 480, protein: 30, carbs: 40, fat: 20, defaultWeight: 60 }];
  for (let i = 0; i < 12; i++) saved.push({ id: 'cf' + i, name: 'Saved food ' + i, kcal: 100 + i, protein: 10, carbs: 10, fat: 3, defaultWeight: 100 });
  L('mt_custom_foods', saved);
}

// ─── What is on screen ───────────────────────────────────────────────────────
// Each state is set up in the page with the app's own functions, after everything is closed.
const CLOSE_ALL = `(() => {
  document.querySelectorAll('.modal-backdrop.open').forEach(b => closeModal(b.id));
  try { closeMacroBreakdown(); } catch (e) {}
  try { closeHistoryScreen(); } catch (e) {}
  try { closeTDEEWizard(); } catch (e) {}
})()`;
const nav = i => `document.querySelectorAll('nav button')[${i}]`;
const OATS = `{ name: 'Oats', kcal: 370, protein: 12, carbs: 60, fat: 7, fibre: 9, sugar: 1 }`;
const STATES = {
  'Today': `switchView('today', ${nav(0)})`,
  'Today, scrolled to the end': `switchView('today', ${nav(0)}); const v = document.getElementById('view-today'); v.scrollTop = v.scrollHeight`,
  // On the beta a computer opens Log Food on Search (computers rarely have a camera), so Scan is chosen
  // here, as a phone first shows it, without starting the camera. Otherwise no computer would check
  // the Scan tab and its Barcode from Image button.
  'Log Food, Scan': `switchView('log', ${nav(1)}); scanActive = true; switchLogTab('scan', document.querySelectorAll('#view-log .tab')[0]); scanActive = false`,
  'Log Food, Search': `switchView('log', ${nav(1)}); switchLogTab('search', document.querySelectorAll('#view-log .tab')[1])`,
  'Log Food, Search with saved foods open': `switchView('log', ${nav(1)}); switchLogTab('search', document.querySelectorAll('#view-log .tab')[1]); if (document.getElementById('custom-foods-list').style.display === 'none') toggleSavedFoods()`,
  'Log Food, Manual': `switchView('log', ${nav(1)}); switchLogTab('manual', document.querySelectorAll('#view-log .tab')[2])`,
  'Log Food, Quick Add': `switchView('log', ${nav(1)}); switchLogTab('quickadd', document.querySelectorAll('#view-log .tab')[3])`,
  'Recipes': `switchView('recipes', ${nav(2)})`,
  'Settings, all sections open': `switchView('settings', ${nav(3)}); toggleAppearance(); toggleData()`,
  'Trends': `switchView('trends', ${nav(4)})`,
  'Trends, table open': `switchView('trends', ${nav(4)}); document.querySelector('#trends-table details').open = true`,
  // Only in the beta: Trends over 6 months and a year, with one bar per week
  'Trends, 6 months': `switchView('trends', ${nav(4)}); setTrendsRange('6m', document.getElementById('trends-pill-6m'))`,
  'Trends, 1 year': `switchView('trends', ${nav(4)}); setTrendsRange('1y', document.getElementById('trends-pill-1y'))`,
  'Fasting': `switchView('fasting', ${nav(5)})`,
  'Macro History': `switchView('today', ${nav(0)}); openHistoryScreen()`,
  'Edit targets': `openEditTargets()`,
  'Edit a logged food': `openEditEntry(todayKey(), 0)`,
  'History calendar': `showDatePicker()`,
  'Add a food': `showWeightModal(${OATS})`,
  'Log a recipe': `switchView('recipes', ${nav(2)}); showRecipeOptions(0)`,
  'Edit a recipe': `switchView('recipes', ${nav(2)}); openEditRecipe(0)`,
  'New recipe': `openCreateRecipe()`,
  'Edit a draft recipe': `switchView('recipes', ${nav(2)}); openEditRecipe(3)`, // only in the beta
  'Weigh-in history': `openWeightHistory()`,
  'Log exercise': `openExerciseModal()`,
  'Calories breakdown': `showMacroBreakdown('kcal', 'Calories', 'kcal')`,
  'Targets wizard': `openTDEEWizard()`,
  // Only in the beta: two-way sync pauses before deleting a lot and asks (the answer is never given here)
  'Sync paused': `void syncAskUser(syncReviewText({ lostLocal: { entries: 12, weightLog: 3, days: 1 }, lostServer: { recipes: 1, customFoods: 2, exerciseLog: 1 } }))`,
};

// The states above that open a sheet or an overlay over the page
const OVERLAYS = new Set(['Macro History', 'Edit targets', 'Edit a logged food', 'History calendar', 'Add a food', 'Log a recipe',
  'Edit a recipe', 'New recipe', 'Weigh-in history', 'Log exercise', 'Calories breakdown', 'Targets wizard',
  'Edit a draft recipe', 'Sync paused']);

// Every control in the top sheet or overlay (or the active view and the menu) can be reached:
// scrolled into view as far as it will go, its visible part is on the screen and is what a tap
// on its centre hits. Lists the ones that cannot be reached and what is in the way.
const UNREACHABLE = String.raw`
  () => {
    const out = [];
    const vw = document.documentElement.clientWidth, vh = window.innerHeight;
    const cands = [...document.querySelectorAll('#view-history.open, .modal-backdrop.open, #macro-breakdown-modal, #onboarding-backdrop, #tour-welcome-backdrop.open')].filter(e => getComputedStyle(e).display !== 'none' && e.getBoundingClientRect().width > 0);
    cands.sort((x, y) => (parseInt(getComputedStyle(x).zIndex) || 0) - (parseInt(getComputedStyle(y).zIndex) || 0));
    const top = cands.length ? cands[cands.length - 1] : null;
    const scope = top ? [top] : [...document.querySelectorAll('.view.active'), document.querySelector('nav')];
    const name = e => {
      if (!e) return 'nothing';
      const t = (e.getAttribute('aria-label') || e.textContent || e.getAttribute('placeholder') || '').trim().replace(/\s+/g, ' ').slice(0, 30);
      return '<' + e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') + '>' + (t ? ' "' + t + '"' : '') + (e.closest('nav') ? ' in the menu' : '');
    };
    const hidden = e => { for (let p = e; p; p = p.parentElement) { const cs = getComputedStyle(p); if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') return true; } return false; };
    // The part of the element not cut off by a box that clips, or null
    const visiblePart = e => {
      // A link that wraps onto two lines is tapped on one of its lines, not between them
      let r = getComputedStyle(e).display === 'inline' && e.getClientRects().length > 1 ? e.getClientRects()[0] : e.getBoundingClientRect();
      let box = { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
      for (let p = e.parentElement; p && p !== document.documentElement; p = p.parentElement) {
        const cs = getComputedStyle(p);
        if (cs.overflowX === 'visible' && cs.overflowY === 'visible') continue;
        const pr = p.getBoundingClientRect();
        box = { left: Math.max(box.left, pr.left), top: Math.max(box.top, pr.top), right: Math.min(box.right, pr.right), bottom: Math.min(box.bottom, pr.bottom) };
      }
      return box.right - box.left > 1 && box.bottom - box.top > 1 ? box : null;
    };
    const SEL = 'button, input:not([type=hidden]), select, textarea, a[href], [role=button], [role=switch], [role=tab], summary';
    for (const s of scope) for (const el of s.querySelectorAll(SEL)) {
      if (!el.getClientRects().length || el.closest('.sr-only, .sr-only-focusable, [hidden]')) continue;
      const closed = el.closest('details:not([open])'); if (closed && !el.closest('summary')) continue;
      // A field drawn as something else (a switch or a picture) is reached through its label
      const target = hidden(el) ? (el.labels && el.labels[0]) || null : el;
      if (!target || hidden(target) || getComputedStyle(target).pointerEvents === 'none') continue;
      if (!visiblePart(target)) continue; // folded away inside its card, not on the page
      target.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
      const v = visiblePart(target);
      if (!v) { out.push(name(el) + ' is cut off by its box after scrolling'); continue; }
      const x = (Math.max(v.left, 0) + Math.min(v.right, vw)) / 2, y = (Math.max(v.top, 0) + Math.min(v.bottom, vh)) / 2;
      if (x < 0 || x > vw || y < 0 || y > vh || Math.min(v.right, vw) - Math.max(v.left, 0) < 1 || Math.min(v.bottom, vh) - Math.max(v.top, 0) < 1) {
        out.push(name(el) + ' cannot be scrolled onto the screen'); continue;
      }
      const hit = document.elementFromPoint(x, y);
      const ok = hit && (target.contains(hit) || (hit.closest('label') && hit.closest('label').contains(el)) || (el.labels && [...el.labels].some(l => l.contains(hit))));
      if (!ok) out.push(name(el) + ' is under ' + name(hit && (hit.closest('button, nav, .modal, [id]') || hit)));
    }
    return [...new Set(out)];
  }
`;

// The app fills the screen exactly, and with nothing open the menu is on the screen
const SHELL_PROBLEMS = String.raw`
  () => {
    const out = [];
    const vh = window.innerHeight, vw = document.documentElement.clientWidth;
    const app = document.getElementById('app').getBoundingClientRect();
    if (Math.abs(app.height - vh) > 1.5) out.push('the app is ' + Math.round(app.height) + 'px tall in a ' + vh + 'px window');
    const n = document.querySelector('nav').getBoundingClientRect();
    if (n.top < -1 || n.bottom > vh + 1 || n.left < -1 || n.right > vw + 1) out.push('the menu is partly off the screen');
    const sideways = n.height > n.width;
    if (!sideways && vh - n.bottom > 1.5) out.push('the menu floats ' + Math.round(vh - n.bottom) + 'px above the foot of the screen');
    if (document.documentElement.scrollWidth > vw + 1 || document.documentElement.scrollHeight > vh + 1) out.push('the page itself scrolls (' + document.documentElement.scrollWidth + 'x' + document.documentElement.scrollHeight + ')');
    return out;
  }
`;

async function check(page, js) {
  return page.evaluate('(' + js.trim() + ')()');
}

// Opens each state in turn and lists what is wrong with it, by state. A screenshot of each
// state with a problem is attached to the report.
// `designed`: messages that describe a style's deliberate design, not a fault (beta only)
// Turns or resizes the window and waits until the app has answered: its resize handler sizes #app to
// the window, then the menu's observer runs a frame later. A fixed wait was not always enough in WebKit
// on a busy machine, where the resize event can come 200ms or more after the window changes.
async function resizeTo(page, size) {
  await page.setViewportSize(size);
  await page.waitForFunction(({ width, height }) =>
    innerWidth === width && innerHeight === height &&
    Math.round(document.getElementById('app').getBoundingClientRect().height) === height, size, { timeout: 5000 });
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
}

async function sweep(page, testInfo, label, designed = []) {
  const problems = {};
  for (const [name, run] of Object.entries(STATES)) {
    await page.evaluate(CLOSE_ALL);
    await page.evaluate(run);
    await page.waitForTimeout(name === 'Macro History' ? 400 : 120);
    const found = await check(page, LAYOUT_PROBLEMS);
    if (!OVERLAYS.has(name)) found.push(...await check(page, SHELL_PROBLEMS));
    found.push(...await check(page, UNREACHABLE));
    for (const d of designed) found.splice(0, found.length, ...found.filter(m => m !== d));
    if (found.length) {
      problems[name] = found;
      await testInfo.attach(`${label}, ${name}`, { body: await page.screenshot(), contentType: 'image/png' });
    }
  }
  await page.evaluate(CLOSE_ALL);
  return problems;
}

async function openWithFullLog(page) {
  await page.emulateMedia({ reducedMotion: 'reduce' }); // sheets appear at once, so nothing is measured mid-slide
  await page.addInitScript(seedFullLog);
  await page.goto('/');
  await expect(page.locator('#view-today')).toHaveClass(/\bactive\b/);
  await expect(page.locator('#tour-welcome-backdrop')).not.toHaveClass(/\bopen\b/);
}

// Larger text, as set in the phone's or browser's settings: the app sizes its text in rem
const setText = (page, pct) => page.evaluate(p => { document.documentElement.style.fontSize = p + '%'; }, pct);

const isComputer = testInfo => !testInfo.project.use.hasTouch;

// ─── Every screen, every device ──────────────────────────────────────────────

test.describe('every screen on this device', () => {
  test.beforeEach(async ({ page }) => {
    test.setTimeout(120_000);
    await openWithFullLog(page);
  });

  for (const pct of [100, 130, 160]) {
    test(`every screen and sheet fits and can be used, text at ${pct}%`, async ({ page }, testInfo) => {
      await setText(page, pct);
      expect(await sweep(page, testInfo, `${pct}%`)).toEqual({});
    });
  }

  test('every screen and sheet fits and can be used with the device turned the other way', async ({ page }, testInfo) => {
    test.skip(isComputer(testInfo), 'phones and tablets turn; computers are zoomed instead');
    const { width, height } = page.viewportSize();
    await page.setViewportSize({ width: height, height: width });
    expect(await sweep(page, testInfo, `${height}x${width}`)).toEqual({});
  });

  // A browser zoomed to 150% gives the page two thirds of the window: a laptop's 1280x720 window
  // becomes 853x480, the tablet layout with a mouse and a short screen.
  for (const zoom of [125, 150]) {
    test(`every screen and sheet fits and can be used in a window zoomed to ${zoom}%`, async ({ page }, testInfo) => {
      test.skip(!isComputer(testInfo), 'computers only');
      const { width, height } = page.viewportSize();
      await page.setViewportSize({ width: Math.floor(width * 100 / zoom), height: Math.floor(height * 100 / zoom) });
      expect(await sweep(page, testInfo, `zoom ${zoom}%`)).toEqual({});
    });
  }

  test('turning the device in the middle of adding a food keeps the sheet usable and what was typed', async ({ page }, testInfo) => {
    test.skip(isComputer(testInfo), 'phones and tablets turn');
    const portrait = page.viewportSize();
    const turned = { width: portrait.height, height: portrait.width };
    await page.evaluate(`showWeightModal(${OATS})`);
    const sheet = page.locator('#weight-modal');
    await expect(sheet).toHaveClass(/\bopen\b/);
    const amount = sheet.locator('input[type=number]').first();
    await amount.fill('123');
    for (const size of [turned, portrait, turned, portrait]) {
      await resizeTo(page, size);
      await page.waitForTimeout(150);
      const where = `${size.width}x${size.height}`;
      await expect(amount, where).toHaveValue('123');
      expect(await check(page, LAYOUT_PROBLEMS), where).toEqual([]);
      expect(await check(page, UNREACHABLE), where).toEqual([]);
      expect(await page.evaluate(() => Math.round(document.getElementById('app').getBoundingClientRect().height)), `${where}: app height`).toBe(size.height);
    }
    await sheet.getByRole('button', { name: 'Add to Log', exact: true }).click();
    await expect(sheet).not.toHaveClass(/\bopen\b/);
    await expect(page.locator('#toast')).toContainText('Oats');
    // Back on Today after turning: the menu is at the foot of the screen and nothing is wider than it
    await resizeTo(page, turned);
    await page.waitForTimeout(150);
    expect(await check(page, SHELL_PROBLEMS), 'turned, after adding').toEqual([]);
    await resizeTo(page, portrait);
    await page.waitForTimeout(150);
    expect(await check(page, SHELL_PROBLEMS), 'back, after adding').toEqual([]);
  });

  test('turning the device with Macro History open, then closing it, leaves Today whole', async ({ page }, testInfo) => {
    test.skip(isComputer(testInfo), 'phones and tablets turn');
    const portrait = page.viewportSize();
    await page.evaluate(STATES['Macro History']);
    await page.waitForTimeout(400);
    await resizeTo(page, { width: portrait.height, height: portrait.width });
    await page.waitForTimeout(400);
    expect(await check(page, LAYOUT_PROBLEMS), 'turned with Macro History open').toEqual([]);
    expect(await check(page, UNREACHABLE), 'turned with Macro History open').toEqual([]);
    await page.evaluate(() => closeHistoryScreen());
    await page.waitForTimeout(400);
    await resizeTo(page, portrait);
    await page.waitForTimeout(150);
    expect([...await check(page, LAYOUT_PROBLEMS), ...await check(page, SHELL_PROBLEMS)]).toEqual([]);
  });
});

// ─── Only in the beta: the other six styles ──────────────────────────────────
// Each style changes fonts, sizes and spacing (Bold and Zen also swap the calorie ring and chips for
// one large figure), so each gets the same sweep at the largest text size, on the smallest phone and
// on a computer in each engine. Every font weight is loaded first, so none arrives mid-sweep.
const BETA_STYLES = ['bold', 'gradient', 'zen', 'soft', 'editorial', 'retro'];
const STYLE_DEVICES = ['android-galaxy-s8', 'iphone-se', 'firefox-android', 'desktop-chrome', 'desktop-safari', 'desktop-firefox'];

test.describe('every screen in each of the beta\'s styles', () => {
  for (const style of BETA_STYLES) {
    test(`${style}: every screen and sheet fits and can be used, text at 160%`, async ({ page }, testInfo) => {
      test.skip(!STYLE_DEVICES.includes(testInfo.project.name), 'the smallest phone and a computer in each engine');
      test.setTimeout(120_000);
      await page.addInitScript(s => localStorage.setItem('mt_style', s), style);
      await openWithFullLog(page);
      await expect(page.locator('html')).toHaveClass(new RegExp('\\bstyle-' + style + '\\b'));
      await page.evaluate(() => Promise.all([...document.fonts].map(f => f.load())).then(() => document.fonts.ready));
      await setText(page, 160);
      // Bold's menu is a pill that floats 20px above the foot of the screen on purpose; everything else
      // about it is still checked (on the screen, and covering nothing that can be tapped)
      const designed = style === 'bold' ? ['the menu floats 20px above the foot of the screen'] : [];
      expect(await sweep(page, testInfo, `${style}, 160%`, designed)).toEqual({});
    });
  }
});

// ─── A new user ──────────────────────────────────────────────────────────────

test('a new user can reach every button of the welcome screen, the tour and the targets wizard', async ({ page }) => {
  test.setTimeout(90_000);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  const welcome = page.locator('#tour-welcome-backdrop');
  await expect(welcome).toHaveClass(/\bopen\b/);
  expect(await check(page, LAYOUT_PROBLEMS), 'welcome screen').toEqual([]);
  expect(await check(page, UNREACHABLE), 'welcome screen').toEqual([]);
  await welcome.getByRole('button', { name: 'Start Tour' }).click();
  await expect(page.locator('#tour-overlay')).toHaveClass(/\bactive\b/);

  // Every step: Exit, Back and Next or Finish are on the screen, clear of the menu, and on top
  for (let step = 1; step <= 20; step++) {
    await page.waitForTimeout(350); // the tooltip moves to what it describes
    const r = await page.evaluate(() => {
      const navBox = document.querySelector('nav').getBoundingClientRect();
      const sideMenu = navBox.height > navBox.width;
      const limit = sideMenu ? innerHeight : navBox.top;
      const bad = [];
      for (const sel of ['.tour-exit-btn', '#tour-back-btn', '#tour-next-btn']) {
        const e = document.querySelector(sel), b = e.getBoundingClientRect();
        if (!b.width) continue; // Back is hidden on the first step
        const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
        if (!(hit === e || e.contains(hit))) bad.push(sel + ' is under ' + (hit && (hit.id || hit.className || hit.tagName)));
        if (b.bottom > limit + 0.5) bad.push(sel + ' reaches ' + Math.round(b.bottom) + ', below ' + Math.round(limit));
        if (b.top < 0 || b.left < 0 || b.right > innerWidth + 0.5) bad.push(sel + ' is off the screen');
      }
      return { bad, last: document.getElementById('tour-next-btn').textContent.trim() === 'Finish' };
    });
    expect(r.bad, `tour step ${step}`).toEqual([]);
    if (r.last) break;
    await page.locator('#tour-next-btn').dispatchEvent('click');
    expect(step, 'the tour reaches Finish').toBeLessThan(20);
  }
  await page.locator('#tour-next-btn').dispatchEvent('click');
  await expect(page.locator('#tour-overlay')).not.toHaveClass(/\bactive\b/);

  // The targets wizard, offered to a new user once the tour is over, step by step
  await expect(page.locator('#onboarding-backdrop')).toHaveClass(/\bopen\b/);
  await page.fill('#ob-weight', '80');
  await page.fill('#ob-height', '178');
  await page.fill('#ob-age', '30');
  for (const step of [1, 2, 3, 4]) {
    const panel = page.locator(`#ob-step-${step}`);
    await expect(panel, `wizard step ${step}`).toBeVisible();
    expect(await check(page, LAYOUT_PROBLEMS), `wizard step ${step}`).toEqual([]);
    expect(await check(page, UNREACHABLE), `wizard step ${step}`).toEqual([]);
    if (step < 4) await panel.getByRole('button', { name: 'Next' }).click();
  }
  await page.locator('#ob-step-4').getByRole('button', { name: 'Set Targets' }).click();
  await expect(page.locator('#onboarding-backdrop')).not.toHaveClass(/\bopen\b/);
  expect(await check(page, SHELL_PROBLEMS), 'Today after the wizard').toEqual([]);
});

// ─── Offline, with the service worker, in every engine ───────────────────────
// A server of the app's files that can stop taking connections or stall, so the worker's own
// requests are refused or held in every engine (only Chromium lets a test route a worker's requests).

test.describe('offline in every engine', () => {
  const ROOT = path.join(__dirname, '..');
  const TYPES = { '.html': 'text/html', '.js': 'application/javascript', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.wasm': 'application/wasm' };
  const server = { mode: 'up', http: null, port: 0, held: [] };
  let browser, context, errors;

  test.beforeAll(async () => {
    server.http = require('http').createServer((req, res) => {
      if (server.mode === 'stall') { server.held.push(res); return; }
      const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      const file = path.join(ROOT, p.endsWith('/') ? p + 'index.html' : p);
      if (!file.startsWith(ROOT + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404, { 'content-type': 'text/html' }); return res.end('<h1>404</h1>'); }
      // no-cache: every load asks this server (as on GitHub Pages once its ten minutes are up), so it is
      // the worker, not the browser's own cache, that answers when the server does not
      res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
      res.end(fs.readFileSync(file));
    });
    await new Promise(r => server.http.listen(0, '127.0.0.1', r));
    server.port = server.http.address().port;
  });
  // Offline: nothing takes connections at the app's address. (A server that takes the connection and
  // then drops it is not offline; under load, Playwright's WebKit on Linux then stopped letting the
  // worker answer that tab's later pages, which a refused connection never did.)
  const goOffline = () => { server.http.close(); server.http.closeAllConnections(); };
  test.afterAll(() => server.http && server.http.listening && server.http.close());

  test.beforeEach(async ({ playwright, browserName }, testInfo) => {
    test.skip(!ENGINE_PHONES.includes(testInfo.project.name), 'one phone per engine');
    server.mode = 'up';
    if (!server.http.listening) await new Promise(r => server.http.listen(server.port, '127.0.0.1', r)); // back online
    browser = await playwright[browserName].launch();
    const { viewport, userAgent, deviceScaleFactor, isMobile, hasTouch } = testInfo.project.use;
    context = await browser.newContext({ viewport, userAgent, deviceScaleFactor, isMobile, hasTouch, baseURL: 'http://127.0.0.1:' + server.port, serviceWorkers: 'allow' });
    errors = [];
    context.on('page', p => p.on('pageerror', err => errors.push(err.message)));
    await watchCsp(context, errors);
    // No context.route here: with requests routed, Firefox let the page go to the network instead of
    // to the worker (seen in CI), and opening the app asks nothing of any other site.
  });
  test.afterEach(async () => {
    server.mode = 'up';
    server.held.splice(0).forEach(res => { try { res.destroy(); } catch (e) {} });
    if (!browser) return;
    await browser.close();
    browser = null;
    expect(errors, 'uncaught errors or policy violations on the page').toEqual([]);
  });

  const version = p => p.locator('#app-version').textContent();

  test('after the first visit the app opens offline at any of its addresses, with the data kept', async () => {
    const page = await context.newPage();
    await page.goto('/');
    expect(await page.evaluate(() => 'serviceWorker' in navigator), 'this browser has service workers').toBe(true);
    const v = await version(page);
    await page.locator('#tour-welcome-backdrop').getByRole('button', { name: 'Skip Tutorial' }).click();
    await page.locator('#onboarding-backdrop .ob-close-btn').click();
    await page.evaluate(() => { localStorage.setItem('mt_test_marker', 'kept'); });
    await page.waitForFunction(() => navigator.serviceWorker.controller, null, { timeout: 15000 });

    // Nothing answers at the app's address: offline as far as the app can tell. (Playwright's
    // setOffline is not used: in Firefox it fails a navigation before the worker can answer it.)
    goOffline();
    for (const at of ['/', '/?x=1', '/index.html?utm_source=x', '/no-such-page']) {
      const p = await context.newPage();
      await p.goto(at).catch(e => { throw new Error(`${at} did not open offline: ${e.message}`); });
      await expect(p.locator('#app-version'), `${at} offline`).toHaveText(v, { timeout: 10000 });
      expect(await p.evaluate(() => localStorage.getItem('mt_test_marker')), `${at}: data kept`).toBe('kept');
      await p.close();
    }
  });

  test('on a connection that never answers, the stored app opens after about 2.5 seconds', async () => {
    const page = await context.newPage();
    await page.addInitScript(() => { localStorage.setItem('mt_tour_complete', '1'); localStorage.setItem('mt_onboarding_offered', '1'); });
    await page.goto('/');
    await page.waitForFunction(() => navigator.serviceWorker.controller, null, { timeout: 15000 });
    const v = await version(page);
    server.mode = 'stall';
    const t = Date.now();
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    const took = Date.now() - t;
    expect(await version(page)).toBe(v);
    expect(took, 'waited for the network first').toBeGreaterThan(2000);
    expect(took, 'then opened the stored copy').toBeLessThan(6000);
  });
});
