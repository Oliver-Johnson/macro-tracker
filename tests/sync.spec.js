// Two-way sync tests: several devices (separate browser contexts) syncing through the
// real sync server in sync-server/server.py, started once per test with its own empty
// data folder. They need Python 3 with flask and flask-cors (pip install flask flask-cors);
// without them they are skipped. MT_PYTHON picks the Python, MT_SYNC_PORT the port.
// They only run in the desktop-chrome project: nothing here depends on the screen size.
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { test: base, expect } = require('playwright/test');

const PYTHON = process.env.MT_PYTHON || 'python3';
const SYNC_PORT = Number(process.env.MT_SYNC_PORT || 4391);
// MT_SYNC_SERVER runs another server.py (for example an older one) instead
const SERVER_PY = process.env.MT_SYNC_SERVER || path.join(__dirname, '..', 'sync-server', 'server.py');
const HAS_FLASK = spawnSync(PYTHON, ['-c', 'import flask, flask_cors']).status === 0;
// The server runs with a key, as real users' servers must, and every device sends it.
// Each test's server gets its own key.
const newKey = () => 'test-key-' + Math.random().toString(36).slice(2);

// Runs server.py bound to loopback on SYNC_PORT without editing it
const RUN_SERVER = [
  'import importlib.util, sys',
  'spec = importlib.util.spec_from_file_location("server", sys.argv[1])',
  'm = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)',
  'm.app.run(host="127.0.0.1", port=int(sys.argv[2]))',
].join('\n');

const test = base.extend({
  sync: async ({}, use, testInfo) => {
    const home = testInfo.outputPath('home');
    fs.mkdirSync(home, { recursive: true });
    const key = newKey();
    const auth = { Authorization: 'Bearer ' + key };
    const proc = spawn(PYTHON, ['-c', RUN_SERVER, SERVER_PY, String(SYNC_PORT)], {
      env: { ...process.env, HOME: home, SYNC_API_KEY: key, PYTHONDONTWRITEBYTECODE: '1' }, stdio: 'ignore',
    });
    const url = `http://127.0.0.1:${SYNC_PORT}`;
    const file = path.join(home, '.claude', 'garmin-tools', 'food_log_export.json');
    for (let i = 0; ; i++) {
      try { if ((await fetch(url + '/health', { headers: auth })).ok) break; } catch {}
      if (i > 100) throw new Error('the sync server did not start');
      await new Promise(r => setTimeout(r, 100));
    }
    const server = {
      url, file, key, auth,
      contexts: [], // the test's devices, closed when it ends so they can't sync with the next test's server
      // The server's revision, asked with the key
      rev: async () => (await (await fetch(url + '/sync/state', { headers: auth })).json()).rev,
      read: () => fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null,
      write: data => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data)); },
      remove: () => fs.rmSync(file, { force: true }),
      entries: () => { const d = server.read(); return d && Array.isArray(d.logs) ? d.logs.flatMap(x => x.entries || []) : []; },
    };
    await use(server);
    for (const ctx of server.contexts) await ctx.close().catch(() => {});
    // Wait until it has stopped, so the next test can't reach this server on the same port
    const exited = proc.exitCode !== null || proc.signalCode !== null ? null : new Promise(r => proc.once('exit', r));
    proc.kill();
    await exited;
  },
});

test.describe.configure({ mode: 'default' }); // one at a time: they share the server port
test.skip(!HAS_FLASK, 'needs Python with flask and flask-cors for the sync server');
test.beforeEach(({}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chrome', 'sync does not depend on the screen size');
});

// ─── Helpers ─────────────────────────────────────────────────────────────────

const day = i => { const d = new Date(); d.setDate(d.getDate() - i); return d.toISOString().slice(0, 10); };

// A returning user with 45 days of food, weights and water (244 entries)
function seedUser() {
  if (sessionStorage.getItem('seeded')) return;
  sessionStorage.setItem('seeded', '1');
  const day = i => { const d = new Date(); d.setDate(d.getDate() - i); return d.toISOString().slice(0, 10); };
  const foods = [
    ['Porridge with Berries', 'Breakfast', 320, 11, 52, 7], ['Banana', 'Breakfast', 89, 1.1, 22.8, 0.3],
    ['Chicken & Rice Bowl', 'Lunch', 480, 38, 55, 10], ['Greek Salad', 'Lunch', 130, 5, 8, 9],
    ['Salmon, potatoes and greens', 'Dinner', 620, 42, 48, 26], ['Protein Bar', 'Snacks', 210, 20, 22, 6],
    ['Greek yoghurt', 'Snacks', 150, 15, 6, 7]];
  const logs = [], weights = [], water = {};
  let seed = 7; const rnd = () => (seed = (seed * 9301 + 49297) % 233280) / 233280;
  for (let i = 44; i >= 0; i--) {
    if (i % 9 === 4) continue;
    const entries = foods.filter((_, k) => k < 5 || rnd() > 0.4).map(([name, meal, kcal, p, c, f], k) => {
      const m = 0.8 + rnd() * 0.5;
      return { id: 'e' + i + '-' + k, name, meal, weight: 100, kcal: Math.round(kcal * m), protein: +(p * m).toFixed(1), carbs: +(c * m).toFixed(1), fat: +(f * m).toFixed(1), fibre: 3, sugar: 6 };
    });
    logs.push({ date: day(i), notes: '', entries });
    if (i % 2 === 0) weights.push({ date: day(i), weight: +(76.5 - (44 - i) * 0.04 + rnd() * 0.4).toFixed(1) });
    water[day(i)] = 1500 + Math.round(rnd() * 1000);
  }
  localStorage.setItem('mt_logs', JSON.stringify(logs));
  localStorage.setItem('mt_weight_log', JSON.stringify(weights));
  localStorage.setItem('mt_water_log', JSON.stringify(water));
  localStorage.setItem('mt_settings', JSON.stringify({ kcal: 2400, protein: 150, carbs: 280, fat: 75, fibre: 30, sugarLimit: 60 }));
}

// A device: its own browser context, pointed at the sync server. It syncs as the app opens.
async function device(browser, baseURL, server, { seeded = false, init = null, width = 390, height = 844, clock = 0, key } = {}) {
  const ctx = await browser.newContext({ baseURL, viewport: { width, height }, serviceWorkers: 'block' });
  if (server.contexts) server.contexts.push(ctx);
  await ctx.route(u => u.protocol.startsWith('http') && u.hostname !== '127.0.0.1' && u.hostname !== 'localhost', r => r.abort());
  const page = await ctx.newPage();
  page.errors = []; page.dialogs = [];
  page.on('pageerror', e => page.errors.push(e.message));
  page.on('dialog', d => { page.dialogs.push(d.message()); d.accept(); });
  // A device whose clock is wrong: clock milliseconds ahead (or behind, if negative), plus
  // window.__jump, which a test can set to make the clock jump while the app is open
  if (clock) await page.addInitScript(off => {
    const RealDate = Date;
    const t = () => RealDate.now() + off + (window.__jump || 0);
    function FakeDate(...a) { if (!new.target) return new RealDate(t()).toString(); return a.length ? new RealDate(...a) : new RealDate(t()); }
    FakeDate.prototype = RealDate.prototype;
    FakeDate.now = t;
    FakeDate.parse = RealDate.parse;
    FakeDate.UTC = RealDate.UTC;
    window.Date = FakeDate;
  }, clock);
  await page.addInitScript(({ url, key, init }) => {
    if (sessionStorage.getItem('dev-init')) return;
    sessionStorage.setItem('dev-init', '1');
    localStorage.setItem('mt_tour_complete', '1');
    localStorage.setItem('mt_onboarding_offered', '1');
    localStorage.setItem('syncServerUrl', url);
    if (key) localStorage.setItem('syncApiKey', key);
    if (init) new Function(init)();
  }, { url: server.url, key: key === undefined ? server.key : key, init });
  if (seeded) await page.addInitScript(seedUser);
  await page.addInitScript(() => {
    window.__toasts = [];
    window.addEventListener('DOMContentLoaded', () => {
      const t = window.toast;
      window.toast = function (m) { window.__toasts.push(String(m)); return t.apply(this, arguments); };
    });
  });
  await page.goto('/');
  await settle(page);
  return page;
}

const settle = page => page.waitForFunction(() => !syncInFlight && !syncTimer, null, { timeout: 30000 });
async function sync(page, quiet = false) {
  await settle(page);
  await page.evaluate(q => syncNow({ quiet: q }), quiet);
  await settle(page);
  return page.evaluate(() => syncStatusMsg);
}
const entries = page => page.evaluate(() => getLogs().flatMap(d => (d.entries || []).map(e => ({ ...e, date: d.date }))));
const ids = async page => (await entries(page)).map(e => e.id).sort();
const has = async (page, id) => (await entries(page)).some(e => e.id === id);
const toasts = page => page.evaluate(() => window.__toasts.splice(0));
const fps = page => page.evaluate(() => syncStable(syncFingerprints(syncToRecords(getSyncableData()))));
const addEntry = (page, id, date) => page.evaluate(({ id, date }) => {
  const logs = getLogs(); let d = logs.find(x => x.date === date);
  if (!d) { d = { date, notes: '', entries: [] }; logs.push(d); logs.sort((a, b) => a.date < b.date ? -1 : 1); }
  d.entries.push({ id, name: 'Added ' + id, meal: 'Snacks', weight: 100, kcal: 100, protein: 5, carbs: 10, fat: 3 });
  LS.set('mt_logs', logs);
}, { id, date });
// Entries that disappear from storage without a delete button (a damaged or wiped device)
const loseEntries = (page, gone) => page.evaluate(gone => {
  const logs = getLogs(); for (const d of logs) d.entries = d.entries.filter(e => !gone.includes(e.id)); LS.set('mt_logs', logs);
}, gone);
const editEntry = (page, id, patch) => page.evaluate(({ id, patch }) => {
  const logs = getLogs(); for (const d of logs) for (const e of d.entries) if (e.id === id) Object.assign(e, patch); LS.set('mt_logs', logs);
}, { id, patch });
// Tap Sync now and answer the "Sync paused" sheet
async function review(page, button) {
  await settle(page);
  await page.evaluate(() => { syncNow(); });
  await expect(page.locator('#sync-review-modal')).toHaveClass(/\bopen\b/);
  const text = await page.locator('#sync-review-text').textContent();
  await page.locator('#sync-review-modal').getByRole('button', { name: button }).click();
  await settle(page);
  return text;
}
function noErrors(...pages) {
  for (const p of pages) expect(p.errors, 'uncaught errors on the page').toEqual([]);
}

