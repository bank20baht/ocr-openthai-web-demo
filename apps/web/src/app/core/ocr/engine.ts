/**
 * OpenThai2.2-OCR-Text in the browser: a port of the model's own runtime (runtime/line_engine.py,
 * v2.2.1) onto its ONNX networks and OffscreenCanvas.
 *
 *   page -> detector (probability map -> DB boxes, unclipped) -> [sideways: quarter turn]
 *        -> [deskew, detect again]
 *        -> each line cut at height 48, background flattened -> recognizer (batched by width)
 *        -> greedy CTC decode -> [rec2 re-read of Latin look-alikes inside Thai words]
 *        -> reading order -> [floating marks put back, their line read again]
 *        -> [reads badly: upside down? turn 180, read again]
 *        -> Thai clean-up, decimal points -> line filter -> [๙ check: judge9 on each ๕] -> text
 *
 * Not ported: splitting a line at a wide blank gap, word boxes, and the options 2.2.1 ships turned off (short_pad, rescan, paragraphs,
 * 2.2.0's dewarping of phone photos, which also needs a 32 MB model the repository does not hold).
 * EXIF rotation is applied by the browser when it decodes the photo.
 */
import {
  applyAffine,
  composeAffine,
  IDENTITY,
  invertAffine,
  mapQuad,
  minAreaRect,
  quadHeight,
  quadMean,
  rectCorners,
  regionBorders,
  unclip,
  type Affine,
  type Quad,
} from './geometry'
import { fragments, lineHeight, pageSkew, readingOrder } from './layout'
import { cutLine, flatten, quadSize, toGray, turnQuad, type Gray } from './pixels'
import type { OcrLine, OcrResult, Stage } from './protocol'
import { clean, dropReason } from './filter'
import { attachMarks } from './marks'
import { decimalPoint, mixedLatin } from './thai-text'
import { NINE, nineTensor, nineWindow, onlyNines, type CharSpan } from './nine'
import {
  flipQuad,
  flipSample,
  readsBetterFlipped,
  rotationOf,
  sidewaysSample,
  sidewaysTurn,
  turnMap,
  type Rotation,
  type Turn,
} from './orient'

/** One ONNX network: a float32 tensor in, its first output back. */
export type Net = (
  data: Float32Array,
  dims: readonly number[],
) => Promise<{ data: Float32Array; dims: readonly number[] }>

export type Progress = (stage: Stage, done: number, total: number) => void

/** line_engine.DEFAULTS, with det.yml's PostProcess and the model's config.json applied. */
const CONFIG = {
  det: { limit: 1280, thresh: 0.2, boxThresh: 0.4, unclip: 1.4, minSize: 3, maxCandidates: 3000 },
  rec: {
    height: 48,
    maxWidth: 3200,
    batch: 16,
  },
  /** A line with this many Latin letters inside Thai words is read again by rec2. */
  rec2MinMixed: 1,
  deskewAbove: 2.5,
  /** Longest side a page is read at; phone photos are larger than the text needs. */
  maxSide: 4000,
} as const

const DET_MEAN = [0.485, 0.456, 0.406] as const
const DET_STD = [0.229, 0.224, 0.225] as const

type Canvas = OffscreenCanvas

function context(canvas: Canvas): OffscreenCanvasRenderingContext2D {
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error('2D canvas is not available')
  return ctx
}

const pixelsOf = (canvas: Canvas): Uint8ClampedArray =>
  context(canvas).getImageData(0, 0, canvas.width, canvas.height).data

/** The best class of one frame and its probability. */
function bestOf(probs: Float32Array, base: number, classes: number): [number, number] {
  let best = 0
  let bestP = probs[base] ?? 0
  for (let c = 1; c < classes; c++) {
    const p = probs[base + c] ?? 0
    if (p > bestP) {
      bestP = p
      best = c
    }
  }
  return [best, bestP]
}

