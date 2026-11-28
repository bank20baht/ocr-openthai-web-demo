/**
 * Page orientation from the text itself, with no extra model (line_engine.LineOCR._sideways and
 * _upside_down, config "ori"). A page whose lines mostly run vertically is turned a quarter, in
 * whichever direction its longest lines read with more confidence. A page that reads badly is
 * tried upside down on its longest lines, and turned 180 degrees if that reads clearly better.
 */
import { dist, type Affine, type Quad } from './geometry'

const ORI = { sample: 8, flipBelow: 0.8, flipMargin: 0.15 } as const

/** A quarter turn as np.rot90 counts it: +1 counter-clockwise, -1 clockwise, 2 half a turn. */
export type Turn = 1 | -1 | 2

/** Degrees the page was turned clockwise to stand upright. */
export type Rotation = 0 | 90 | 180 | 270

export const rotationOf = (k: Turn): Rotation => (k === -1 ? 90 : k === 1 ? 270 : 180)

/**
 * +1 for a box at least `ratio` times taller than wide, -1 for one that much wider than tall,
 * 0 otherwise (line_engine._vertical).
 */
export function vertical(q: Quad, ratio = 2): 1 | -1 | 0 {
  const w = dist(q[0], q[1])
  const h = dist(q[0], q[3])
  if (h >= ratio * Math.max(w, 1)) return 1
  if (w >= ratio * Math.max(h, 1)) return -1
  return 0
}

/**
 * The longest vertical lines to read both ways, or none when the page is not sideways: fewer
 * than three vertical lines, or no more of them than horizontal ones.
 */
export function sidewaysSample(boxes: readonly Quad[], sample: number = ORI.sample): Quad[] {
  const votes = boxes.map((b) => vertical(b))
  const vert = boxes.filter((_, i) => votes[i] === 1)
  const flat = votes.filter((v) => v === -1).length
  if (vert.length < 3 || vert.length <= flat) return []
  return [...vert].sort((a, b) => dist(b[0], b[3]) - dist(a[0], a[3])).slice(0, sample)
}

/** +1 (counter-clockwise) if the lines read better turned that way, -1 (clockwise) otherwise. */
export function sidewaysTurn(ccw: readonly number[], cw: readonly number[]): 1 | -1 {
  const sum = (v: readonly number[]) => v.reduce((s, x) => s + x, 0)
  return sum(ccw) > sum(cw) ? 1 : -1
}

const medianOf = (v: readonly number[]): number => {
  const s = [...v].sort((a, b) => a - b)
  const m = s.length >> 1
  return s.length % 2 ? (s[m] ?? 0) : ((s[m - 1] ?? 0) + (s[m] ?? 0)) / 2
}

/**
 * The lines to try upside down, or none: only a page that reads badly (median confidence of its
 * readings of two characters or more under flipBelow), and then its longest horizontal lines.
 */
export function flipSample(
  boxes: readonly Quad[],
  reads: readonly { readonly text: string; readonly confidence: number }[],
  sample: number = ORI.sample,
): number[] {
  const confs = reads.filter((r) => r.text.length >= 2).map((r) => r.confidence)
  if (confs.length < 3 || medianOf(confs) >= ORI.flipBelow) return []
  const idx = boxes
    .map((b, i) => ({ i, v: vertical(b), w: dist(b[0], b[1]) }))
    .filter((x) => x.v === -1)
    .sort((a, b) => b.w - a.w)
    .slice(0, sample)
    .map((x) => x.i)
  return idx.length < 3 ? [] : idx
}

/** Whether the flipped readings beat the upright ones by flipMargin on average. */
export function readsBetterFlipped(up: readonly number[], flipped: readonly number[]): boolean {
  const mean = (v: readonly number[]) => v.reduce((s, x) => s + x, 0) / Math.max(v.length, 1)
  return mean(flipped) > mean(up) + ORI.flipMargin
}

/** The quad's crop turned 180 degrees (the cut read upside down). */
export function flipQuad(q: Quad): Quad {
  const [a, b, c, d] = q
  return [c, d, a, b]
}

/**
 * The map from a w x h page onto the same page turned by k (pixel-edge coordinates, as the
 * canvas and cutLine use them), and the turned page's size.
 */
export function turnMap(k: Turn, w: number, h: number): { map: Affine; w: number; h: number } {
  if (k === 1) return { map: [0, 1, 0, -1, 0, w], w: h, h: w } // counter-clockwise
  if (k === -1) return { map: [0, -1, h, 1, 0, 0], w: h, h: w } // clockwise
  return { map: [-1, 0, w, 0, -1, h], w, h }
}