// ─── The three ways two-way sync used to delete data everywhere ──────────────

test('a server file restored from an older copy deletes nothing (SYNC-1)', async ({ browser, baseURL, sync: server }) => {
  const phone = await device(browser, baseURL, server, { seeded: true });
  const desk = await device(browser, baseURL, server);
  const n = (await entries(phone)).length;
  const before = server.read();
  const backup = fs.readFileSync(server.file, 'utf8');

  // After the backup: 12 entries on the phone, an edit and a recipe on the desktop
  for (let i = 0; i < 12; i++) await addEntry(phone, 'new' + i, day(i % 3));
  await editEntry(desk, 'e10-0', { kcal: 777, name: 'Edited after backup' });
  await desk.evaluate(() => LS.set('mt_recipes', [...getRecipes(), { id: 'r-new', name: 'New recipe', totalWeight: 500, totalNutrition: { kcal: 500, protein: 1, carbs: 1, fat: 1 }, ingredients: [] }]));
  await sync(desk); await sync(phone); await sync(desk);
  expect(server.entries()).toHaveLength(n + 12);

  server.write(backup); // the server's file goes back to last week's copy
  await toasts(desk);
  await sync(desk, true);
  const told = await toasts(desk);
  await sync(phone, true);
  await sync(desk, true);
  for (const p of [phone, desk]) {
    expect(await entries(p)).toHaveLength(n + 12);
    expect(await has(p, 'new0')).toBe(true);
    expect((await entries(p)).find(e => e.id === 'e10-0').kcal).toBe(777);
    expect(await p.evaluate(() => getRecipes().some(r => r.id === 'r-new'))).toBe(true);
    expect(p.dialogs).toEqual([]);
  }
  expect(server.entries()).toHaveLength(n + 12);
  expect(told).toContainEqual(expect.stringContaining('went back to an older copy'));
  // The merged data got a new id, so every other device merges once too
  expect(server.read()._sync.id).not.toBe(before._sync.id);
  expect(await fps(phone)).toBe(await fps(desk));
  noErrors(phone, desk);
});

test('a lost server file with a new empty device syncing first deletes nothing (SYNC-2)', async ({ browser, baseURL, sync: server }) => {
  const phone = await device(browser, baseURL, server, { seeded: true });
  const desk = await device(browser, baseURL, server);
  const n = (await entries(phone)).length;

  server.remove();
  const laptop = await device(browser, baseURL, server); // a new device opens the app first
  expect(server.entries()).toHaveLength(0);
  await toasts(phone);
  expect(await sync(phone, true)).not.toContain('paused');
  expect(await toasts(phone)).toContainEqual(expect.stringContaining('was replaced'));
  await sync(desk, true);
  await sync(laptop, true);
  for (const p of [phone, desk, laptop]) expect(await entries(p)).toHaveLength(n);
  expect(server.entries()).toHaveLength(n);
  noErrors(phone, desk, laptop);
});

test('a small log survives a lost server file and a new device (SYNC-2, SYNC-7)', async ({ browser, baseURL, sync: server }) => {
  const init = `localStorage.setItem('mt_logs', JSON.stringify([{date:'${day(1)}',notes:'',entries:[1,2,3,4].map(i=>({id:'s'+i,name:'Food '+i,meal:'Lunch',weight:100,kcal:100,protein:1,carbs:1,fat:1}))},{date:'${day(0)}',notes:'',entries:[5,6,7,8].map(i=>({id:'s'+i,name:'Food '+i,meal:'Lunch',weight:100,kcal:100,protein:1,carbs:1,fat:1}))}]));`;
  const phone = await device(browser, baseURL, server, { init });
  expect(server.entries()).toHaveLength(8);
  server.remove();
  await device(browser, baseURL, server);
  await sync(phone, true);
  expect(await entries(phone)).toHaveLength(8);
  expect(server.entries()).toHaveLength(8);
  noErrors(phone);
});

test('importing an older backup on a synced device deletes nothing elsewhere (SYNC-3)', async ({ browser, baseURL, sync: server }, testInfo) => {
  const phone = await device(browser, baseURL, server, { seeded: true });
  const desk = await device(browser, baseURL, server);
  const n = (await entries(phone)).length;
  const backupPath = testInfo.outputPath('backup.json');
  fs.writeFileSync(backupPath, await desk.evaluate(() => JSON.stringify({
    logs: getLogs(), recipes: getRecipes(), customFoods: getCustomFoods(), settings: getSettings(), dailyTargets: getDailyTargets(),
    weightLog: getWeightLog(), waterLog: getWaterLog(), exerciseLog: getExerciseLog(), ifSettings: getIFSettings(), ifLog: getIFLog() })));

  for (let i = 0; i < 9; i++) await addEntry(phone, 'ph' + i, day(i % 3));
  await sync(phone); await sync(desk);
  expect(await entries(desk)).toHaveLength(n + 9);

  // The desktop imports last week's export through Import JSON; the app reloads and syncs
  const [chooser] = await Promise.all([desk.waitForEvent('filechooser'), desk.evaluate(() => importData())]);
  const reloaded = desk.waitForEvent('load');
  await chooser.setFiles(backupPath);
  await reloaded;
  await settle(desk);
  await sync(phone, true);
  for (const p of [phone, desk]) {
    expect(await entries(p)).toHaveLength(n + 9);
    expect(await has(p, 'ph0')).toBe(true);
  }
  expect(server.entries()).toHaveLength(n + 9);
  expect(desk.dialogs.at(-1)).toContain('Nothing on the server or your other devices is deleted');
  noErrors(phone, desk);
});

// Restore pre-tour backup (master #48) puts back an older version's copy of whole lists; on a
// synced device what that copy lacks is not a deletion, so it comes back and nothing is deleted
test('restoring an older version\'s pre-tour backup on a synced device deletes nothing elsewhere, and says what it changes (master #48 on beta)', async ({ browser, baseURL, sync: server }) => {
  const phone = await device(browser, baseURL, server, { seeded: true });
  const desk = await device(browser, baseURL, server);
  const n = (await entries(phone)).length;
  // The desk has a backup an older version left before its tour: the log and water as they are now
  await desk.evaluate(() => ['mt_logs', 'mt_water_log'].forEach(k => localStorage.setItem('mt_tour_backup_' + k, localStorage.getItem(k))));
  const kcal = async p => (await entries(p)).find(e => e.id === 'e1-0').kcal;
  const water = p => p.evaluate(d => LS.get('mt_water_log', {})[d], day(1));
  const oldKcal = await kcal(desk), oldWater = await water(desk);
  // Since then: 9 new entries on the desk, and on the phone an entry corrected and water added
  for (let i = 0; i < 9; i++) await addEntry(desk, 'dk' + i, day(i % 3));
  await editEntry(phone, 'e1-0', { kcal: 777 });
  await phone.evaluate(d => { const w = LS.get('mt_water_log', {}); w[d] += 1000; LS.set('mt_water_log', w); }, day(1));
  await sync(desk); await sync(phone); await sync(desk);
  expect(await entries(phone)).toHaveLength(n + 9);
  expect(await kcal(desk)).toBe(777);

  // Restore: it asks (the backup lacks the 9 new entries), says what sync will do, reloads
  const reloaded = desk.waitForEvent('load');
  await desk.evaluate(() => restoreTourBackup());
  await reloaded;
  await settle(desk);
  expect(desk.dialogs.at(-1)).toContain('anything on the server that this copy lacks comes back on the next sync');
  expect(desk.dialogs.at(-1)).toContain("the copy's version is kept, here now and on your other devices after the next sync");
  expect(desk.dialogs.at(-1)).not.toContain('not reached the server');
  expect(await desk.evaluate(() => !!localStorage.getItem('mt_restore_undo'))).toBe(true);
  await sync(desk, true); await sync(phone, true);
  // Nothing is deleted anywhere; what the copy holds in an older version is that version everywhere, as it said
  for (const p of [phone, desk]) {
    expect(await entries(p)).toHaveLength(n + 9);
    expect(await has(p, 'dk0')).toBe(true);
    expect(await kcal(p)).toBe(oldKcal);
    expect(await water(p)).toBe(oldWater);
  }
  expect(server.entries()).toHaveLength(n + 9);
  // Tapping again brings back what the desk had, on every device
  const again = desk.waitForEvent('load');
  await desk.evaluate(() => restoreTourBackup());
  await again;
  await settle(desk);
  expect(desk.dialogs.at(-1)).toContain('Bring back what you had before the last restore');
  await sync(desk, true); await sync(phone, true);
  for (const p of [phone, desk]) {
    expect(await kcal(p)).toBe(777);
    expect(await water(p)).toBe(oldWater + 1000);
    expect(await entries(p)).toHaveLength(n + 9);
  }
  // Changes not yet on the server can't come back from it: the question says so while there are any
  await addEntry(desk, 'unsynced1', day(0));
  expect(await desk.evaluate(() => restoreSyncNote('x'))).toContain('Changes made on this device that have not reached the server yet are replaced too.');
  await sync(desk);
  expect(await desk.evaluate(() => restoreSyncNote('x'))).not.toContain('not reached the server');
  // A device that has not two-way synced with its address (none yet, or an old one-way server)
  // gets the main app's sentence: the copy replaces what is there
  expect(await desk.evaluate(() => {
    const url = localStorage.getItem('syncServerUrl');
    localStorage.setItem('syncServerUrl', url + '/elsewhere');
    const text = restoreSyncNote('replaced');
    localStorage.setItem('syncServerUrl', url);
    return text;
  })).toBe('replaced');
  noErrors(phone, desk);
});