/**
 * Greedy CTC over one sequence of softmax frames: the best class per frame, runs collapsed,
 * blanks (class 0) dropped. Confidence is the mean of each kept run's first-frame probability.
 * Each character also says which share of the crop it was read from: its run's frames t..end
 * times `stride` (input columns per frame) over the crop's `width` (line_engine._ctc_detail).
 */
export function ctcDecode(
  probs: Float32Array,
  offset: number,
  frames: number,
  classes: number,
  chars: readonly string[],
  stride = 1,
  width = frames,
): { text: string; confidence: number; chars: CharSpan[] } {
  const best = Array.from({ length: frames }, (_, f) =>
    bestOf(probs, offset + f * classes, classes),
  )
  const spans: CharSpan[] = []
  let sum = 0
  let t = 0
  while (t < frames) {
    const [id, p] = best[t] ?? [0, 0]
    let end = t + 1
    while (end < frames && best[end]?.[0] === id) end++
    if (id !== 0) {
      spans.push({
        ch: chars[id] ?? '',
        x0: Math.min(1, (t * stride) / width),
        x1: Math.min(1, (end * stride) / width),
      })
      sum += p
    }
    t = end
  }
  return {
    text: spans.map((s) => s.ch).join(''),
    confidence: spans.length === 0 ? 0 : sum / spans.length,
    chars: spans,
  }
}

/** Median colour of the page's outer rows and columns: what deskewing fills the corners with. */
function borderColour(rgba: Uint8ClampedArray, w: number, h: number): string {
  const ch: [number[], number[], number[]] = [[], [], []]
  const take = (x: number, y: number) => {
    const i = (y * w + x) * 4
    ch[0].push(rgba[i] ?? 255)
    ch[1].push(rgba[i + 1] ?? 255)
    ch[2].push(rgba[i + 2] ?? 255)
  }
  for (let x = 0; x < w; x++) {
    take(x, 0)
    take(x, h - 1)
  }
  for (let y = 0; y < h; y++) {
    take(0, y)
    take(w - 1, y)
  }
  const med = (v: number[]) => [...v].sort((a, b) => a - b)[v.length >> 1] ?? 255
  return `rgb(${String(med(ch[0]))} ${String(med(ch[1]))} ${String(med(ch[2]))})`
}

/** The page turned by -angle degrees on a canvas grown to fit, and the map onto it. */
function deskew(page: Canvas, angle: number): { canvas: Canvas; map: Affine } {
  const { width: w, height: h } = page
  const a = (-angle * Math.PI) / 180
  const c = Math.cos(a)
  const s = Math.sin(a)
  const nw = Math.round(h * Math.abs(s) + w * Math.abs(c))
  const nh = Math.round(h * Math.abs(c) + w * Math.abs(s))
  // p' = R (p - centre) + new centre
  const map: Affine = [
    c,
    -s,
    nw / 2 - (c * w) / 2 + (s * h) / 2,
    s,
    c,
    nh / 2 - (s * w) / 2 - (c * h) / 2,
  ]
  const canvas = new OffscreenCanvas(nw, nh)
  const ctx = context(canvas)
  ctx.fillStyle = borderColour(pixelsOf(page), w, h)
  ctx.fillRect(0, 0, nw, nh)
  ctx.setTransform(map[0], map[3], map[1], map[4], map[2], map[5])
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(page, 0, 0)
  return { canvas, map }
}

/** The page turned a quarter (k = +1 counter-clockwise, -1 clockwise) or a half, and the map. */
function turnPage(page: Canvas, k: Turn): { canvas: Canvas; map: Affine } {
  const { map, w, h } = turnMap(k, page.width, page.height)
  const canvas = new OffscreenCanvas(w, h)
  const ctx = context(canvas)
  ctx.setTransform(map[0], map[3], map[1], map[4], map[2], map[5])
  ctx.drawImage(page, 0, 0)
  return { canvas, map }
}

