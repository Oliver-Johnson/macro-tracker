# Fonts

Self-hosted web fonts for the docs pages (macroslog.co.uk/docs/), so reading the docs never
contacts Google to fetch fonts. The pages use DM Serif Display for headings and DM Sans for
text. The app itself uses the system font and loads none of these files.

Both families are licensed under the SIL Open Font License 1.1, which allows bundling and
redistribution with the docs as long as the licence text travels with the fonts
(`LICENSE-<family>.txt`, copied unchanged from the npm packages).

Files are the Latin subset (`*-latin-<weight>-<style>.woff2`) taken unchanged from the
`@fontsource/<family>` packages on the npm registry. The weights and styles match what the docs
previously requested from Google Fonts. Characters outside the Latin subset fall back to the
system font. The `@font-face` rules that use them are in `docs/site.css`.

The service worker does not cache the docs, so a replaced file is picked up on the next visit
(subject to the browser's normal HTTP cache).

| Package | Version | File | SHA-384 |
|---|---|---|---|
| @fontsource/dm-sans | 5.3.1 | dm-sans-latin-300-normal.woff2 | 74b0872049d57a2d8f8c2e576a30ef8b501caa8161467925592992068e182980d28a2211360c99e5ad1a538de5d9c191 |
| @fontsource/dm-sans | 5.3.1 | dm-sans-latin-400-normal.woff2 | 65d041b9c76d400f3570302232b4731b4b0ab5a6e5a47edabdb4d0f2c2ff6cb4c96912ea2b0de2451224ec19595e604b |
| @fontsource/dm-sans | 5.3.1 | dm-sans-latin-400-italic.woff2 | 5f3a689b13b565c4d711a9cb176aa882a325bbd67ac246e2049bfabe3bb2fe120fe8735f51f07379f9a5e1ac07e2316e |
| @fontsource/dm-sans | 5.3.1 | dm-sans-latin-500-normal.woff2 | fe15830f9a7ca2aa16e5f8bec6dddc614931e035886c6523312fbce5077d6bdc82fa3b9ff09bb77e367be94f0fc5c603 |
| @fontsource/dm-sans | 5.3.1 | dm-sans-latin-600-normal.woff2 | d71c135337fa1faac0900bf594f2a6ac03893189b49df7f3ca31fa57509aac21996a957175f4edebe91d34daadff290b |
| @fontsource/dm-serif-display | 5.3.1 | dm-serif-display-latin-400-normal.woff2 | 1c3ccd99550b49b05c1a2f0c9e63e48d4667d0270710b9413d92e9bc93307feea1ccf5be8bf2bb8e4f69f66559d7b4ff |
| @fontsource/dm-serif-display | 5.3.1 | dm-serif-display-latin-400-italic.woff2 | 3428203aad2719a6cba58243da920768838e507026ab14a1fa43ba64ab75a80659055bfae43356a38051f5740c7c3510 |
