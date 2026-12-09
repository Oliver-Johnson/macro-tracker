// TEMPORARY: facts about Firefox and WebKit that cannot be checked in a cloud session. Printed
// to the CI log; this file is removed before review.
const fs = require('fs');
const path = require('path');
const { test } = require('playwright/test');

test('diagnose: persist, user activation, first-visit loads, stalled start', async ({ playwright, browserName }, testInfo) => {
  test.skip(!['firefox-android', 'iphone-15-pro-max', 'android-pixel-7'].includes(testInfo.project.name), 'one phone per engine');
  test.setTimeout(90_000);
  const log = (...a) => console.log('[diag ' + browserName + ']', ...a);
  const ROOT = path.join(__dirname, '..');
  const mode = { v: 'up' };
  const seen = [];
  const server = require('http').createServer((req, res) => {
    seen.push(mode.v + ' ' + req.url + ' ' + (req.headers['service-worker'] || '') + ' ' + (req.headers['sec-fetch-dest'] || ''));
    if (mode.v === 'stall') return;
    const p = new URL(req.url, 'http://x').pathname;
    const f = path.join(ROOT, p.endsWith('/') ? p + 'index.html' : p);
    if (!fs.existsSync(f) || !fs.statSync(f).isFile()) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'content-type': f.endsWith('.html') ? 'text/html' : f.endsWith('.js') ? 'application/javascript' : f.endsWith('.json') ? 'application/json' : 'image/png' });
    res.end(fs.readFileSync(f));
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  const browser = await playwright[browserName].launch();
  const { viewport, userAgent, hasTouch, isMobile } = testInfo.project.use;
  try {
    // 1. user activation and persist()
    const ctx1 = await browser.newContext({ viewport, userAgent, hasTouch, isMobile, serviceWorkers: 'block' });
    const p1 = await ctx1.newPage();
    p1.on('console', m => { if (/\[t\]/.test(m.text())) log('console', m.text()); });
    await p1.goto(base + '/');
    log('userActivation', await p1.evaluate(() => typeof navigator.userActivation + ' ' + (navigator.userActivation && navigator.userActivation.isActive)));
    await p1.evaluate(() => { window.__clicked = []; document.addEventListener('click', () => window.__clicked.push(navigator.userActivation ? navigator.userActivation.isActive : 'n/a'), true); });
    await p1.locator('#tour-welcome-backdrop').getByRole('button', { name: 'Skip Tutorial' }).click();
    log('isActive during click', JSON.stringify(await p1.evaluate(() => window.__clicked)));
    log('storage.persist', await p1.evaluate(() => typeof (navigator.storage && navigator.storage.persist)));
    log('persist() answer within 3 s', await p1.evaluate(() => Promise.race([navigator.storage.persist().then(v => 'resolved ' + v, e => 'rejected ' + e), new Promise(r => setTimeout(() => r('no answer in 3 s'), 3000))])));
    log('persisted()', await p1.evaluate(() => navigator.storage.persisted().then(String)));
    await ctx1.close();

    // 2. first visit with the service worker: every load, and how it happened
    const ctx2 = await browser.newContext({ viewport, userAgent, hasTouch, isMobile, serviceWorkers: 'allow' });
    await ctx2.addInitScript(() => {
      const n = Number(sessionStorage.getItem('diag_loads') || 0) + 1;
      sessionStorage.setItem('diag_loads', String(n));
      const nav = performance.getEntriesByType('navigation')[0];
      console.log('[t] load ' + n + ' type=' + (nav && nav.type) + ' at ' + Math.round(performance.timeOrigin % 100000) + ' controller=' + !!(navigator.serviceWorker && navigator.serviceWorker.controller));
      addEventListener('beforeunload', () => console.log('[t] beforeunload after ' + Math.round(performance.now()) + 'ms'));
      const push = history.pushState.bind(history), go = history.go.bind(history);
      history.pushState = (...a) => { console.log('[t] pushState ' + JSON.stringify(a[0])); return push(...a); };
      history.go = d => { console.log('[t] history.go ' + d); return go(d); };
      if (navigator.serviceWorker) navigator.serviceWorker.addEventListener('controllerchange', () => console.log('[t] controllerchange at ' + Math.round(performance.now()) + 'ms'));
    });
    const p2 = await ctx2.newPage();
    p2.on('console', m => { if (/\[t\]/.test(m.text())) log('console', m.text()); });
    p2.on('framenavigated', f => { if (f === p2.mainFrame()) log('framenavigated', f.url()); });
    let loads = 0;
    p2.on('load', () => { loads++; log('load event', loads); });
    await p2.goto(base + '/');
    await p2.waitForFunction(() => navigator.serviceWorker.controller, null, { timeout: 15000 });
    await p2.waitForTimeout(3000);
    log('loads after 3 s', loads, 'sessionStorage loads', await p2.evaluate(() => sessionStorage.getItem('diag_loads')));

    // 3. a connection that never answers
    seen.length = 0;
    mode.v = 'stall';
    const t = Date.now();
    const r = await p2.goto(base + '/', { waitUntil: 'commit', timeout: 15000 }).then(() => 'committed', e => 'goto failed: ' + e.message.split('\n')[0]);
    log('stalled goto (commit):', r, 'after', Date.now() - t, 'ms');
    const r2 = await p2.waitForLoadState('domcontentloaded', { timeout: 10000 }).then(() => 'dcl', e => 'no dcl: ' + e.message.split('\n')[0]);
    log('stalled dcl:', r2, 'after', Date.now() - t, 'ms', 'version:', await p2.locator('#app-version').textContent({ timeout: 2000 }).catch(() => 'none'));
    log('requests the server saw while stalled:', JSON.stringify(seen));
    mode.v = 'up';
    await ctx2.close();
  } finally {
    await browser.close();
    server.close();
  }
});
