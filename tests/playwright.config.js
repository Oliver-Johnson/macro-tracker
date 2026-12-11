// Smoke test config for Macrolog.
//
// Setup (once): npm install --no-save playwright@1.63.0 @zxing/library@0.23.0 && npx playwright install chromium
// Run locally (Chromium only):
//   MT_BROWSERS=chromium npx playwright test -c tests/playwright.config.js
// CI runs each engine in a job of its own (MT_BROWSERS=chromium, webkit or firefox);
// with no MT_BROWSERS set, all three run.
const path = require('path');
const { defineConfig, devices } = require('playwright/test');

const PORT = Number(process.env.MT_PORT || 4317);
const BROWSERS = (process.env.MT_BROWSERS || 'chromium,webkit,firefox')
  .split(',').map(s => s.trim()).filter(Boolean);

// Firefox for Android. Playwright's Firefox has no mobile mode (isMobile), so this is a
// touch screen of a small Android phone's size with Firefox's Android user agent.
const FIREFOX_ANDROID = {
  defaultBrowserType: 'firefox',
  userAgent: 'Mozilla/5.0 (Android 15; Mobile; rv:155.0) Gecko/155.0 Firefox/155.0',
  viewport: { width: 360, height: 760 },
  screen: { width: 360, height: 800 },
  deviceScaleFactor: 3,
  hasTouch: true,
};

// Most users are on Android Chrome, then iOS Safari, so phones come first. Each engine has
// small and large phones, a phone held sideways, a tablet and a computer. A test that does
// not depend on the screen runs on one phone per engine (ENGINE_PHONES in smoke.spec.js).
const DEVICES = [
  // Chromium: Android Chrome, Samsung Internet, and Chrome or Edge on a computer
  { name: 'android-galaxy-s8', use: { ...devices['Galaxy S8'] } },        // 360x740
  { name: 'android-pixel-7', use: { ...devices['Pixel 7'] } },            // 412x839
  { name: 'android-narrow-320', use: {                                    // 320x568
    ...devices['Galaxy S8'],
    viewport: { width: 320, height: 568 },
    screen: { width: 320, height: 568 },
  } },
  { name: 'android-landscape', use: { ...devices['Pixel 7 landscape'] } }, // 863x360
  { name: 'android-tablet', use: { ...devices['Galaxy Tab S4'] } },      // 712x1138
  { name: 'android-fold-open', use: { ...devices['Galaxy Z Fold 6'] } },  // 928x1004
  { name: 'desktop-chrome', use: {
    ...devices['Desktop Chrome'],
    viewport: { width: 1440, height: 900 },
  } },
  { name: 'desktop-edge-laptop', use: { ...devices['Desktop Edge'] } },  // 1280x720

  // WebKit: Safari on iPhone, iPad and Mac (every iOS browser uses WebKit)
  { name: 'iphone-se', use: { ...devices['iPhone SE'] } },                // 320x568
  { name: 'iphone-15-pro-max', use: { ...devices['iPhone 15 Pro Max'] } }, // 430x739
  { name: 'iphone-landscape', use: { ...devices['iPhone 15 landscape'] } }, // 734x343
  { name: 'ipad-mini', use: { ...devices['iPad Mini'] } },                // 768x1024
  { name: 'ipad-landscape', use: { ...devices['iPad Pro 11 landscape'] } }, // 1194x834, the computer layout on a touch screen
  { name: 'desktop-safari', use: { ...devices['Desktop Safari'] } },     // 1280x720

  // Firefox: on Android and on a computer
  { name: 'firefox-android', use: FIREFOX_ANDROID },                      // 360x760
  { name: 'desktop-firefox', use: { ...devices['Desktop Firefox'] } },   // 1280x720
];

module.exports = defineConfig({
  testDir: __dirname,
  outputDir: 'test-results',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: [
    ...(process.env.CI ? [['github']] : []),
    ['list'],
    ['html', { open: 'never', outputFolder: 'playwright-report' }],
  ],
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    // The service worker claims the page on first load and triggers a reload
    // (controllerchange), which would make every test racy. It also hides its
    // requests from page.route, so block it and test the page itself.
    serviceWorkers: 'block',
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
  projects: DEVICES.filter(d => BROWSERS.includes(d.use.defaultBrowserType)),
  webServer: {
    command: `python3 -m http.server ${PORT} --bind 127.0.0.1`,
    cwd: path.join(__dirname, '..'),
    url: `http://127.0.0.1:${PORT}/index.html`,
    reuseExistingServer: !process.env.CI,
    stderr: 'ignore', // http.server logs every request to stderr
    timeout: 30_000,
  },
});