/** The detector's input: RGBA -> normalised BGR planes (mean/std apply to B, G, R in order). */
function detTensor(rgba: Uint8ClampedArray, plane: number): Float32Array {
  const x = new Float32Array(3 * plane)
  for (let k = 0; k < 3; k++) {
    const m = DET_MEAN[k] ?? 0
    const sd = DET_STD[k] ?? 1
    for (let i = 0; i < plane; i++) x[k * plane + i] = ((rgba[i * 4 + (2 - k)] ?? 0) / 255 - m) / sd
  }
  return x
}

/**
 * DB post-processing on the probability map: threshold, one rotated rectangle per region, kept
 * if its mean probability clears box_thresh, then unclipped. Corners in map pixels.
 */
export function dbBoxes(prob: Float32Array, pw: number, ph: number): Quad[] {
  const c = CONFIG.det
  const bitmap = new Uint8Array(pw * ph)
  for (let i = 0; i < bitmap.length; i++) bitmap[i] = (prob[i] ?? 0) > c.thresh ? 1 : 0
  return regionBorders(bitmap, pw, ph)
    .slice(0, c.maxCandidates)
    .flatMap((border) => {
      const rect = minAreaRect(border)
      if (Math.min(rect.w, rect.h) < c.minSize) return []
      if (quadMean(prob, pw, ph, rectCorners(rect)) < c.boxThresh) return []
      const big = unclip(rect, c.unclip)
      if (!big || Math.min(big.w, big.h) < c.minSize + 2) return []
      return [rectCorners(big)]
    })
}

/** chars: where each character was read along the crop; null when read turned (no positions). */
type Read = { text: string; confidence: number; chars: CharSpan[] | null }
/** turned: read from a tall box turned sideways (not a candidate for rec2). */
export type BoxRead = Read & { turned: boolean }

const noProgress: Progress = () => undefined

export class LineOcr {
  constructor(
    private readonly det: Net,
    private readonly rec: Net,
    /** CTC classes: blank, the dictionary, then the space PaddleOCR appends. */
    private readonly chars: readonly string[],
    /** The second recognizer, trained with loopless Thai fonts too; null = off. */
    private readonly rec2: Net | null = null,
    /** The ๙ classifier of 2.2.1 (judge9.onnx); null = off, 2.2.0's output. */
    private readonly judge9: Net | null = null,
  ) {}

  static charset(dict: string): string[] {
    return ['', ...dict.split('\n').filter((c) => c !== ''), ' ']
  }

  // -- detection -------------------------------------------------------------
  async detect(page: Canvas): Promise<Quad[]> {
    const { width: w0, height: h0 } = page
    // A white border so text touching the edge still closes; then the long side to the
    // detector's working size, both ways, in multiples of 32.
    const pad = Math.max(8, Math.trunc(0.05 * Math.min(w0, h0)))
    const w = w0 + 2 * pad
    const h = h0 + 2 * pad
    const s = Math.min(CONFIG.det.limit / Math.max(w, h), 4)
    const rw = Math.max(32, Math.round((w * s) / 32) * 32)
    const rh = Math.max(32, Math.round((h * s) / 32) * 32)
    const canvas = new OffscreenCanvas(rw, rh)
    const ctx = context(canvas)
    ctx.fillStyle = 'white'
    ctx.fillRect(0, 0, rw, rh)
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(page, (pad * rw) / w, (pad * rh) / h, (w0 * rw) / w, (h0 * rh) / h)
    const out = await this.det(detTensor(pixelsOf(canvas), rw * rh), [1, 3, rh, rw])
    const pw = out.dims[3] ?? rw
    const ph = out.dims[2] ?? rh
    const toPage = (v: number, scale: number, max: number) =>
      Math.min(Math.max(v * scale - pad, 0), max - 1)
    return dbBoxes(out.data, pw, ph).flatMap((q) => {
      const box = mapQuad(q, ([px, py]) => [toPage(px, w / pw, w0), toPage(py, h / ph, h0)])
      const xs = box.map((p) => p[0])
      const ys = box.map((p) => p[1])
      const big = Math.max(...xs) - Math.min(...xs) >= 2 && Math.max(...ys) - Math.min(...ys) >= 2
      return big ? [box] : []
    })
  }