test('Clear All Data while a sync waits for the server leaves nothing behind on the device', async ({ browser, baseURL, sync: server }) => {
  const phone = await device(browser, baseURL, server, { seeded: true });
  const n = server.entries().length;
  expect(n).toBeGreaterThan(200);
  // The next sync's first request waits for the second Clear All Data question; the restart is slow
  let release; const held = new Promise(r => (release = r));
  let reached; const waiting = new Promise(r => (reached = r));
  await phone.route(u => u.href.startsWith(server.url + '/sync/state'), async route => { reached(); await held; await route.continue(); }, { times: 1 });
  phone.on('dialog', d => { if (/cannot be undone/.test(d.message())) release(); });
  await phone.evaluate(() => { syncNow({ quiet: true }); });
  await waiting;
  await phone.route(u => u.pathname === '/' || u.pathname === '/index.html', async r => { await new Promise(x => setTimeout(x, 1500)); await r.continue(); });
  const reloaded = phone.waitForEvent('load', { timeout: 15000 });
  await phone.evaluate(() => { clearData(); });
  await reloaded;
  await phone.waitForTimeout(300);
  // (The restarted app writes today's targets from the default settings, as on any first open)
  const left = await phone.evaluate(() => ['mt_logs', 'mt_weight_log', 'mt_water_log', 'mt_settings', 'mt_sync_base',
    'mt_sync_failing', 'syncServerUrl', 'syncApiKey'].filter(k => localStorage.getItem(k) !== null));
  expect(left, 'the sync that was waiting wrote data back after Clear All Data').toEqual([]);
  // The server keeps its copy
  expect(server.entries()).toHaveLength(n);
  noErrors(phone);
});

test('an import that fails for lack of space leaves the next sync as it was', async ({ browser, baseURL, sync: server }) => {
  const phone = await device(browser, baseURL, server, { seeded: true });
  const before = await phone.evaluate(() => localStorage.getItem('mt_sync_base'));
  const backup = { app: 'macrolog', logs: [{ date: '2026-01-01', notes: '', entries: [{ id: 'old1', name: 'Old food', meal: 'Lunch', weight: 100, kcal: 100, protein: 1, carbs: 1, fat: 1 }] }] };
  await phone.evaluate(async backup => {
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (k, v) { if (k === 'mt_logs') throw new DOMException('full', 'QuotaExceededError'); return setItem.call(this, k, v); };
    importFromFile(new File([JSON.stringify(backup)], 'backup.json', { type: 'application/json' }));
    await new Promise(r => setTimeout(r, 500));
    Storage.prototype.setItem = setItem;
  }, backup);
  expect(await toasts(phone)).toContainEqual(expect.stringContaining('Import failed: not enough storage space'));
  expect(await phone.evaluate(() => localStorage.getItem('mt_sync_base'))).toBe(before);
  // So an entry deleted now stays deleted after the next sync, here and on the server
  const gone = (await entries(phone)).find(e => e.date === day(2)).id;
  await phone.evaluate(id => { const d = getLogs().find(x => x.entries.some(e => e.id === id)); viewingDate = d.date; renderToday(); deleteEntry(d.date, d.entries.findIndex(e => e.id === id)); viewingDate = todayKey(); renderToday(); }, gone);
  await sync(phone);
  expect(await has(phone, gone)).toBe(false);
  expect(server.entries().some(e => e.id === gone)).toBe(false);
  noErrors(phone);
});

test('a recipe deleted from its edit sheet stays deleted on every device (master #24 on beta)', async ({ browser, baseURL, sync: server }) => {
  const phone = await device(browser, baseURL, server);
  const desk = await device(browser, baseURL, server);
  await phone.evaluate(() => LS.set('mt_recipes', [{ id: 'rdel', name: 'Gone stew', totalWeight: 500,
    totalNutrition: { kcal: 500, protein: 20, carbs: 50, fat: 10 }, ingredients: [] }]));
  await sync(phone); await sync(desk);
  expect(await desk.evaluate(() => getRecipes().map(r => r.id))).toEqual(['rdel']);
  await desk.evaluate(() => { renderRecipes(); openEditRecipe(0); deleteRecipe(); });
  await sync(desk); await sync(phone);
  for (const p of [phone, desk]) expect(await p.evaluate(() => getRecipes().length)).toBe(0);
  expect(await sync(phone)).not.toContain('paused');
  noErrors(phone, desk);
});

test('a delete undone ends with the entry on every device; a delete kept is deleted everywhere (master #27 on beta)', async ({ browser, baseURL, sync: server }) => {
  const phone = await device(browser, baseURL, server);
  const desk = await device(browser, baseURL, server);
  const today = await phone.evaluate(() => todayKey());
  await addEntry(phone, 'und1', today);
  await sync(phone); await sync(desk);
  expect(await has(desk, 'und1')).toBe(true);
  const del = () => desk.evaluate(() => { renderToday(); deleteEntry(todayKey(), 0); });
  // Delete, wait past the automatic sync's delay (it reaches the server), then Undo
  await del();
  expect(await has(desk, 'und1')).toBe(false);
  await desk.waitForTimeout(3500);
  await desk.evaluate(() => document.querySelector('#toast .toast-action').click());
  expect(await has(desk, 'und1')).toBe(true);
  await sync(desk); await sync(phone); await sync(desk);
  for (const p of [phone, desk]) expect(await has(p, 'und1')).toBe(true);
  expect(server.entries().some(e => e.id === 'und1')).toBe(true);
  // A delete that is not undone reaches the other device
  await del();
  await desk.evaluate(() => toast('done')); // the Undo goes away
  await sync(desk); await sync(phone);
  for (const p of [phone, desk]) expect(await has(p, 'und1')).toBe(false);
  noErrors(phone, desk);
});

// ─── The delete guard and the "Sync paused" sheet ────────────────────────────

test('a server that keeps losing entries never deletes them from a device (SYNC-7)', async ({ browser, baseURL, sync: server }) => {
  const phone = await device(browser, baseURL, server, { seeded: true });
  const n = (await entries(phone)).length;
  for (let round = 0; round < 3; round++) {
    // Something takes 10 entries out of the server's file between syncs
    const data = server.read();
    let left = 10;
    for (const d of data.logs) d.entries = d.entries.filter(() => left-- <= 0);
    server.write(data);
    expect(await sync(phone, true)).not.toContain('paused');
    expect(await entries(phone)).toHaveLength(n);
    expect(server.entries()).toHaveLength(n);
  }
  noErrors(phone);
});

test('records gone from a device without a delete button come back and are never deleted elsewhere (SYNC-7)', async ({ browser, baseURL, sync: server }) => {
  const phone = await device(browser, baseURL, server, { seeded: true });
  const desk = await device(browser, baseURL, server);
  const n = (await entries(phone)).length;
  const all = await ids(phone);
  const weights = await phone.evaluate(() => getWeightLog().length);

  // A few entries lost (a failed write, damaged storage): put back, nothing deleted anywhere
  await loseEntries(phone, all.slice(0, 3));
  expect(await sync(phone, true)).not.toContain('paused');
  expect(await entries(phone)).toHaveLength(n);
  expect(server.entries()).toHaveLength(n);
  expect(server.read()._deleted.entries || {}).toEqual({});
  await sync(desk, true);
  expect(await entries(desk)).toHaveLength(n);
  // A whole kind read as empty (a stored null), and one lost while the server also changed
  await phone.evaluate(() => localStorage.setItem('mt_weight_log', 'null'));
  await addEntry(desk, 'desk-x', day(0)); await sync(desk, true);
  await loseEntries(phone, all.slice(5, 6));
  expect(await sync(phone, true)).not.toContain('paused');
  expect(await phone.evaluate(() => getWeightLog().length)).toBe(weights);
  expect(await entries(phone)).toHaveLength(n + 1);
  expect(server.entries()).toHaveLength(n + 1);

  // Deleting with the delete button reaches the other devices without asking
  for (let i = 0; i < 8; i++) {
    await phone.evaluate(() => { const d = getLogs().find(x => x.entries.length); viewingDate = d.date; renderToday(); deleteEntry(d.date, 0); viewingDate = todayKey(); renderToday(); });
  }
  expect(await sync(phone, true)).not.toContain('paused');
  expect(await sync(desk, true)).not.toContain('paused');
  expect(await entries(desk)).toHaveLength(n - 7);
  expect(server.entries()).toHaveLength(n - 7);

  // A saved food saved again under a new key (seed foods are matched by content) is not doubled
  await phone.evaluate(() => LS.set('mt_custom_foods', [{ id: 'oats-1', name: 'Oats', kcal: 389, protein: 16.9, carbs: 66.3, fat: 6.9, fibre: 10.6, sugar: 1, sodium: 0.01, defaultWeight: 60 }]));
  await sync(phone, true); await sync(desk, true);
  await phone.evaluate(() => { const f = getCustomFoods(); f[0].barcode = '5000000000001'; LS.set('mt_custom_foods', f); });
  await sync(phone, true); await sync(desk, true); await sync(phone, true);
  for (const p of [phone, desk]) {
    expect(await p.evaluate(() => getCustomFoods().map(f => f.barcode || null))).toEqual(['5000000000001']);
  }
  expect(phone.dialogs).toEqual([]);
  noErrors(phone, desk);
});

