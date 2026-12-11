# Security

## Privacy: what stays on your device and what leaves it

**Stays on your device.** Everything you log (food, recipes, custom foods, weight,
water, targets and settings) is stored in your browser's localStorage. There is no
account and no analytics. Export JSON writes that data to a file you choose.
The barcode reader (ZXing) and the nutrition-label reader (Tesseract) are part of
Macrolog and are served from macroslog.co.uk itself, from the `vendor/` folder.
Nothing is downloaded from unpkg.com or cdn.jsdelivr.net. Each is fetched only when
it is needed (the barcode reader on browsers without a working built-in one, the
label reader the first time you scan a label) and the service worker then keeps it,
including across app updates. A label photo is read on your device and is not
uploaded.

**Sent to other services.**

- Text you type into food search is sent to Open Food Facts and USDA FoodData
  Central. A scanned barcode is sent to Open Food Facts.
- No fonts come from other sites. The docs pages serve their own copies of their
  fonts (`docs/fonts/`), and the app's own fonts (for the beta's Bold, Zen and
  Gradient styles) are served from the site itself (`fonts/`), so Google Fonts never
  sees the visitor's IP address.

**Optional, off by default (set up under Developer Mode).**

- AI features send data to the provider you chose (Anthropic, Google or OpenAI),
  using your own API key: describing a meal sends the text you typed; a daily
  summary sends that day's foods with their calories and macros, the day's totals
  and your targets; a weekly summary sends each day's calorie and macro totals and
  your targets.
- Sync is two-way. It sends your food log, recipes, custom foods, settings (which
  include your calorie and macro targets), daily targets, weight, water, exercise and
  fasting records to the server address you entered, with your sync key, and receives
  the same kinds of data back. It runs when the app opens, a few seconds after each
  change, every couple of minutes while the app is open, and when you press a Sync
  button. The sync server saves what it receives as a plain JSON file on the computer
  it runs on, readable only by the user running it, and keeps recent copies of it.
- Every device that syncs with the same server shares one log: what one device sends
  (including deletions) appears on the others, and the server's copy, including any
  edit made to the file on the server, is merged into this device's data. Each time
  the app opens it also asks the server for targets, with your sync key, and targets
  the server gives for today replace this device's targets for today. This keeps
  happening even if you later turn Developer Mode off; to stop it, turn Developer
  Mode on, clear the server address and save.

**Keys.** The AI key and the sync key are stored in your browser's localStorage in
plain text. They are not included in Export JSON. Any script running on the page can
read them, so use keys you can revoke. Generated AI summaries are also saved in
localStorage.

**Service worker.** To work offline, the app keeps copies of food-search and barcode-lookup
responses in the browser's cache until the next app update.

## Scope

- the live site, macroslog.co.uk
- the beta site, beta.macroslog.co.uk (built from the `beta` branch)
- the docs pages under macroslog.co.uk/docs/
- the optional sync server in `sync-server/`

Things that would count as a security problem include:

- a crafted import file or server reply that executes script or breaks the page
- a crafted payload that makes the page hang or exhaust memory
- data leaving the device in a way not described above

## Reporting

Please report privately rather than opening a public issue, using
[GitHub's private vulnerability reporting](https://github.com/Oliver-Johnson/macro-tracker/security/advisories/new)
on this repository.

Include what you did, what happened, and a reproduction case if possible. You will
get an acknowledgement, and credit in the fix unless you would rather not.

## Supported versions

The live site is built from `master` on every push, so a fix is live as soon as
it merges. An app that is already open shows "A new version is ready. Tap to update."
and otherwise picks the fix up the next time it is opened. The beta site is built from the `beta` branch and is for testing.