  // -- recognition -----------------------------------------------------------
  /** Read every crop, batched by width. */
  async recognize(crops: Gray[], progress: Progress, net: Net = this.rec): Promise<Read[]> {
    const c = CONFIG.rec
    const H = c.height
    const out: Read[] = crops.map(() => ({ text: '', confidence: 0, chars: [] }))
    const order = crops
      .map((_, i) => i)
      .sort((a, b) => (crops[a]?.width ?? 0) - (crops[b]?.width ?? 0))
    for (let b = 0; b < order.length; b += c.batch) {
      const idx = order.slice(b, b + c.batch)
      const W = Math.min(c.maxWidth, Math.max(16, ...idx.map((i) => crops[i]?.width ?? 0)))
      const plane = H * W
      // 0 is mid-grey after normalising: the padding right of a short line.
      const x = new Float32Array(idx.length * 3 * plane)
      idx.forEach((i, n) => {
        const crop = crops[i]
        if (!crop) return
        const rw = Math.min(W, crop.width)
        for (let y = 0; y < H; y++) {
          for (let px = 0; px < rw; px++) {
            const v = ((crop.data[y * crop.width + px] ?? 0) / 255 - 0.5) / 0.5
            for (let k = 0; k < 3; k++) x[(n * 3 + k) * plane + y * W + px] = v
          }
        }
      })
      const res = await net(x, [idx.length, 3, H, W])
      const frames = res.dims[1] ?? 0
      const classes = res.dims[2] ?? 0
      idx.forEach((i, n) => {
        const width = Math.max(1, Math.min(W, crops[i]?.width ?? 0))
        out[i] = ctcDecode(
          res.data,
          n * frames * classes,
          frames,
          classes,
          this.chars,
          W / frames,
          width,
        )
      })
      progress('recognize', Math.min(b + c.batch, order.length), order.length)
    }
    return out
  }

  /**
   * Recognise every box. A box taller than wide is either a vertical run of text or one tall
   * character, so it is also read turned both ways and the most confident reading kept. A line
   * with Latin letters inside Thai words (a loopless face: บ read as U, ร as S) is read again by
   * rec2, whose reading is kept if it has fewer of them.
   */
  async readBoxes(gray: Gray, boxes: readonly Quad[], progress: Progress): Promise<BoxRead[]> {
    const tall = boxes.flatMap((b, i) => {
      const { w, h } = quadSize(b)
      return h >= 1.5 * w ? [{ i, b }] : []
    })
    const quads = [
      ...boxes,
      ...tall.map((t) => turnQuad(t.b, 1)),
      ...tall.map((t) => turnQuad(t.b, -1)),
    ]
    const crops = this.cuts(gray, quads)
    const res = await this.recognize(crops, progress)
    const out: BoxRead[] = res.slice(0, boxes.length).map((r) => ({ ...r, turned: false }))
    tall.forEach(({ i: n }, j) => {
      for (const alt of [res[boxes.length + j], res[boxes.length + tall.length + j]]) {
        const cur = out[n]
        // read turned: no positions along the box
        if (alt && cur && alt.confidence > cur.confidence)
          out[n] = { ...alt, chars: null, turned: true }
      }
    })
    if (this.rec2) {
      const sus = out.flatMap((r, n) =>
        !r.turned && mixedLatin(r.text) >= CONFIG.rec2MinMixed ? [n] : [],
      )
      const alts =
        sus.length > 0
          ? await this.recognize(
              sus.flatMap((n) => crops.slice(n, n + 1)),
              noProgress,
              this.rec2,
            )
          : []
      sus.forEach((n, k) => {
        const alt = alts[k]
        const cur = out[n]
        if (alt && cur && mixedLatin(alt.text) < mixedLatin(cur.text))
          out[n] = { ...alt, turned: false }
      })
    }
    return out
  }

