/**
 * A PDF drawn page by page with pdf.js, on this machine. Loaded on first use (pdf.js and its
 * worker are about 1.7 MB, served next to the app from /pdfjs/).
 */
import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist'

const BASE = new URL('pdfjs/', document.baseURI).href
GlobalWorkerOptions.workerSrc = `${BASE}pdf.worker.min.mjs`

/** Pages are drawn so their long side has about this many pixels (A4 at about 250 dpi). */
const LONG_SIDE = 2900
/** More pages than this are refused: each one is a full OCR run. */
const MAX_PDF_PAGES = 50

const toBlob = (canvas: HTMLCanvasElement): Promise<Blob> =>
  new Promise((resolve, reject) => {
    canvas.toBlob(
      (b) => {
        if (b) resolve(b)
        else reject(new Error('วาดหน้า PDF ไม่สำเร็จ'))
      },
      'image/jpeg',
      0.92,
    )
  })

/** Each page of the PDF as a JPEG, white behind it. */
export async function pdfPages(
  file: Blob,
  onPage: (done: number, total: number) => void,
): Promise<Blob[]> {
  const task = getDocument({
    data: new Uint8Array(await file.arrayBuffer()),
    wasmUrl: `${BASE}wasm/`,
    cMapUrl: `${BASE}cmaps/`,
    standardFontDataUrl: `${BASE}standard_fonts/`,
  })
  const doc = await task.promise
  try {
    const total = doc.numPages
    if (total > MAX_PDF_PAGES)
      throw new Error(`PDF มี ${String(total)} หน้า รองรับไม่เกิน ${String(MAX_PDF_PAGES)} หน้า`)
    const out: Blob[] = []
    onPage(0, total)
    for (let n = 1; n <= total; n++) {
      const p = await doc.getPage(n)
      const base = p.getViewport({ scale: 1 })
      const scale = Math.min(6, LONG_SIDE / Math.max(base.width, base.height))
      const viewport = p.getViewport({ scale })
      const canvas = document.createElement('canvas')
      canvas.width = Math.ceil(viewport.width)
      canvas.height = Math.ceil(viewport.height)
      await p.render({ canvas, viewport, background: 'white' }).promise
      out.push(await toBlob(canvas))
      canvas.width = 0
      p.cleanup()
      onPage(n, total)
    }
    return out
  } finally {
    await task.destroy()
  }
}
