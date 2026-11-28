/**
 * A searchable PDF: each page's image, with every line it read drawn over its box as invisible
 * text, so the PDF can be searched and its text selected and copied. Thai needs a font with Thai
 * glyphs: Sarabun (SIL OFL, served from /fonts/) is embedded whole. Each character is written as
 * the font's own glyph for it, without shaping: shaping swaps in mark variants and splits ำ into
 * two glyphs, which have no character of their own, and the copied text would come out wrong.
 * The text is invisible, so how it would look does not matter. Loaded on first use.
 */
import fontkit from '@pdf-lib/fontkit'
import {
  beginText,
  endText,
  popGraphicsState,
  pushGraphicsState,
  rotateAndSkewTextRadiansAndTranslate,
  setCharacterSqueeze,
  setFontAndSize,
  setTextRenderingMode,
  showText,
  PDFDocument,
  PDFHexString,
  TextRenderingMode,
  type PDFName,
  type PDFPage,
} from 'pdf-lib'
import { dist, type Quad } from '../ocr/geometry'
import type { OcrLine } from '../ocr/protocol'
import { bitmapOf } from '../image/decode'
import { MODEL_NAME } from './document'

export type PdfPage = { readonly blob: Blob; readonly lines: readonly OcrLine[] }

const FONT_URL = new URL('fonts/Sarabun-Regular.ttf', document.baseURI).href
/** A page's long side in points: A4's. */
const LONG_SIDE_PT = 842
/** Images are stored at most this many pixels on their long side. */
const MAX_IMAGE_SIDE = 3000
/** The font size as a share of the box height: Thai lines carry marks above and below. */
const SIZE_OF_BOX = 0.62
/** The baseline above the box's bottom edge, as a share of its height. */
const BASELINE = 0.24

/** The page as a JPEG, EXIF rotation applied (the image the boxes were read on). */
async function pageJpeg(blob: Blob): Promise<{ bytes: ArrayBuffer; w: number; h: number }> {
  const bitmap = await bitmapOf(blob)
  try {
    const s = Math.min(1, MAX_IMAGE_SIDE / Math.max(bitmap.width, bitmap.height))
    const canvas = new OffscreenCanvas(
      Math.max(1, Math.round(bitmap.width * s)),
      Math.max(1, Math.round(bitmap.height * s)),
    )
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('2D canvas is not available')
    ctx.fillStyle = 'white'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    const jpeg = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.85 })
    return { bytes: await jpeg.arrayBuffer(), w: bitmap.width, h: bitmap.height }
  } finally {
    bitmap.close()
  }
}

/**
 * Where a line's text goes on the page: its baseline origin, angle, size and squeeze, so the
 * invisible text covers the box it was read from. `s` maps image pixels to points, `H` is the
 * page's height in points (PDF y runs upwards).
 */
export function textPlacement(
  box: Quad,
  s: number,
  H: number,
  advance: (size: number) => number,
): { x: number; y: number; angle: number; size: number; squeeze: number } | null {
  const [tl, tr, , bl] = box
  const w = dist(tl, tr) * s
  const h = dist(tl, bl) * s
  if (w < 1 || h < 1) return null
  const size = h * SIZE_OF_BOX
  const ox = bl[0] + (tl[0] - bl[0]) * BASELINE
  const oy = bl[1] + (tl[1] - bl[1]) * BASELINE
  const angle = Math.atan2(-(tr[1] - tl[1]), tr[0] - tl[0])
  const width = advance(size)
  return {
    x: ox * s,
    y: H - oy * s,
    angle,
    size,
    squeeze: width > 0 ? Math.min(1000, Math.max(1, (100 * w) / width)) : 100,
  }
}

/** Text as the font's glyph ids (Identity-H), one per character, and its width at a size. */
type Glyphs = {
  readonly encode: (text: string) => PDFHexString
  readonly width: (text: string, size: number) => number
}

function glyphsOf(bytes: Uint8Array): Glyphs {
  const font = fontkit.create(bytes)
  const glyphs = (text: string) =>
    Array.from(text, (ch) => font.glyphForCodePoint(ch.codePointAt(0) ?? 0))
  return {
    encode: (text) =>
      PDFHexString.of(
        glyphs(text)
          .map((g) => g.id.toString(16).padStart(4, '0'))
          .join(''),
      ),
    width: (text, size) =>
      (glyphs(text).reduce((sum, g) => sum + g.advanceWidth, 0) * size) / font.unitsPerEm,
  }
}

function drawLine(page: PDFPage, glyphs: Glyphs, key: PDFName, line: OcrLine, s: number): void {
  const text = line.text.trim()
  if (!text) return
  const at = textPlacement(line.box as Quad, s, page.getHeight(), (size) =>
    glyphs.width(text, size),
  )
  if (!at) return
  page.pushOperators(
    pushGraphicsState(),
    beginText(),
    setFontAndSize(key, at.size),
    setTextRenderingMode(TextRenderingMode.Invisible),
    setCharacterSqueeze(at.squeeze),
    rotateAndSkewTextRadiansAndTranslate(at.angle, 0, 0, at.x, at.y),
    showText(glyphs.encode(text)),
    endText(),
    popGraphicsState(),
  )
}

export async function searchablePdf(
  pages: readonly PdfPage[],
  title: string,
  onPage: (done: number, total: number) => void = () => undefined,
): Promise<Blob> {
  const doc = await PDFDocument.create()
  doc.registerFontkit(fontkit)
  doc.setTitle(title)
  doc.setCreator(`${MODEL_NAME} (in the browser)`)
  const res = await fetch(FONT_URL)
  if (!res.ok) throw new Error(`โหลดฟอนต์ไม่สำเร็จ (HTTP ${String(res.status)})`)
  const fontBytes = new Uint8Array(await res.arrayBuffer())
  const font = await doc.embedFont(fontBytes, { subset: false })
  const glyphs = glyphsOf(fontBytes)
  for (const [n, p] of pages.entries()) {
    const img = await pageJpeg(p.blob)
    const s = LONG_SIDE_PT / Math.max(img.w, img.h)
    const page = doc.addPage([img.w * s, img.h * s])
    page.drawImage(await doc.embedJpg(img.bytes), {
      x: 0,
      y: 0,
      width: page.getWidth(),
      height: page.getHeight(),
    })
    const key = page.node.newFontDictionary(font.name, font.ref)
    for (const line of p.lines) drawLine(page, glyphs, key, line, s)
    onPage(n + 1, pages.length)
  }
  const bytes = await doc.save()
  return new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'application/pdf' })
}
