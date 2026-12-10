// The test fixture for devices.spec.js: like smoke.spec.js's, every test fails on an uncaught
// page error or a Content-Security-Policy violation, and nothing leaves the test server.
const { test: base, expect } = require('playwright/test');

const CSP_MESSAGE = /Content Security Policy|CSP violation/i;

// Each page reports its policy violations to the console, and the browser logs its own
// "Refused to ..." line, which also covers workers.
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

const isLocal = url => url.hostname === '127.0.0.1' || url.hostname === 'localhost';

const test = base.extend({
  // Abort every request that is not to the local test server (Open Food Facts, USDA, AI
  // providers), so runs behave the same locally and in CI.
  context: async ({ context }, use) => {
    await context.route(url => !isLocal(url), route => route.abort());
    await use(context);
  },
  cspViolations: [async ({ context }, use) => {
    const violations = [];
    await watchCsp(context, violations);
    await use(violations);
    expect(violations, 'Content-Security-Policy violations').toEqual([]);
  }, { auto: true }],
  pageErrors: [async ({ page }, use) => {
    const errors = [];
    page.on('pageerror', err => errors.push(err.message));
    await use(errors);
    expect(errors, 'uncaught errors on the page').toEqual([]);
  }, { auto: true }],
});

module.exports = { test, expect, watchCsp, isLocal };
