# Security

## Privacy: what stays on your device and what leaves it

**Stays on your device.** Everything you log (food, recipes, custom foods, weight,
water, targets and settings) is stored in your browser's localStorage. There is no
account and no analytics. Export JSON writes that data to a file you choose.

**Sent when you use the feature.**

- Text you type into food search is sent to Open Food Facts and USDA FoodData
  Central. A scanned barcode is sent to Open Food Facts.
- The barcode scanner library (ZXing) is downloaded from unpkg.com, and the
  nutrition-label reader (Tesseract) from cdn.jsdelivr.net. Those hosts can see
  your IP address when the files are fetched.
- The docs pages and the beta site load fonts from Google Fonts, so Google can see
  the visitor's IP address.

**Optional, off by default (set up under Developer Mode).**

- AI features send the day's or week's food list to the provider you chose
  (Anthropic, Google or OpenAI), using your own API key.
- Sync sends your food log, recipes, custom foods and settings to the server address
  you entered.

**Keys.** The AI key and the sync key are stored in your browser's localStorage in
plain text. They are not included in Export JSON. Any script running on the page can
read them, so use keys you can revoke. Generated AI summaries are also saved in
localStorage.

**Service worker.** To work offline, the app keeps copies of food-search responses in
the browser's cache until the next app update.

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

The live site is built from `master` on every push, so a fix reaches users as soon
as it merges. The beta site is built from the `beta` branch and is for testing.