test('deletion markers nobody made with a delete button pause the sync; the sheet keeps or deletes (SYNC-4, SYNC-7)', async ({ browser, baseURL, sync: server }) => {
  const phone = await device(browser, baseURL, server, { seeded: true });
  const desk = await device(browser, baseURL, server);
  const n = (await entries(phone)).length;
  const victims = (await entries(phone)).slice(0, 7);
  // A script writes markers for 7 entries into the server's file
  const marks = await phone.evaluate(vs => {
    const out = {};
    for (const v of vs) { const { date, ...entry } = v; out[v.id] = { at: Date.now(), fp: syncFp('entries', { date, entry }) }; }
    return out;
  }, victims);
  const mark = () => { const d = server.read(); d._deleted = { entries: marks }; server.write(d); };
  mark();
  expect(await sync(phone, true)).toMatch(/^Sync paused — This sync would delete 7 food entries from this device and 7 food entries from the server/);
  expect(await entries(phone)).toHaveLength(n);
  expect(await phone.locator('#today-sync-btn').textContent()).toBe('⇅ Sync paused');

  // Decide later: nothing changes anywhere
  expect(await review(phone, 'Decide later')).toContain('7 food entries from this device');
  expect(await entries(phone)).toHaveLength(n);
  expect(server.entries()).toHaveLength(n);
  // Keep this device's data: nothing is deleted and the markers go
  await review(phone, "Keep this device's data and upload it");
  expect(await entries(phone)).toHaveLength(n);
  expect(server.read()._deleted.entries || {}).toEqual({});
  expect(await phone.locator('#today-sync-btn').textContent()).toBe('⇅ Sync');
  expect(await sync(desk, true)).not.toContain('paused');
  expect(await entries(desk)).toHaveLength(n);

  // Delete them: the confirmed deletion reaches the other devices without asking again
  mark();
  await review(phone, 'Delete them');
  expect(await entries(phone)).toHaveLength(n - 7);
  expect(server.entries()).toHaveLength(n - 7);
  expect(await sync(desk, true)).not.toContain('paused');
  expect(await entries(desk)).toHaveLength(n - 7);
  noErrors(phone, desk);
});

// ─── Upgrading from the earlier two-way sync and from one-way sync ───────────

test('the first sync after this update merges without deleting (upgrade)', async ({ browser, baseURL, sync: server }) => {
  const entry = (id, date) => ({ id, name: 'Food ' + id, meal: 'Lunch', weight: 100, kcal: 100, protein: 1, carbs: 1, fat: 1 });
  // A server file written by the earlier two-way sync: F was deleted there by a device
  // (or lost) without leaving any marker
  server.write({ logs: [{ date: day(1), entries: ['A', 'B', 'C', 'D', 'E'].map(i => entry(i)) }],
    _sync: { version: 1, updatedAt: new Date().toISOString() } });
  const local = [{ date: day(1), notes: '', entries: ['A', 'B', 'C', 'D', 'E', 'F'].map(i => entry(i)) },
    { date: day(0), notes: '', entries: [entry('G')] }];
  // Opened with sync off, so the record of the last sync can be written first
  const phone = await device(browser, baseURL, { ...server, url: '' },
    { init: `localStorage.setItem('mt_logs', ${JSON.stringify(JSON.stringify(local))});` });
  // This device last synced (in the earlier format: no id or counter) when F was still there
  await phone.evaluate(({ url, logs }) => {
    const d = Object.assign(getSyncableData(), { logs });
    localStorage.setItem(SYNC_BASE_KEY, JSON.stringify({ url, rev: 'earlier', fp: syncFingerprints(syncToRecords(d)), at: Date.now() }));
    localStorage.setItem('syncServerUrl', url);
  }, { url: server.url, logs: [local[0]] });
  await toasts(phone);
  expect(await sync(phone, true)).not.toContain('paused');
  expect(await ids(phone)).toEqual(['A', 'B', 'C', 'D', 'E', 'F', 'G']);
  expect(server.entries().map(e => e.id).sort()).toEqual(['A', 'B', 'C', 'D', 'E', 'F', 'G']);
  expect(server.read()._sync.id).toBeTruthy();
  expect((await toasts(phone)).filter(t => /replaced|older copy/.test(t))).toEqual([]);
  expect(phone.dialogs).toEqual([]);
  noErrors(phone);
});

test('entries without ids are not duplicated when the server holds a one-way copy (SYNC-15)', async ({ browser, baseURL, sync: server }) => {
  const noId = [{ name: 'Toast', meal: 'Breakfast', weight: 50, kcal: 130, protein: 4, carbs: 24, fat: 2 },
    { name: 'Toast', meal: 'Breakfast', weight: 50, kcal: 130, protein: 4, carbs: 24, fat: 2 },
    { name: 'Soup', meal: 'Lunch', weight: 300, kcal: 180, protein: 6, carbs: 20, fat: 7 }];
  const logs = [{ date: day(1), notes: '', entries: noId }];
  server.write({ logs }); // pushed by the one-way app, no _sync
  const phone = await device(browser, baseURL, server, { init: `localStorage.setItem('mt_logs', ${JSON.stringify(JSON.stringify(logs))});` });
  await sync(phone, true);
  expect(await entries(phone)).toHaveLength(3);
  expect(server.entries()).toHaveLength(3);
  noErrors(phone);
});

// ─── Two devices, end to end ─────────────────────────────────────────────────