  /**
   * The ๙ check (2.2.1, LineOCR._nine_pass): each ๕ of a kept, horizontal line whose characters
   * are known goes to judge9 as a window of the line around where it was read; from the threshold
   * up it becomes ๙. Returns {index: (raw text, characters)} for the lines with one changed.
   */
  async ninePass(
    gray: Gray,
    boxes: readonly Quad[],
    reads: readonly BoxRead[],
    frag: ReadonlySet<number>,
  ): Promise<Map<number, { raw: string; chars: CharSpan[] }>> {
    const out = new Map<number, { raw: string; chars: CharSpan[] }>()
    if (!this.judge9) return out
    const at: [number, number][] = []
    const windows: Gray[] = []
    reads.forEach((r, i) => {
      const box = boxes[i]
      const ch = r.chars
      if (frag.has(i) || !box || !r.text.includes('๕') || !ch || ch.length === 0) return
      if (ch.map((c) => c.ch).join('') !== r.text) return
      const { w, h } = quadSize(box)
      if (h >= 1.5 * w) return // a vertical run: read turned, its places are not these
      const line = cutLine(gray, box, h, w)
      ch.forEach((c, k) => {
        if (c.ch !== '๕') return
        at.push([i, k])
        windows.push(nineWindow(line, c.x0, c.x1))
      })
    })
    for (let b = 0; b < at.length; b += NINE.batch) {
      const part = windows.slice(b, b + NINE.batch)
      const res = await this.judge9(nineTensor(part), [part.length, 1, NINE.height, NINE.width])
      at.slice(b, b + NINE.batch).forEach(([i, k], n) => {
        if ((res.data[n] ?? 0) < NINE.threshold) return
        const ch = [...(out.get(i)?.chars ?? reads[i]?.chars ?? [])]
        const c = ch[k]
        if (!c) return
        ch[k] = { ...c, ch: '๙' }
        out.set(i, { raw: ch.map((x) => x.ch).join(''), chars: ch })
      })
    }
    return out
  }

  // -- orientation -----------------------------------------------------------
  /** Line crops as the recognizer reads them: cut at its height, background flattened. */
  private cuts(gray: Gray, quads: readonly Quad[]): Gray[] {
    const { height, maxWidth } = CONFIG.rec
    return quads.map((q) => flatten(cutLine(gray, q, height, maxWidth)))
  }

  /** The turn that stands a sideways page upright, or 0 (LineOCR._sideways). */
  async sideways(page: Canvas, boxes: readonly Quad[]): Promise<Turn | 0> {
    const vert = sidewaysSample(boxes)
    if (vert.length === 0) return 0
    const gray = toGray(pixelsOf(page), page.width, page.height)
    const ccw = vert.map((q) => turnQuad(q, 1))
    const cw = vert.map((q) => turnQuad(q, -1))
    const res = await this.recognize(this.cuts(gray, [...ccw, ...cw]), noProgress)
    const conf = res.map((r) => r.confidence)
    return sidewaysTurn(conf.slice(0, vert.length), conf.slice(vert.length))
  }

  /** Whether a page that reads badly reads clearly better upside down (LineOCR._upside_down). */
  async upsideDown(
    gray: Gray,
    boxes: readonly Quad[],
    reads: readonly BoxRead[],
  ): Promise<boolean> {
    const idx = flipSample(boxes, reads)
    if (idx.length === 0) return false
    const quads = idx.flatMap((i) => {
      const b = boxes[i]
      return b ? [flipQuad(b)] : []
    })
    const flipped = await this.recognize(this.cuts(gray, quads), noProgress)
    return readsBetterFlipped(
      idx.map((i) => reads[i]?.confidence ?? 0),
      flipped.map((r) => r.confidence),
    )
  }

