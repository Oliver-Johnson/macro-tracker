# Vendored libraries

Macrolog serves its two outside libraries from this folder instead of a CDN, so the code that
runs in the app is exactly the code reviewed here, and it works offline once it has been used.
Each file below is copied unchanged from the npm package named, downloaded from
`https://registry.npmjs.org/`. Folder names carry the version: when a library is updated, put it
in a new folder and change the folder name in `index.html` and in `LIBRARIES` in `sw.js` (the
service worker keeps one cache per folder name, and drops caches for folders no longer listed).

Neither library is loaded when the app starts. ZXing (barcode reader) is loaded only on browsers
with no working built-in barcode detector; Tesseract (nutrition label reader) only when a label is
scanned.

| File | Package and version | Path in the package | Bytes | SHA-384 |
|---|---|---|---|---|
| `zxing-0.23.0/index.min.js` | `@zxing/library@0.23.0` | `umd/index.min.js` | 362150 | `sha384-0ASr5PEWAMtTnWsn0PzKmioHVDA4+QqFiJr94io/0DCrGP6E1gRAmbO6O8y5WZW9` |
| `tesseract-5.1.1/tesseract.min.js` | `tesseract.js@5.1.1` | `dist/tesseract.min.js` | 66695 | `sha384-GJqSu7vueQ9qN0E9yLPb3Wtpd7OrgK8KmYzC8T1IysG1bcvxvIO4qtYR/D3A991F` |
| `tesseract-5.1.1/worker.min.js` | `tesseract.js@5.1.1` | `dist/worker.min.js` | 123724 | `sha384-zxn+VqofFzXpH99dUb3fa4ywoSBQJPy6/6oEaJHPlblZXr53a0g1Jl6720vgSzB7` |
| `tesseract-5.1.1/core/tesseract-core-simd-lstm.wasm.js` | `tesseract.js-core@5.1.1` | `tesseract-core-simd-lstm.wasm.js` | 3938657 | `sha384-YM1G+zaWYy9VSRP2C101LCgzh7n3Hqb6OEm9qDoZYgCADsni3nnECskC3WialQB7` |
| `tesseract-5.1.1/core/tesseract-core-lstm.wasm.js` | `tesseract.js-core@5.1.1` | `tesseract-core-lstm.wasm.js` | 3938277 | `sha384-EKWY5JDwphQoyxhvYU7eaCcyQ0EdV6fZK3L2vzfZcv2ichRdNd6pSnyWPNv6fMuR` |
| `tesseract-5.1.1/lang/eng.traineddata.gz` | `@tesseract.js-data/eng@1.0.0` | `4.0.0_best_int/eng.traineddata.gz` | 2952873 | `sha384-JI+fraGAoc5GBGIliuqzHRnP1nJyrukg5ggNSBv/TO+YOVj+6Te6XXQOx7ia10xq` |

Total: 11,382,376 bytes (about 11.4 MB).

Tesseract picks one of the two engine files when it starts (the `simd` one on devices that
support SIMD, which is nearly all of them). Only the LSTM engine files are here, because the app
always runs Tesseract in LSTM-only mode (`createWorker('eng', 1, ...)`); the language data is the
`4.0.0_best_int` set that tesseract.js 5 uses by default in that mode. The app passes
`workerPath`, `corePath` and `langPath` pointing at these files, so Tesseract fetches nothing
from a CDN.

To check a file: `openssl dgst -sha384 -binary <file> | base64`.

## Licences

| Package | Licence | Licence text |
|---|---|---|
| `@zxing/library` | Apache License 2.0 | `zxing-0.23.0/LICENSE` (with its notices for bundled code) |
| `tesseract.js` | Apache License 2.0 | `tesseract-5.1.1/LICENSE`; notices for code bundled into the two scripts are in `tesseract.min.js.LICENSE.txt` and `worker.min.js.LICENSE.txt` (MIT and BSD-3-Clause) |
| `tesseract.js-core` | Apache License 2.0 | `tesseract-5.1.1/core/LICENSE` |
| `@tesseract.js-data/eng` | MIT (the package); the language data itself is from Google's Tesseract `tessdata`, Apache License 2.0 | below |

### MIT licence of `@tesseract.js-data/eng`

The package ships no licence file of its own; its `package.json` gives `"license": "MIT"` and its
authors as Balearica and jeromewu.

```
MIT License

Copyright (c) Balearica and jeromewu (@tesseract.js-data/eng)

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

The Apache License 2.0 text that covers the other three packages and the `tessdata` language
data is in full in `tesseract-5.1.1/LICENSE` (identical text in `tesseract-5.1.1/core/LICENSE`,
and in `zxing-0.23.0/LICENSE` followed by ZXing's notices).