test('a phone and a desktop stay in step through the sync server', async ({ browser, baseURL, sync: server }) => {
  test.setTimeout(180_000);
  const count = () => server.entries().length;
  const diff = async (a, b) => {
    const A = JSON.parse(await fps(a)), B = JSON.parse(await fps(b)); const out = [];
    for (const c of Object.keys(A)) for (const k of new Set([...Object.keys(A[c]), ...Object.keys(B[c])])) if (A[c][k] !== B[c][k]) out.push(c + ':' + k);
    return out.slice(0, 8);
  };

  // 1. A phone with 45 days of data uploads everything; an empty desktop downloads it all
  const phone = await device(browser, baseURL, server, { seeded: true });
  const n = (await entries(phone)).length;
  expect(count()).toBe(n);
  const desk = await device(browser, baseURL, server, { width: 1440, height: 900 });
  expect(await entries(desk)).toHaveLength(n);
  expect(await desk.evaluate(() => getTargetsForDate(todayKey()).kcal)).toBe(2400);
  expect(await diff(phone, desk)).toEqual([]);

  // 2. An entry added on the desktop syncs by itself and shows on the phone
  await desk.evaluate(() => { viewingDate = todayKey(); addEntryToLog({ id: 'desk-1', name: 'Desk apple', meal: 'Snacks', kcal: 52, protein: 0.3, carbs: 14, fat: 0.2, weight: 100 }); });
  await desk.waitForFunction(() => !!syncTimer, null, { timeout: 2000 });
  await settle(desk);
  await sync(phone);
  expect(await has(phone, 'desk-1')).toBe(true);
  await expect(phone.locator('#food-log-list')).toContainText('Desk apple');

  // 3. An entry deleted on the phone is deleted on the desktop
  const victim = (await entries(phone)).find(e => e.date === day(1));
  await phone.evaluate(id => { const d = getLogs().find(x => x.entries.some(e => e.id === id)); viewingDate = d.date; renderToday(); deleteEntry(d.date, d.entries.findIndex(e => e.id === id)); viewingDate = todayKey(); renderToday(); }, victim.id);
  await sync(phone); await sync(desk);
  expect(await has(desk, victim.id)).toBe(false);
  expect(server.read()._deleted.entries[victim.id]).toBeTruthy();

  // 4. Both edit the same entry: the device that syncs last wins, and both converge
  const target = (await entries(phone)).find(e => e.id !== 'desk-1');
  await editEntry(phone, target.id, { kcal: 111 });
  await editEntry(desk, target.id, { kcal: 222 });
  await sync(phone); await sync(desk); await sync(phone);
  expect((await entries(phone)).find(e => e.id === target.id).kcal).toBe(222);
  expect((await entries(desk)).find(e => e.id === target.id).kcal).toBe(222);

  // 5. Deleted on one device, edited on the other: the edit survives
  const t2 = (await entries(phone)).find(e => e.id !== target.id && e.id !== 'desk-1');
  await phone.evaluate(id => { const d = getLogs().find(x => x.entries.some(e => e.id === id)); viewingDate = d.date; renderToday(); deleteEntry(d.date, d.entries.findIndex(e => e.id === id)); viewingDate = todayKey(); renderToday(); }, t2.id);
  await editEntry(desk, t2.id, { name: 'Edited on desktop' });
  await sync(phone); await sync(desk); await sync(phone);
  expect((await entries(phone)).find(e => e.id === t2.id).name).toBe('Edited on desktop');
  expect((await entries(desk)).find(e => e.id === t2.id).name).toBe('Edited on desktop');

  // 6. Water added on both devices the same day adds up
  const w0 = await phone.evaluate(() => getWaterFor(todayKey()));
  await phone.evaluate(() => addWater(250));
  await desk.evaluate(() => addWater(500));
  await sync(phone); await sync(desk); await sync(phone);
  const wp = await phone.evaluate(() => getWaterFor(todayKey()));
  expect(wp).toBe(w0 + 750);
  expect(await desk.evaluate(() => getWaterFor(todayKey()))).toBe(w0 + 750);

  // 7. Weight, notes, recipes, saved foods, exercise and settings all sync
  await desk.evaluate(() => {
    viewingDate = todayKey();
    logWeightToday('71.3');
    saveDiaryNotes('Felt good');
    LS.set('mt_recipes', [...getRecipes(), { id: 'r-desk', name: 'Desk chili', totalWeight: 1000, totalNutrition: { kcal: 900, protein: 60, carbs: 80, fat: 30 }, ingredients: [] }]);
    LS.set('mt_custom_foods', [...getCustomFoods(), { id: 'f-desk', name: 'Desk oats', kcal: 380, protein: 13, carbs: 60, fat: 7, defaultWeight: 40 }]);
    LS.set('mt_exercise_log', [...getExerciseLog(), { id: 'x-desk', date: todayKey(), name: 'Run', duration_min: 30, kcal_burned: 300 }]);
    const s = getSettings(); s.protein = 165; LS.set('mt_settings', s);
  });
  await sync(desk); await sync(phone);
  expect(await phone.evaluate(() => ({
    w: getWeightLog().find(w => w.date === todayKey()).weight, n: getDayLog(todayKey()).notes,
    r: getRecipes().some(r => r.id === 'r-desk'), f: getCustomFoods().some(f => f.id === 'f-desk'),
    x: getExerciseLog().some(x => x.id === 'x-desk'), p: getSettings().protein }))).toEqual({ w: 71.3, n: 'Felt good', r: true, f: true, x: true, p: 165 });
  expect(await diff(phone, desk)).toEqual([]);

  // 8. Nothing to do: the server is left alone
  const rev = await server.rev();
  await sync(phone);
  expect(await server.rev()).toBe(rev);

  // 9. A wiped device doesn't wipe the server: its log comes back from the server
  const left = count();
  await desk.evaluate(() => localStorage.setItem('mt_logs', '[]'));
  expect(await sync(desk, true)).not.toContain('paused');
  expect(count()).toBe(left);
  expect(await entries(desk)).toHaveLength(left);

  // 10. Clear All Data on a synced device deletes nothing on the server. It also forgets the
  // sync address and key (master #23); once they are entered again, the log comes back
  await Promise.all([desk.waitForEvent('load'), desk.evaluate(() => { clearData(); })]);
  expect(await desk.evaluate(() => [localStorage.getItem('syncServerUrl'), localStorage.getItem('syncApiKey')])).toEqual([null, null]);
  expect(await entries(desk)).toHaveLength(0);
  expect(count()).toBe(left);
  await desk.evaluate(({ url, key }) => {
    localStorage.setItem('mt_onboarding_offered', '1');
    localStorage.setItem('syncServerUrl', url);
    if (key) localStorage.setItem('syncApiKey', key);
  }, { url: server.url, key: server.key });
  await desk.reload();
  await settle(desk);
  await sync(desk);
  expect(await entries(desk)).toHaveLength(left);
  expect(count()).toBe(left);

  // 11. Nothing syncs while the tour's demo data is showing
  const revTour = await server.rev();
  await desk.evaluate(() => {
    localStorage.setItem(TOUR_DEMO_KEY, '1');
    const logs = getLogs(); logs.push({ date: '2000-01-01', entries: [{ id: 'demo', name: 'Demo', kcal: 1 }] }); LS.set('mt_logs', logs);
  });
  await sync(desk); await sync(desk, true);
  expect(await server.rev()).toBe(revTour);
  await desk.evaluate(() => { localStorage.removeItem(TOUR_DEMO_KEY); LS.set('mt_logs', getLogs().filter(d => d.date !== '2000-01-01')); });
  await sync(desk);

  // 12. Another device syncs while this one is uploading: the upload is refused and merged again
  const hold = (page, flag) => page.evaluate(flag => {
    const orig = window.fetch;
    window.fetch = async (u, o) => {
      if (o && o.method === 'PUT' && !window[flag]) { window[flag] = true; await new Promise(r => window[flag + 'Release'] = r); window.fetch = orig; }
      return orig(u, o);
    };
  }, flag);
  const noTimer = page => page.evaluate(() => { clearTimeout(syncTimer); syncTimer = null; });
  await settle(phone); await settle(desk);
  await hold(phone, 'h12');
  await phone.evaluate(() => addWater(100)); await noTimer(phone);
  const phoneSync = phone.evaluate(() => syncNow());
  await phone.waitForFunction(() => !!window.h12Release, null, { timeout: 10000 });
  await desk.evaluate(() => addWater(150)); await noTimer(desk);
  await sync(desk);
  await phone.evaluate(() => window.h12Release());
  await phoneSync; await settle(phone);
  await sync(desk);
  expect(await phone.evaluate(() => getWaterFor(todayKey()))).toBe(wp + 250);
  expect(await desk.evaluate(() => getWaterFor(todayKey()))).toBe(wp + 250);

  // 13. An entry added on this device while its upload is in flight is kept and sent
  await hold(phone, 'h13');
  await desk.evaluate(() => addWater(50)); await noTimer(desk); await sync(desk);
  await phone.evaluate(() => addWater(10)); await noTimer(phone);
  const ps = phone.evaluate(() => syncNow());
  await phone.waitForFunction(() => !!window.h13Release, null, { timeout: 10000 });
  await phone.evaluate(() => { viewingDate = todayKey(); addEntryToLog({ id: 'mid-sync', name: 'Mid-sync snack', meal: 'Snacks', kcal: 99, protein: 1, carbs: 1, fat: 1, weight: 10 }); });
  await phone.evaluate(() => window.h13Release());
  await ps; await settle(phone); await sync(phone); await sync(desk);
  expect(await has(phone, 'mid-sync')).toBe(true);
  expect(await has(desk, 'mid-sync')).toBe(true);

  // 14. An entry deleted with the delete button while an upload is in flight stays deleted
  await hold(phone, 'h14');
  await phone.evaluate(() => addWater(5)); await noTimer(phone);
  const ps14 = phone.evaluate(() => syncNow());
  await phone.waitForFunction(() => !!window.h14Release, null, { timeout: 10000 });
  await phone.evaluate(() => { const d = getLogs().find(x => x.entries.some(e => e.id === 'mid-sync')); viewingDate = d.date; renderToday(); deleteEntry(d.date, d.entries.findIndex(e => e.id === 'mid-sync')); viewingDate = todayKey(); renderToday(); });
  await phone.evaluate(() => window.h14Release());
  await ps14; await settle(phone); await sync(phone); await sync(desk);
  expect(await has(phone, 'mid-sync')).toBe(false);
  expect(await has(desk, 'mid-sync')).toBe(false);
  expect(await phone.evaluate(() => getWaterFor(todayKey()))).toBe(wp + 315);
  expect(await desk.evaluate(() => getWaterFor(todayKey()))).toBe(wp + 315);
  expect(await diff(phone, desk)).toEqual([]);
  noErrors(phone, desk);
});

// ─── Follow-ups: lost replies, addresses, damaged data, typing, failures ─────

test('water is not counted twice when an upload lands but its reply is lost (SYNC-6)', async ({ browser, baseURL, sync: server }) => {
  const phone = await device(browser, baseURL, server, { seeded: true });
  const desk = await device(browser, baseURL, server);
  const w0 = await phone.evaluate(() => getWaterFor(todayKey()));
  await desk.evaluate(() => addWater(500));
  await sync(desk);
  await phone.evaluate(() => addWater(250));
  // The upload reaches the server, then the connection drops before the reply
  let dropped = false;
  await phone.route('**/sync/state', async route => {
    if (route.request().method() === 'PUT' && !dropped) { dropped = true; await route.fetch(); return route.abort(); }
    return route.continue();
  });
  await phone.evaluate(() => { clearTimeout(syncTimer); syncTimer = null; });
  expect(await sync(phone)).toMatch(/server offline\?$/);
  expect(dropped).toBe(true);
  // An entry deleted with the button before the retry stays deleted
  const gone = (await entries(phone))[0].id;
  await phone.evaluate(id => { const d = getLogs().find(x => x.entries.some(e => e.id === id)); viewingDate = d.date; renderToday(); deleteEntry(d.date, d.entries.findIndex(e => e.id === id)); viewingDate = todayKey(); renderToday(); }, gone);
  await phone.evaluate(() => { clearTimeout(syncTimer); syncTimer = null; });
  await sync(phone); await sync(desk);
  expect(await has(phone, gone)).toBe(false);
  expect(await has(desk, gone)).toBe(false);
  expect(await phone.evaluate(() => getWaterFor(todayKey()))).toBe(w0 + 750);
  expect(await desk.evaluate(() => getWaterFor(todayKey()))).toBe(w0 + 750);
  expect(await fps(phone)).toBe(await fps(desk));
  noErrors(phone, desk);
});

test('a sync whose record of itself cannot be saved (storage full) counts nothing twice', async ({ browser, baseURL, sync: server }) => {
  const phone = await device(browser, baseURL, server, { seeded: true });
  const desk = await device(browser, baseURL, server);
  const w0 = await phone.evaluate(() => getWaterFor(todayKey()));
  await phone.evaluate(() => addWater(250));
  await addEntry(phone, 'full-1', day(0));
  // Storage is full for the sync's own record (the pending upload and the last-sync record)
  await phone.evaluate(() => {
    const set = Storage.prototype.setItem;
    window.__unfill = () => { Storage.prototype.setItem = set; };
    Storage.prototype.setItem = function (k, v) { if (k === SYNC_BASE_KEY) throw new DOMException('full', 'QuotaExceededError'); return set.call(this, k, v); };
    clearTimeout(syncTimer); syncTimer = null;
  });
  await sync(phone);
  await phone.evaluate(() => window.__unfill());
  await sync(phone); await sync(desk); await sync(phone);
  for (const p of [phone, desk]) {
    expect(await p.evaluate(() => getWaterFor(todayKey()))).toBe(w0 + 250);
    expect((await ids(p)).filter(i => i === 'full-1')).toHaveLength(1);
  }
  expect(await fps(phone)).toBe(await fps(desk));
  noErrors(phone, desk);
});

