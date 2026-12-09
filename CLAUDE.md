# Macrolog — Project Instructions

## Overview
Macrolog (macroslog.co.uk) is a publicly used PWA for tracking daily calories and macronutrients. It is no longer a personal project — real users depend on it.

## Documentation (keep in sync)
- `docs/index.html` — main docs page; its What's New section holds exactly four cards, each with a title and one to six short bullets (tests/docs.spec.js checks this), written for users (what they will notice). When a change matters to users, update the card it belongs to or replace the oldest card, and keep the version label current
- `docs/changelog.html` — full reverse-chronological changelog; add an entry for every meaningful change
- Both pages are live at macroslog.co.uk/docs/

**Rule: whenever you commit changes to index.html or sw.js, keep the What's New cards (exactly four, each with a title and one to six short bullets; tests/docs.spec.js checks this) and the version label current, and add a changelog entry for every meaningful change before pushing.**

## Versioning
- Format: `Version YYYY-MM-DD.N` in index.html (search for `Version 20`) and matching `CACHE_NAME`/`APP_VERSION` in sw.js
- Bump the patch number (N) with every commit
- CI checks version consistency between index.html and sw.js — they must match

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
