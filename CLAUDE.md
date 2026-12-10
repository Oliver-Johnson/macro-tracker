# Macrolog — Project Instructions

## Overview
Macrolog (macroslog.co.uk) is a publicly used PWA for tracking daily calories and macronutrients. It is no longer a personal project — real users depend on it.

## Documentation (keep in sync)
- `docs/index.html` — main docs page; its What's New section holds exactly four cards, each with a title and one to six short bullets (tests/docs.spec.js checks this), written for users (what they will notice). When a change matters to users, update the card it belongs to or replace the oldest card, and keep the version label current
- On the `beta` branch, What's New has one more card, first: "Only in the beta", listing what the beta has that the main app does not (so the beta has five cards; the beta card also has a title and one to six short bullets). Keep it current when a beta-only feature changes, and drop a line when that feature reaches master. Beta-only changes go in a "Beta" entry at the top of the changelog; the version stays master's
- `docs/changelog.html` — full reverse-chronological changelog; add an entry for every meaningful change
- Both pages are live at macroslog.co.uk/docs/

**Rule: whenever you commit changes to index.html or sw.js, keep the What's New cards (exactly four, each with a title and one to six short bullets; tests/docs.spec.js checks this) and the version label current, and add a changelog entry for every meaningful change before pushing.**

## Versioning
- Format: `Version YYYY-MM-DD.N` in index.html (search for `Version 20`) and matching `CACHE_NAME`/`APP_VERSION` in sw.js
- Bump the patch number (N) with every commit
- CI checks version consistency between index.html and sw.js — they must match

## Beta channel
- beta.macroslog.co.uk is built from the `beta` branch: `.github/workflows/publish-beta.yml` pushes the built site to the MacrosLog-beta repo, so never edit that repo by hand
- On `beta`, leave the version line alone; the publish stamps `Version <date>.<run>-beta` and applies the beta's CNAME and manifest from `.github/beta/`
- Fixes reach the beta by merging `master` into `beta`; beta features ship by merging `beta` (or cherry-picking) into `master`

## Data Safety
- The app stores all user data in localStorage — there is no server backup
- Never modify tour/demo data injection without verifying the full backup/restore cycle
- `clearTourDemoData()` must only be called when `TOUR_DEMO_KEY` is set
- `injectTourDemoData()` must only be called for new users with no existing data (`hasExistingUserData()`)

## Key files
- `index.html` — entire app (HTML + CSS + JS, single file)
- `sw.js` — service worker; CACHE_NAME and APP_VERSION must match index.html version
- `docs/index.html` — documentation page
- `docs/changelog.html` — changelog page
- `manifest.json` — PWA manifest
- `CNAME` — custom domain (macroslog.co.uk)