test('a new address for the same server keeps the history; a server with another log asks first (SYNC-8)', async ({ browser, baseURL, sync: server }) => {
  const phone = await device(browser, baseURL, server, { seeded: true });
  const desk = await device(browser, baseURL, server);
  // The same server under another address (here with a trailing slash, saved through Settings)
  await desk.evaluate(url => { localStorage.setItem('syncServerUrl', url + '/'); }, server.url.replace('127.0.0.1', 'localhost'));
  const gone = (await entries(phone))[0].id;
  await phone.evaluate(id => { const d = getLogs().find(x => x.entries.some(e => e.id === id)); viewingDate = d.date; renderToday(); deleteEntry(d.date, d.entries.findIndex(e => e.id === id)); viewingDate = todayKey(); renderToday(); }, gone);
  await sync(phone);
  expect(await sync(desk, true)).not.toContain('paused');
  expect(await has(desk, gone)).toBe(false); // the deletion still applies: it is the same data
  expect(desk.dialogs).toEqual([]);

  // A different server that already holds someone else's log
  const other = JSON.parse(JSON.stringify(server.read()));
  other.logs = [{ date: day(0), notes: '', entries: [{ id: 'other-1', name: 'Not mine', meal: 'Lunch', weight: 100, kcal: 1, protein: 0, carbs: 0, fat: 0 }] }];
  other._sync = { version: 2, id: 'someone-else', seq: 7 };
  other._deleted = {};
  server.write(other);
  await desk.evaluate(url => localStorage.setItem('syncServerUrl', url), server.url);
  const n = (await entries(desk)).length;
  expect(await sync(desk, true)).toMatch(/^Sync paused — This server already holds 1 food entry from another log/);
  expect(await has(desk, 'other-1')).toBe(false);
  expect(await review(desk, 'Decide later')).toContain('another log');
  expect(await has(desk, 'other-1')).toBe(false);
  await review(desk, 'Merge the two logs');
  expect(await entries(desk)).toHaveLength(n + 1);
  expect(server.entries()).toHaveLength(n + 1);
  noErrors(phone, desk);
});

test('damaged records on the server stop the sync before anything is written (SYNC-10)', async ({ browser, baseURL, sync: server }) => {
  const phone = await device(browser, baseURL, server, { seeded: true });
  const data = server.read();
  data.weightLog.push(null);
  data.logs.push(null);
  server.write(data);
  const before = await fps(phone);
  expect(await sync(phone)).toMatch(/^Sync stopped — logs on the server has a damaged record/);
  expect(await fps(phone)).toBe(before);
  await phone.reload();
  await settle(phone);
  expect(await phone.locator('#today-sync-btn').textContent()).toBe('⇅ Sync failed');
  noErrors(phone);
  // The server refuses uploads of the wrong shape
  const rev = await server.rev();
  const put = await fetch(server.url + '/sync/state', { method: 'PUT', headers: { ...server.auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ baseRev: rev, data: { logs: 'not a list' } }) });
  expect(put.status).toBe(400);
});

test('a device without the server\'s key is told so and changes nothing on the server', async ({ browser, baseURL, sync: server }) => {
  const phone = await device(browser, baseURL, server, { seeded: true });
  await sync(phone);
  noErrors(phone);
  await phone.close(); // so only the device without the key talks to the server from here
  const before = fs.readFileSync(server.file, 'utf8');
  // No key saved on this device
  const desk = await device(browser, baseURL, server, { init: "localStorage.removeItem('syncApiKey');" });
  expect(await sync(desk)).toMatch(/^Sync failing since .* — the server needs an API key: enter it in Settings under Sync Server$/);
  expect(await desk.locator('#today-sync-btn').textContent()).toBe('⇅ Sync failed');
  // Every message says a key is needed, none says it is wrong (the targets check as the app opens too)
  const told = await toasts(desk);
  expect(told).toContainEqual(expect.stringMatching(/the server needs an API key/));
  expect(told).not.toContainEqual(expect.stringMatching(/wrong API key/));
  // What the device logs while it can't sync stays on it, to be sent later
  await addEntry(desk, 'no-key-1', '2026-01-02');
  await settle(desk);
  // A wrong key
  await desk.evaluate(() => localStorage.setItem('syncApiKey', 'not-the-key'));
  expect(await sync(desk)).toMatch(/^Sync failing since .* — wrong API key$/);
  expect(await toasts(desk)).toContainEqual(expect.stringMatching(/wrong API key/));
  expect(fs.readFileSync(server.file, 'utf8')).toBe(before);
  expect(await ids(desk)).toEqual(['no-key-1']);
  // Entering the key in Settings fixes it
  await desk.evaluate(({ url, key }) => {
    document.getElementById('set-sync-url').value = url;
    document.getElementById('set-sync-key').value = ' ' + key + ' '; // pasted with spaces
    saveSyncSettings();
  }, { url: server.url, key: server.key });
  await settle(desk);
  expect(await desk.evaluate(() => syncStatusMsg)).toMatch(/^Last synced/);
  expect(await ids(desk)).toEqual(server.entries().map(e => e.id).sort());
  expect(await ids(desk)).toHaveLength(245);
  expect(server.entries().map(e => e.id)).toContain('no-key-1');
  noErrors(desk);
});

test('automatic sync still runs with the cursor in a field (SYNC-11)', async ({ browser, baseURL, sync: server }) => {
  const phone = await device(browser, baseURL, server, { seeded: true });
  const desk = await device(browser, baseURL, server, { width: 1440, height: 900 });
  // Desktop Log Food focuses the search box
  await desk.locator('nav').getByRole('button', { name: 'Log Food', exact: true }).click();
  await desk.evaluate(() => document.getElementById('search-input').focus());
  expect(await desk.evaluate(() => document.activeElement.id)).toBe('search-input');
  await addEntry(desk, 'desk-typed', day(0));
  await settle(desk);
  expect(server.entries().some(e => e.id === 'desk-typed')).toBe(true);
  await addEntry(phone, 'phone-1', day(0));
  await sync(phone);
  await sync(desk, true);
  expect(await has(desk, 'phone-1')).toBe(true);
  noErrors(phone, desk);
});

