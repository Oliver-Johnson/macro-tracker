# Fonts

Self-hosted web fonts for three of the beta's visual styles, so the app never contacts
Google to fetch fonts. Each style loads only its own font, and only when that style is
selected: Gradient uses Manrope, Zen uses Inter and Bold uses Archivo. The default
style, Soft, Editorial and Retro load no web font.

All three families are licensed under the SIL Open Font License 1.1, which allows
bundling and redistribution with the app as long as the licence text travels with the
fonts (`LICENSE-<family>.txt`, copied unchanged from the npm packages).

Files are the Latin subset (`*-latin-<weight>-normal.woff2`) taken unchanged from the
`@fontsource/<family>` packages on the npm registry. The weights match what the beta
previously requested from Google Fonts. Characters outside the Latin subset fall back
to the system font.

The service worker keeps these files in their own cache (`FONT_CACHE` in `sw.js`), cache-first and
without expiry. If a file here is ever replaced under the same name, bump `FONT_CACHE` (for example
`macro-tracker-fonts-2`) so the old copy is dropped; otherwise users keep the old file.

| Package | Version | File | SHA-384 |
|---|---|---|---|
| @fontsource/archivo | 5.3.0 | archivo-latin-400-normal.woff2 | 3f757ae257b49a89b583894e74c30cd967687c8fd50edc9f39e0aeee5eae6ab9f0f6c5f60578558167f5c5b0f8b8763e |
| @fontsource/archivo | 5.3.0 | archivo-latin-700-normal.woff2 | b863806ec849ae99759321b26801711292479de8d748612fee86764994662ffc9fe99689347aed7d263895aeac9b0f0f |
| @fontsource/archivo | 5.3.0 | archivo-latin-900-normal.woff2 | b8f81ee195f71e5ffed857c9ba89f0fff25a88005c3838920653598c2d4c778fbb4367e65cefc4a84bf5d9d9066434dd |
| @fontsource/inter | 5.3.0 | inter-latin-200-normal.woff2 | 484235d2dfc6c1737d5fe18492396e6053fa19961178004aec7d8a041d1de3d7f115b797209423243c1070d0c3500784 |
| @fontsource/inter | 5.3.0 | inter-latin-300-normal.woff2 | dacfcf7d80914d597cd0447ff3c4db53340d7204fc310cb86829c8ec55f55bbe3ca8dac26b86bf64726100550a6f2f17 |
| @fontsource/inter | 5.3.0 | inter-latin-400-normal.woff2 | b6a8741403a3c30a3c41cadf9a9b6c6d4fce1fddfde1dba91a3d9ddb3250ee5149744e68bb346bd77fb6265c15eefac4 |
| @fontsource/inter | 5.3.0 | inter-latin-500-normal.woff2 | 19cf98d275039f854d3dcb54c66edf19e0b7233410b1da4213f4c67f44961a630d9cacd317f5bdc12517d80dd28d5de8 |
| @fontsource/manrope | 5.3.0 | manrope-latin-400-normal.woff2 | 3193332cf17c094950182a9ff9f790388284ce6a113ff4833e78297cd222bfb0dab2a6edb22906b2178b65607df29011 |
| @fontsource/manrope | 5.3.0 | manrope-latin-600-normal.woff2 | 16b1d2f062c62b2c07d755e4a1cdb45675f040b18d6061b0efdb7c89a4ee4d7d64eb3d3b8609eb4b066b421c046878d8 |
| @fontsource/manrope | 5.3.0 | manrope-latin-700-normal.woff2 | 96acb2d0f5ae3aff734b6a787305f60ec72426ea1cf463b76ddb494d01b05fc49971af28ae3bdcf87fa419e20e1e50b5 |
| @fontsource/manrope | 5.3.0 | manrope-latin-800-normal.woff2 | 847fdc59d7e9b8e4fc31af78449c4230d2f326e271f121a6a1baa9c13487970d12f0c88bbc55009452a03457e8c12a90 |
