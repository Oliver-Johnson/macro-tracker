# Contributing

Thanks for looking. Issues and pull requests are both welcome, and so is simply
telling me something looked wrong or didn't add up — that is harder to find out than
it sounds.

## The one thing that will trip you up

**`index.html` is the whole app (it loads two pinned libraries from `vendor/` only
when scanning). The documentation site is the pages in `docs/`.**

The app intentionally has no build step — it is one HTML file plus those two
libraries, with no other dependencies. This is what makes it work offline and load instantly. If you are
making changes, edit `index.html` directly.

## Running the checks

To try a change, serve the repo root with any static server (for example
`python3 -m http.server`) and open it in a browser.

The smoke tests in `tests/` drive the app in Playwright on 16 devices: Android
phones (small, large, sideways), an Android tablet and a foldable, iPhones,
iPads, and computers in Chrome, Edge, Safari and Firefox. To run them locally in
Chromium:

```bash
npm install --no-save playwright@1.63.0 @zxing/library@0.23.0 && npx playwright install chromium
MT_BROWSERS=chromium npx playwright test -c tests/playwright.config.js
```

That command also runs the checks on the docs pages (`tests/docs.spec.js`). On the
beta it also runs the two-way sync tests (`tests/sync.spec.js`), which start the
sync server: they need Python with flask and flask-cors (`MT_PYTHON` picks the
Python) and are skipped without them.

Add `firefox` or `webkit` to `MT_BROWSERS` (and to `playwright install`) to run
those engines too. CI runs each engine in a job of its own, and checks that:

- the version string in `index.html` matches the cache name in `sw.js`
- `docs/changelog.html` has an entry for the version in `index.html`
- `.nojekyll` is present, so GitHub Pages serves the site as is
- there are no broken symlinks
- there are no leftover merge conflict markers
- the sync server's own tests pass (to run them, go to the `sync-server` folder and
  run `python -m unittest test_auth test_server`)

If you change `index.html` or `sw.js`, bump the version (`Version YYYY-MM-DD.N` in
`index.html`, and the same version in `CACHE_NAME` and `APP_VERSION` in `sw.js`), add
an entry at the top of `docs/changelog.html`, and keep the four What's New cards in
`docs/index.html` current. On the `beta` branch, leave the version alone (the beta
publish stamps its own), put beta-only changes in the "Beta" entry at the top of
`docs/changelog.html`, and keep the "Only in the beta" card, which comes first in
What's New, current.

Before submitting a PR, check that CI passes.

## What to contribute

- **Bug fixes** — something calculated wrong, a UI element that doesn't work, a PWA
  issue. Include steps to reproduce.
- **UX improvements** — the goal is a fast, reliable macro tracker that works offline.
  Anything that makes it clearer or faster is welcome.
- **Data corrections** — if a food entry has wrong macros, or a unit conversion is off.

## What is out of scope

- Server-side features the app depends on. Everything runs in the browser, with no
  account and no analytics, and that is a deliberate constraint. The self-hosted sync
  server and the bring-your-own-key AI features are opt-in extras behind Developer Mode,
  and the app must keep working fully without them.
- Integrations that need a key or account for core features.
- Framework migrations. The single-file architecture is intentional.

## Style

Match the surrounding code. Comments explain *why*, particularly where something
non-obvious has been done for a specific reason (PWA quirks, iOS Safari workarounds,
etc.).

Keep the file self-contained. The only external scripts are ZXing (barcodes) and
Tesseract.js (label OCR), served from pinned copies in `vendor/` (see `vendor/README.md`);
please don't add more, and don't load scripts from a CDN.