test('a failing automatic sync shows on Today and says why (SYNC-12)', async ({ browser, baseURL, sync: server }) => {
  const phone = await device(browser, baseURL, server, { seeded: true });
  const good = fs.readFileSync(server.file, 'utf8');
  server.write('[]');
  const msg = await sync(phone, true);
  expect(msg).toMatch(/^Sync failing since .* — server error 500: food_log_export.json on the server is damaged and was left as it is; see the server's log$/);
  expect(await phone.locator('#today-sync-btn').textContent()).toBe('⇅ Sync failed');
  // Still failing at the next app open: one toast says so
  await phone.reload();
  await settle(phone);
  expect(await toasts(phone)).toContainEqual(expect.stringMatching(/^Sync failing since/));
  server.write(good);
  await sync(phone, true);
  expect(await phone.locator('#today-sync-btn').textContent()).toBe('⇅ Sync');
  expect(await phone.evaluate(() => syncStatusMsg)).toMatch(/^Last synced/);
  noErrors(phone);
});

test('an edit replaced by another device\'s edit is mentioned (SYNC-16)', async ({ browser, baseURL, sync: server }) => {
  const phone = await device(browser, baseURL, server, { seeded: true });
  const desk = await device(browser, baseURL, server);
  await editEntry(phone, 'e7-0', { kcal: 111 });
  await editEntry(desk, 'e7-0', { name: 'Renamed on desktop' });
  for (const p of [phone, desk]) await p.evaluate(() => { clearTimeout(syncTimer); syncTimer = null; });
  await sync(phone);
  await toasts(desk);
  await sync(desk);
  expect(await toasts(desk)).toContainEqual(expect.stringContaining("1 edited on two devices, this device's version kept"));
  noErrors(phone, desk);
});

// ─── Stress-test findings (Dec 2026) ─────────────────────────────────────────

// Lets the next upload reach the server and then drops the connection before the reply
async function loseNextReply(page) {
  let dropped = false;
  await page.route(u => new URL(u).pathname === '/sync/state', async route => {
    if (route.request().method() === 'PUT' && !dropped) { dropped = true; await route.fetch(); return route.abort(); }
    return route.continue();
  });
  return () => dropped;
}
const hush = (...pages) => Promise.all(pages.map(p => p.evaluate(() => { clearTimeout(syncTimer); syncTimer = null; })));
const water = (page, date) => page.evaluate(d => getWaterFor(d || todayKey()), date);
const addWaterOn = (page, date, ml) => page.evaluate(({ date, ml }) => { const k = viewingDate; viewingDate = date; addWater(ml); viewingDate = k; }, { date, ml });
const YEAR = 365 * 24 * 60 * 60 * 1000;

test('the same amount of water added on two devices between syncs counts twice', async ({ browser, baseURL, sync: server }) => {
  const phone = await device(browser, baseURL, server, { seeded: true });
  const desk = await device(browser, baseURL, server);
  const w0 = await water(phone);
  // A day both already had, and a day neither had: a glass on each device
  for (const p of [phone, desk]) { await p.evaluate(() => addWater(250)); await addWaterOn(p, day(60), 250); }
  await hush(phone, desk);
  await sync(phone); await sync(desk); await sync(phone);
  for (const p of [phone, desk]) {
    expect(await water(p)).toBe(w0 + 500);
    expect(await water(p, day(60))).toBe(500);
  }
  noErrors(phone, desk);
});

test('a lost reply is caught up even when another device synced first (SYNC-6)', async ({ browser, baseURL, sync: server }) => {
  const phone = await device(browser, baseURL, server, { seeded: true });
  const desk = await device(browser, baseURL, server);
  const w0 = await water(phone);
  await desk.evaluate(() => addWater(500)); await hush(desk); await sync(desk);
  await addEntry(phone, 'lost-1', day(0));
  await phone.evaluate(() => addWater(250)); await hush(phone);
  const dropped = await loseNextReply(phone);
  expect(await sync(phone, true)).toMatch(/server offline\?$/);
  expect(dropped()).toBe(true);
  // The phone deletes the entry its lost upload added; the desktop syncs before the phone does
  await phone.evaluate(id => { const d = getLogs().find(x => x.entries.some(e => e.id === id)); viewingDate = d.date; renderToday(); deleteEntry(d.date, d.entries.findIndex(e => e.id === id)); viewingDate = todayKey(); renderToday(); }, 'lost-1');
  await desk.evaluate(() => addWater(100)); await hush(phone, desk); await sync(desk);
  await sync(phone); await sync(desk);
  for (const p of [phone, desk]) {
    expect(await water(p)).toBe(w0 + 850);
    expect(await has(p, 'lost-1')).toBe(false);
  }
  expect(await fps(phone)).toBe(await fps(desk));
  noErrors(phone, desk);
});

test('two lost replies in a row undo nothing another device changed', async ({ browser, baseURL, sync: server }) => {
  const phone = await device(browser, baseURL, server, { seeded: true });
  const desk = await device(browser, baseURL, server);
  const w0 = await water(phone);
  await phone.evaluate(() => addWater(100)); await hush(phone);
  const first = await loseNextReply(phone);
  await sync(phone, true);
  expect(first()).toBe(true);
  // The desktop edits an entry and adds water; the phone's next sync catches up, and its reply is lost too
  await editEntry(desk, 'e3-0', { kcal: 333 });
  await desk.evaluate(() => addWater(500)); await hush(desk); await sync(desk);
  await phone.evaluate(() => addWater(250)); await hush(phone);
  await phone.unrouteAll();
  const second = await loseNextReply(phone);
  await sync(phone, true);
  expect(second()).toBe(true);
  await sync(desk); await sync(phone); await sync(desk);
  for (const p of [phone, desk]) {
    expect(await water(p)).toBe(w0 + 850);
    expect((await entries(p)).find(e => e.id === 'e3-0').kcal).toBe(333);
  }
  expect(await fps(phone)).toBe(await fps(desk));
  noErrors(phone, desk);
});

test('a weigh-in logged again after its deletion synced stays (identical record, other device synced between)', async ({ browser, baseURL, sync: server }) => {
  const phone = await device(browser, baseURL, server);
  const desk = await device(browser, baseURL, server);
  const today = await phone.evaluate(() => todayKey());
  const weighed = p => p.evaluate(() => getWeightLog().some(w => w.date === todayKey()));
  await phone.evaluate(() => { viewingDate = todayKey(); logWeightToday('80.4'); });
  await hush(phone); await sync(phone); await sync(desk);
  expect(await weighed(desk)).toBe(true);
  await phone.evaluate(() => { openWeightHistory(); deleteWeightEntry(getWeightLog().slice(-14).reverse().findIndex(w => w.date === todayKey())); closeModal('weight-history-modal'); });
  await hush(phone); await sync(phone); await sync(desk);
  expect(await weighed(desk)).toBe(false);
  // The same weight again; the desktop syncs something else before the phone syncs
  await phone.evaluate(() => { viewingDate = todayKey(); logWeightToday('80.4'); });
  await addEntry(desk, 'desk-other', today); await hush(phone, desk); await sync(desk);
  await sync(phone); await sync(desk);
  for (const p of [phone, desk]) expect(await weighed(p)).toBe(true);
  noErrors(phone, desk);
});

test('Undo after the automatic sync sent the delete keeps the entry, even when another device synced first', async ({ browser, baseURL, sync: server }) => {
  const phone = await device(browser, baseURL, server);
  const desk = await device(browser, baseURL, server);
  const today = await phone.evaluate(() => todayKey());
  await addEntry(phone, 'und2', today); await hush(phone); await sync(phone); await sync(desk);
  await phone.evaluate(() => { renderToday(); deleteEntry(todayKey(), 0); });
  await phone.waitForTimeout(3500); // the automatic sync sends the deletion
  await settle(phone);
  expect(server.entries().some(e => e.id === 'und2')).toBe(false);
  await addEntry(desk, 'desk-y', today); await hush(desk); await sync(desk);
  await phone.evaluate(() => document.querySelector('#toast .toast-action').click());
  expect(await has(phone, 'und2')).toBe(true);
  await hush(phone); await sync(phone); await sync(desk);
  for (const p of [phone, desk]) expect(await has(p, 'und2')).toBe(true);
  noErrors(phone, desk);
});

test('a device whose clock is wrong cannot bring deleted entries back', async ({ browser, baseURL, sync: server }) => {
  const behind = await device(browser, baseURL, server, { clock: -YEAR });
  const ahead = await device(browser, baseURL, server, { clock: YEAR });
  const desk = await device(browser, baseURL, server);
  const tablet = await device(browser, baseURL, server);
  const all = [behind, ahead, desk, tablet];
  const date = day(1);
  await addEntry(desk, 'clk-1', date); await addEntry(desk, 'clk-2', date); await hush(desk); await sync(desk);
  for (const p of all) await sync(p);
  const del = (p, id) => p.evaluate(({ id, date }) => { viewingDate = date; renderToday(); deleteEntry(date, getDayLog(date).entries.findIndex(e => e.id === id)); viewingDate = todayKey(); renderToday(); }, { id, date });
  // A device a year behind deletes one; a correct device deletes the other, then the device a
  // year ahead syncs (it used to drop both markers as "older than 180 days")
  await del(behind, 'clk-1'); await hush(behind); await sync(behind);
  await del(desk, 'clk-2'); await hush(desk); await sync(desk);
  await sync(ahead);
  // The tablet had not seen either deletion
  await sync(tablet);
  for (const p of all) await sync(p);
  for (const p of all) {
    expect(await has(p, 'clk-1')).toBe(false);
    expect(await has(p, 'clk-2')).toBe(false);
  }
  noErrors(...all);
});

test('an API key pasted with an invisible character works; one with curly quotes says what is wrong', async ({ browser, baseURL, sync: server }) => {
  const zw = await device(browser, baseURL, server, { key: server.key + '\u200b' });
  expect(await zw.evaluate(() => syncStatusMsg)).toMatch(/^Last synced/);
  const quoted = await device(browser, baseURL, server, { key: '\u2018' + server.key + '\u2019' });
  expect(await sync(quoted)).toMatch(/the API key has a character a key cannot hold \(such as a curly quote\)/);
  // Saving such a key in Settings is refused with the same reason
  await quoted.evaluate(() => { document.getElementById('set-sync-url').value = getSyncUrl(); document.getElementById('set-sync-key').value = '\u201ckey\u201d'; saveSyncSettings(); });
  expect(await toasts(quoted)).toContainEqual(expect.stringMatching(/^Not saved: the API key has a character/));
  noErrors(zw, quoted);
});

// ─── Review of the stress-test fixes ─────────────────────────────────────────

const delEntry = (p, id) => p.evaluate(id => {
  const d = getLogs().find(x => x.entries.some(e => e.id === id));
  viewingDate = d.date; renderToday(); deleteEntry(d.date, d.entries.findIndex(e => e.id === id));
  viewingDate = todayKey(); renderToday();
}, id);
// Runs f once, when the page's next request of this method to /sync/state is on its way
async function duringNext(page, method, f) {
  let done = false;
  await page.route(u => new URL(u).pathname === '/sync/state', async route => {
    if (route.request().method() === method && !done) { done = true; await f(); }
    return route.continue();
  });
  return () => done;
}

test('an entry deleted on another device stays deleted when something is logged here while the upload is on its way', async ({ browser, baseURL, sync: server }) => {
  const phone = await device(browser, baseURL, server, { seeded: true });
  const desk = await device(browser, baseURL, server);
  const w0 = await water(phone);
  await delEntry(desk, 'e2-1'); await hush(desk); await sync(desk);
  // The phone has a change of its own to send, and a glass of water is added during the upload
  await addEntry(phone, 'mine-1', day(0)); await hush(phone);
  const ran = await duringNext(phone, 'PUT', () => phone.evaluate(() => addWater(250)));
  await sync(phone);
  expect(ran()).toBe(true);
  await phone.unrouteAll();
  await sync(phone, true); await sync(phone, true); await sync(desk);
  for (const p of [phone, desk]) {
    expect(await has(p, 'e2-1')).toBe(false);
    expect(await has(p, 'mine-1')).toBe(true);
    expect(await water(p)).toBe(w0 + 250);
  }
  expect(server.entries().some(e => e.id === 'e2-1')).toBe(false);
  noErrors(phone, desk);
});

test('a delete pressed while a sync downloads stays deleted', async ({ browser, baseURL, sync: server }) => {
  const phone = await device(browser, baseURL, server, { seeded: true });
  const desk = await device(browser, baseURL, server);
  await addEntry(desk, 'desk-1', day(0)); await hush(desk); await sync(desk);
  const ran = await duringNext(phone, 'GET', () => delEntry(phone, 'e3-1'));
  await sync(phone);
  expect(ran()).toBe(true);
  await phone.unrouteAll();
  await sync(phone, true); await sync(desk);
  for (const p of [phone, desk]) {
    expect(await has(p, 'e3-1')).toBe(false);
    expect(await has(p, 'desk-1')).toBe(true);
  }
  noErrors(phone, desk);
});

test('a weigh-in logged again stays when its upload is refused because another device synced first', async ({ browser, baseURL, sync: server }) => {
  const phone = await device(browser, baseURL, server);
  const desk = await device(browser, baseURL, server);
  const weighed = p => p.evaluate(() => getWeightLog().some(w => w.date === todayKey()));
  await desk.evaluate(() => { viewingDate = todayKey(); logWeightToday('80.4'); });
  await hush(desk); await sync(desk); await sync(phone);
  await desk.evaluate(() => { openWeightHistory(); deleteWeightEntry(getWeightLog().slice(-14).reverse().findIndex(w => w.date === todayKey())); closeModal('weight-history-modal'); });
  await hush(desk); await sync(desk); await sync(phone);
  expect(await weighed(phone)).toBe(false);
  // The same weight again on the phone; the desktop syncs while the phone's upload is on its way (409)
  await phone.evaluate(() => { viewingDate = todayKey(); logWeightToday('80.4'); });
  await addEntry(desk, 'desk-2', day(0)); await hush(phone, desk);
  const ran = await duringNext(phone, 'PUT', () => sync(desk));
  await sync(phone);
  expect(ran()).toBe(true);
  await phone.unrouteAll();
  await sync(desk); await sync(phone);
  for (const p of [phone, desk]) {
    expect(await weighed(p)).toBe(true);
    expect(await has(p, 'desk-2')).toBe(true);
  }
  noErrors(phone, desk);
});

test('storage filling part way through a sync counts no water twice', async ({ browser, baseURL, sync: server }) => {
  const phone = await device(browser, baseURL, server, { seeded: true });
  const desk = await device(browser, baseURL, server);
  const w0 = await water(phone);
  await desk.evaluate(() => { addWater(300); LS.set('mt_exercise_log', [...getExerciseLog(), { id: 'ex-1', date: todayKey(), name: 'Run', duration_min: 30, kcal_burned: 300 }]); });
  await hush(desk); await sync(desk);
  await phone.evaluate(() => addWater(250)); await hush(phone);
  // The upload lands and its reply arrives, then saving the exercise it brought fills the storage
  await phone.evaluate(() => {
    const real = Storage.prototype.setItem;
    Storage.prototype.setItem = function (k, v) {
      if (k === 'mt_exercise_log') { Storage.prototype.setItem = real; throw new DOMException('full', 'QuotaExceededError'); }
      return real.call(this, k, v);
    };
  });
  expect(await sync(phone, true)).toMatch(/storage full on this device/);
  await sync(phone, true); await sync(desk);
  for (const p of [phone, desk]) {
    expect(await water(p)).toBe(w0 + 550);
    expect(await p.evaluate(() => getExerciseLog().some(e => e.id === 'ex-1'))).toBe(true);
  }
  noErrors(phone, desk);
});

test('a lost reply followed by deletions that pause the sync counts nothing twice and keeps later edits', async ({ browser, baseURL, sync: server }) => {
  const phone = await device(browser, baseURL, server, { seeded: true });
  const desk = await device(browser, baseURL, server);
  const w0 = await water(phone);
  await phone.evaluate(() => addWater(100)); await editEntry(phone, 'e3-0', { kcal: 111 }); await hush(phone);
  const dropped = await loseNextReply(phone);
  await sync(phone, true);
  expect(dropped()).toBe(true);
  await phone.unrouteAll();
  // The desktop changes the same entry again and adds water; then a script marks 7 entries deleted
  await sync(desk);
  await editEntry(desk, 'e3-0', { kcal: 333 }); await desk.evaluate(() => addWater(500)); await hush(desk); await sync(desk);
  const victims = (await entries(desk)).filter(e => e.id !== 'e3-0').slice(0, 7);
  const marks = await desk.evaluate(vs => Object.fromEntries(vs.map(v => { const { date, ...entry } = v; return [v.id, { at: Date.now(), fp: syncFp('entries', { date, entry }) }]; })), victims);
  const d = server.read(); for (const v of victims) for (const x of d.logs) x.entries = x.entries.filter(e => e.id !== v.id);
  d._deleted = Object.assign({}, d._deleted, { entries: Object.assign({}, (d._deleted || {}).entries, marks) }); server.write(d);
  expect(await sync(phone, true)).toMatch(/^Sync paused/);
  // A glass of water is added while the confirmed sync uploads
  const ran = await duringNext(phone, 'PUT', () => phone.evaluate(() => addWater(40)));
  await review(phone, 'Delete them');
  expect(ran()).toBe(true);
  await phone.unrouteAll();
  await sync(phone, true); await sync(desk);
  for (const p of [phone, desk]) {
    expect(await water(p)).toBe(w0 + 640);
    expect((await entries(p)).find(e => e.id === 'e3-0').kcal).toBe(333);
    for (const v of victims) expect(await has(p, v.id)).toBe(false);
  }
  expect(await fps(phone)).toBe(await fps(desk));
  noErrors(phone, desk);
});

test('an upload that never arrived counts its water once the server has a long list of uploads', async ({ browser, baseURL, sync: server }) => {
  const phone = await device(browser, baseURL, server, { seeded: true });
  const desk = await device(browser, baseURL, server);
  const w0 = await water(phone);
  // After weeks of use the server holds the ids of its last 200 uploads
  const d = server.read(); d._sync.uploads = Array.from({ length: 200 }, (_, i) => 'old' + i); server.write(d);
  await sync(phone, true); await sync(desk, true);
  await phone.evaluate(() => addWater(250)); await hush(phone);
  let blocked = false;
  await phone.route(u => new URL(u).pathname === '/sync/state', route => {
    if (route.request().method() === 'PUT' && !blocked) { blocked = true; return route.abort('connectionrefused'); }
    return route.continue();
  });
  expect(await sync(phone, true)).toMatch(/server offline\?$/);
  expect(blocked).toBe(true);
  await phone.unrouteAll();
  await desk.evaluate(() => addWater(250)); await hush(desk); await sync(desk);
  await sync(phone); await sync(desk);
  for (const p of [phone, desk]) expect(await water(p)).toBe(w0 + 500);
  noErrors(phone, desk);
});

test('an upload that landed but was answered 409 (a resent request) counts nothing twice', async ({ browser, baseURL, sync: server }) => {
  const phone = await device(browser, baseURL, server, { seeded: true });
  const desk = await device(browser, baseURL, server);
  const w0 = await water(phone);
  await phone.evaluate(() => addWater(250)); await hush(phone);
  let resent = false;
  await phone.route(u => new URL(u).pathname === '/sync/state', async route => {
    if (route.request().method() !== 'PUT' || resent) return route.continue();
    resent = true;
    await route.fetch(); // it lands, but the answer the app gets is the resend's 409
    return route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: 'The data changed since you fetched it; sync again' }) });
  });
  await sync(phone);
  expect(resent).toBe(true);
  await phone.unrouteAll();
  await desk.evaluate(() => addWater(100)); await hush(desk); await sync(desk);
  await sync(phone); await sync(desk);
  for (const p of [phone, desk]) expect(await water(p)).toBe(w0 + 350);
  noErrors(phone, desk);
});