  // -- page ------------------------------------------------------------------
  async read(image: ImageBitmap, progress: Progress): Promise<OcrResult> {
    const scale = Math.min(1, CONFIG.maxSide / Math.max(image.width, image.height))
    let page = new OffscreenCanvas(
      Math.max(1, Math.round(image.width * scale)),
      Math.max(1, Math.round(image.height * scale)),
    )
    const ctx = context(page)
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(image, 0, 0, page.width, page.height)

    const t0 = performance.now()
    progress('detect', 0, 1)
    let boxes = await this.detect(page)
    {
      const { width: w, height: h } = page
      if (boxes.length === 0 && h <= 200 && w >= 1.5 * h) {
        // A small line-shaped image with nothing found: read it whole as one line.
        boxes = [
          [
            [0, 0],
            [w - 1, 0],
            [w - 1, h - 1],
            [0, h - 1],
          ],
        ]
      }
    }
    /** The original image (scaled) -> the page being read. */
    let toPage: Affine = IDENTITY
    const turn = (k: Turn) => {
      const turned = turnPage(page, k)
      page = turned.canvas
      toPage = composeAffine(turned.map, toPage)
    }
    const k = await this.sideways(page, boxes)
    let rotation: Rotation = 0
    if (k !== 0) {
      turn(k)
      rotation = rotationOf(k)
      boxes = await this.detect(page)
    }
    const skew = pageSkew(boxes)
    const straightened = Math.abs(skew) >= CONFIG.deskewAbove
    if (straightened) {
      const turned = deskew(page, skew)
      page = turned.canvas
      toPage = composeAffine(turned.map, toPage)
      boxes = await this.detect(page)
    }
    progress('detect', 1, 1)
    const t1 = performance.now()

    let gray = toGray(pixelsOf(page), page.width, page.height)
    let reads = await this.readBoxes(gray, boxes, progress)
    if (rotation === 0 && (await this.upsideDown(gray, boxes, reads))) {
      turn(2)
      rotation = rotationOf(2)
      progress('detect', 0, 1)
      boxes = await this.detect(page)
      progress('detect', 1, 1)
      gray = toGray(pixelsOf(page), page.width, page.height)
      reads = await this.readBoxes(gray, boxes, progress)
    }

    const raw = reads.map((r) => r.text)
    const rows = readingOrder(boxes, pageSkew(boxes), raw)
    const frag = fragments(boxes, raw)
    const absorbed = await attachMarks(boxes, reads, frag, page, (grown) =>
      this.readBoxes(gray, grown, noProgress),
    )
    for (const j of absorbed) frag.add(j)
    const nine = await this.ninePass(gray, boxes, reads, frag)
    const t2 = performance.now()
    const hmed = boxes.length > 0 ? lineHeight(boxes) : 1
    const back = invertAffine(toPage)
    const toImage = (q: Quad) =>
      q.map((p) => {
        const [x, y] = applyAffine(back, p)
        return [Math.round((x / scale) * 10) / 10, Math.round((y / scale) * 10) / 10] as const
      })
    const lines: OcrLine[] = []
    const rowTexts: string[] = []
    let dropped = 0
    rows.forEach((row, ri) => {
      const parts: string[] = []
      for (const i of row) {
        if (frag.has(i)) continue
        const r = reads[i]
        const box = boxes[i]
        if (!r || !box) continue
        let text = decimalPoint(clean(r.text))
        if (dropReason(text, r.confidence, quadHeight(box) / hmed) !== null) {
          dropped++
          continue
        }
        // the ๙ check last, so a changed digit cannot sway any other decision
        const nined = nine.get(i)
        if (nined) {
          const next = decimalPoint(clean(nined.raw))
          if (onlyNines(text, next)) text = next
        }
        parts.push(text)
        lines.push({
          text,
          confidence: Math.round(r.confidence * 10_000) / 10_000,
          row: ri,
          box: toImage(box),
        })
      }
      if (parts.length > 0) rowTexts.push(parts.join(' '))
    })
    return {
      text: rowTexts.join('\n'),
      lines,
      dropped,
      deskew: straightened ? Math.round(skew * 100) / 100 : 0,
      rotation,
      width: image.width,
      height: image.height,
      timing: {
        detMs: Math.round(t1 - t0),
        recMs: Math.round(t2 - t1),
        lines: boxes.length,
      },
    }
  }
}
