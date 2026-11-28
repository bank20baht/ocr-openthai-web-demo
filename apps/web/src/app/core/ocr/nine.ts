/**
 * The ๙ check of 2.2.1 (line_engine._nine_window, _only_nines, LineOCR._nine_pass): typewriters
 * and old letterpress draw ๙ with a long tail bent over to the right, and the recognizer reads
 * it as ๕. After every other step a small classifier (judge9.onnx) looks at each character read
 * as ๕ in a kept line and turns it into ๙ from the threshold up. It can change nothing else.
 */
import type { Gray } from './pixels'

/** One character of a reading: what was read, and the share of the crop's width it came from. */
export type CharSpan = { readonly ch: string; readonly x0: number; readonly x1: number }

export const NINE = { threshold: 0.95, batch: 64, height: 48, width: 80 } as const

/** Python's round(): halves go to the even neighbour. */
export function roundHalfEven(v: number): number {
  const f = Math.floor(v)
  const d = v - f
  if (d > 0.5) return f + 1
  if (d < 0.5) return f
  return f % 2 === 0 ? f : f + 1
}

const at = (g: Gray, x: number, y: number): number => g.data[y * g.width + x] ?? 0

/** cv2's resize coefficients are 11-bit fixed point for 8-bit images. */
const COEF = 2048

/** Source index and fixed-point weights of one output cell along one axis (cv2 resize setup). */
function linearAxis(d: number, s: number, n: number): [number, number, number, number] {
  let f = (d + 0.5) * s - 0.5
  let i = Math.floor(f)
  f -= i
  if (i < 0) {
    f = 0
    i = 0
  }
  if (i >= n - 1) {
    f = 0
    i = n - 1
  }
  const w1 = Math.round(f * COEF)
  return [i, Math.min(i + 1, n - 1), COEF - w1, w1]
}

/** cv2.INTER_LINEAR on 8 bits: half-pixel centres, edges replicated, fixed-point weights. */
function resizeLinear(src: Gray, width: number, height: number): Gray {
  const data = new Uint8Array(width * height)
  const xs = Array.from({ length: width }, (_, x) => linearAxis(x, src.width / width, src.width))
  for (let y = 0; y < height; y++) {
    const [y0, y1, b0, b1] = linearAxis(y, src.height / height, src.height)
    for (let x = 0; x < width; x++) {
      const [x0, x1, a0, a1] = xs[x] ?? [0, 0, COEF, 0]
      const top = at(src, x0, y0) * a0 + at(src, x1, y0) * a1
      const bot = at(src, x0, y1) * a0 + at(src, x1, y1) * a1
      // cv2's scalar rounding; its vectorised pass can land one grey level off on some pixels
      data[y * width + x] = Math.min(255, (top * b0 + bot * b1 + (1 << 21)) >> 22)
    }
  }
  return { width, height, data }
}

/** Weights of each source index over one destination cell of a box filter (cv2.INTER_AREA). */
function areaWeights(n: number, m: number): { i: number; w: number }[][] {
  const s = n / m
  return Array.from({ length: m }, (_, d) => {
    const a = d * s
    const b = Math.min(n, (d + 1) * s)
    const out: { i: number; w: number }[] = []
    for (let i = Math.floor(a); i < Math.ceil(b); i++) {
      const w = Math.min(b, i + 1) - Math.max(a, i)
      if (w > 1e-9) out.push({ i, w: w / s })
    }
    return out
  })
}

/** cv2.INTER_AREA on a shrink: each pixel is the area-weighted mean of what it covers. */
function resizeArea(src: Gray, width: number, height: number): Gray {
  const wx = areaWeights(src.width, width)
  const wy = areaWeights(src.height, height)
  const data = new Uint8Array(width * height)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let sum = 0
      for (const r of wy[y] ?? []) for (const c of wx[x] ?? []) sum += at(src, c.i, r.i) * r.w * c.w
      data[y * width + x] = Math.round(sum)
    }
  }
  return { width, height, data }
}

/**
 * The 48x80 grey window of a line image centred on the character read from x0..x1 (shares of
 * the line's width): a square-ish span of twice the line height, edges replicated, scaled to
 * 96x48 and its middle 80 columns kept (line_engine._nine_window).
 */
export function nineWindow(line: Gray, x0: number, x1: number): Gray {
  const { width: w, height: h } = line
  const cx = ((x0 + x1) / 2) * w
  const half = (2.0 * h) / 2
  const a = roundHalfEven(cx - half)
  const b = roundHalfEven(cx + half)
  // columns a..b of the line, the ones outside it replicating the edge column
  const span = Math.max(1, b - a)
  const lo = Math.max(0, a)
  const hi = Math.min(w, b)
  const cols = hi > lo ? span : Math.max(1, hi - lo)
  const win = new Uint8Array(cols * h)
  for (let x = 0; x < cols; x++) {
    const sx = Math.min(Math.max(a + x, lo), Math.max(lo, hi - 1))
    for (let y = 0; y < h; y++) win[y * cols + x] = at(line, sx, y)
  }
  const src: Gray = { width: cols, height: h, data: win }
  const big = h > 48 ? resizeArea(src, 96, 48) : resizeLinear(src, 96, 48)
  const out = new Uint8Array(NINE.width * NINE.height)
  for (let y = 0; y < NINE.height; y++) {
    for (let x = 0; x < NINE.width; x++) out[y * NINE.width + x] = at(big, x + 8, y)
  }
  return { width: NINE.width, height: NINE.height, data: out }
}

/** Whether `next` differs from `prev` only by ๕ turned into ๙ (line_engine._only_nines). */
export function onlyNines(prev: string, next: string): boolean {
  const a = Array.from(prev) // code points, as Python counts them
  const b = Array.from(next)
  return a.length === b.length && a.every((x, i) => x === b[i] || (x === '๕' && b[i] === '๙'))
}

/** The judge's input: windows stacked as [N, 1, 48, 80], grey scaled to -1..1. */
export function nineTensor(windows: readonly Gray[]): Float32Array {
  const plane = NINE.width * NINE.height
  const x = new Float32Array(windows.length * plane)
  windows.forEach((g, n) => {
    for (let i = 0; i < plane; i++) x[n * plane + i] = (g.data[i] ?? 0) / 127.5 - 1
  })
  return x
}