test('a device whose clock jumps months ahead merges as usual (it is not "away")', async ({ browser, baseURL, sync: server }) => {
  const phone = await device(browser, baseURL, server, { seeded: true, clock: 1 });
  const desk = await device(browser, baseURL, server);
  const w0 = await water(phone, day(0));
  await phone.evaluate(() => { window.__jump = 200 * 24 * 60 * 60 * 1000; });
  await editEntry(desk, 'e3-0', { kcal: 333 }); await addWaterOn(desk, day(0), 500); await hush(desk); await sync(desk);
  // (written straight to storage: the app would now log water on the phone's new "today")
  await phone.evaluate(d => { const w = getWaterLog(); w[d] = (w[d] || 0) + 100; LS.set('mt_water_log', w); }, day(0)); await hush(phone);
  await sync(phone); await sync(desk);
  for (const p of [phone, desk]) {
    expect((await entries(p)).find(e => e.id === 'e3-0').kcal).toBe(333);
    expect(await water(p, day(0))).toBe(w0 + 600);
  }
  noErrors(phone, desk);
});

// Settings typed and not saved survive a sync that brings changes; nothing else is held back
test('a sync that brings changes keeps what was typed in Settings and shows the rest', async ({ browser, baseURL, sync: server }) => {
  const phone = await device(browser, baseURL, server, { seeded: true });
  const desk = await device(browser, baseURL, server, { width: 1440, height: 900 });
  await desk.evaluate(() => switchView('settings'));
  await desk.locator('#set-kcal').fill('1900');
  // The Sync Server card shows only in Developer Mode, so type into its key field directly
  await desk.evaluate(() => {
    const key = document.getElementById('set-sync-key');
    key.value = 'typed-not-saved';
    key.dispatchEvent(new Event('input', { bubbles: true }));
    document.activeElement.blur();
  });
  // Another device changes a different target
  await phone.evaluate(() => LS.set('mt_settings', { ...getSettings(), protein: 187 }));
  await sync(phone);
  await sync(desk, true);
  expect(await desk.evaluate(() => getSettings().protein)).toBe(187);
  await expect(desk.locator('#set-protein')).toHaveValue('187');
  await expect(desk.locator('#set-kcal')).toHaveValue('1900');
  await expect(desk.locator('#set-sync-key')).toHaveValue('typed-not-saved');
  // Save stores the typed target and keeps the other device's
  await desk.evaluate(() => saveSettings());
  expect(await desk.evaluate(() => { const s = getSettings(); return [s.kcal, s.protein]; })).toEqual([1900, 187]);
  noErrors(phone, desk);
});
