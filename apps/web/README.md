# web — OpenThai OCR in the browser

Live: <https://openthai-ocr-text-demo.pages.dev>

Angular app that reads Thai and English text from a photo of a document with
[OpenThai2.2-OCR-Text](https://huggingface.co/iapp/OpenThai2.2-OCR-Text-20261127) (v2.2.1). There is no server:
the model runs on the user's machine (ONNX Runtime Web, WebAssembly, in a Web Worker), and the
picked file never leaves the browser. UI is @20baht/ui.

```sh
bun run dev      # http://localhost:4200 — fetches the model into public/models/ first
bun run build    # static site in dist/web/browser
```

- **Input**: `.jpg` / `.jpeg`, `.png`, `.webp`, `.HEIC` / `.heif` and `.pdf`, several files at
  once (picked, dragged onto the page, or pasted with Ctrl+V), up to 50 pages a scan. Safari decodes
  HEIC itself; other browsers convert it to JPEG locally with `heic-to` (libheif in WebAssembly,
  loaded only when needed). A PDF is drawn page by page with pdf.js (loaded only when needed; its
  worker, WebAssembly, CMaps and standard fonts are copied to `/pdfjs/` by `angular.json`, so no
  CDN is contacted).
- **Orientation**: a sideways page (most lines run vertically) is turned a quarter, whichever way
  its longest lines read with more confidence; a page that reads badly is tried upside down and
  turned if that reads clearly better (`orient.ts`, the runtime's `ori` step). Boxes are always
  given in the picked image's own pixels.
- **Results**: page by page; the text can be edited, its digits shown as Thai or Arabic, a box on
  the page shows its line, and "อ่านเฉพาะส่วน" reads only a region dragged on the page.
- **Export**: copy, `.txt` (every page; edits kept), `.json` (lines, boxes, confidence) and a
  searchable PDF (`searchable-pdf.ts`, pdf-lib, loaded only when needed): each page's image with
  its lines as invisible text over their boxes. The text uses Sarabun (SIL OFL,
  `public/fonts/`), embedded whole and written glyph by glyph without shaping, so what is copied
  out of the PDF is exactly what was read.
- **Model files**: `scripts/fetch-model.ts` downloads `det.onnx`, `rec.onnx`, `rec2.onnx`,
  `judge9.onnx` and `rec_dict.txt` at a pinned Hugging Face revision (tag `v2.2.1`) and checks
  them against the repo's `SHA256SUMS`; `public/models/REVISION` records the revision they were
  checked for, so a new one checks every file again. They are served with the app (about 8 MB),
  gitignored.
- **2.2.1, old-style ๙**: typewriters and old print draw ๙ with a long bent tail, which the
  recognizer reads as ๕. After every other step, each ๕ of a kept line goes to `judge9.onnx`
  (a window of the line around it) and becomes ๙ from a score of 0.95; nothing else can change
  (`nine.ts`). 2.2.0's optional dewarping of phone photos is not included: it is off by default
  in the model too, and needs a 32 MB model the repository does not hold.
- **Threads**: ONNX Runtime uses up to 4 threads when the page is cross-origin isolated. The dev
  server sends `Cross-Origin-Opener-Policy: same-origin` and
  `Cross-Origin-Embedder-Policy: require-corp`; set the same headers on the static host, or it
  runs on one thread (slower, still correct).

## Layout

```
src/app/core/ocr/      the model's runtime (runtime/line_engine.py) ported to TypeScript
  engine.ts            detector -> DB boxes -> [turn upright] -> deskew -> line crops -> recognizer
                       (+ rec2) -> [upside down?] -> text
  orient.ts            sideways / upside-down tests and the quarter-turn maps (LineOCR._sideways…)
  nine.ts              2.2.1's ๙ check: the window around each ๕, the judge's input, only-๙ test
  geometry.ts          minAreaRect, unclip, connected regions (what OpenCV/pyclipper did)
  pixels.ts            greyscale, line cutting at height 48, background flattening
  layout.ts            skew, reading order (rows, prose columns, lists), mark fragments
  filter.ts            the line filter (stamps, signatures, specks; lone digits kept)
  marks.ts             floating tone marks put back into their line, line read again
  thai-text.ts         thai_norm.canonical, script fixes, spelling test, decimal points
  ocr.worker.ts        loads the four ONNX sessions, reads pages off the main thread
  ocr.service.ts       Angular side of the worker (signals: model state, progress)
src/app/core/image/    picked file -> pages (JPEG/PNG/WebP, HEIC converted, PDF drawn by pdf.js)
src/app/core/export/   page text and JSON, Thai/Arabic digits, the searchable PDF
src/app/modules/scan/  the page: document preview with line boxes (left), text (right)
```

Not ported from the Python runtime: splitting a detected line at a wide blank gap, word boxes, and the options v2.2.1 ships turned
off (`short_pad`, `rescan_below`, `join.paragraphs`, 2.2.0's dewarping).

## Deploy

Cloudflare Pages project `openthai-ocr-text-demo` (wrangler must be logged in):

```sh
bun run deploy   # build, then wrangler pages deploy dist/web/browser
```

`public/_headers` sets the COOP/COEP headers for threads and caches the model files.
