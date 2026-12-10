## Checks

- [ ] I have not edited `index.html` or `sw.js` without understanding the PWA cache implications
- [ ] The version string in `index.html` has been bumped (format: `Version YYYY-MM-DD.N`)
- [ ] `sw.js` `CACHE_NAME` and `APP_VERSION` match the new version
- [ ] `docs/changelog.html` has an entry for this version, What's New is updated, and any feature guide in `docs/` that describes what changed is updated
- [ ] `manifest.json` is still valid JSON
- [ ] The app works offline after the change (PWA service worker caches correctly)
- [ ] CI passes (no broken symlinks, `.nojekyll` present, `index.html` and `sw.js` versions match, `docs/changelog.html` has an entry for the version, no conflict markers; smoke tests on Chromium and WebKit; the sync server's own tests)

## What this changes

<!-- Brief description of what the PR does and why -->

## Testing done

<!-- How did you verify this works? Steps to test manually, screenshots if relevant -->

## Notes for reviewer

<!-- Anything that needs special attention or context -->
