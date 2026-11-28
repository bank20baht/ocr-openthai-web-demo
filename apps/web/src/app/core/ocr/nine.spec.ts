import type { Gray } from './pixels'
import { nineTensor, nineWindow, onlyNines, roundHalfEven } from './nine'

/** A line whose pixel at (x, y) is (7x + 3y) mod 256, so every column and row is different. */
function ramp(h: number, w: number): Gray {
  const data = new Uint8Array(w * h)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data[y * w + x] = (x * 7 + y * 3) % 256
  return { width: w, height: h, data }
}

const sum = (g: Gray) => g.data.reduce((s, v) => s + v, 0)
const px = (g: Gray, y: number, x: number) => g.data[y * g.width + x]

// Expected values from the model's own runtime (OpenThai2.2 v2.2.1 runtime/line_engine.py,
// _nine_window, OpenCV 5.1) on the same ramps.
describe('nineWindow', () => {
  it('a line under 48 rows, scaled up: the 80 middle columns of twice its height', () => {
    const win = nineWindow(ramp(24, 200), 0.5, 0.55)
    expect([win.width, win.height]).toEqual([80, 48])
    expect(sum(win)).toBe(489880)
    expect([px(win, 0, 0), px(win, 10, 5), px(win, 47, 79), px(win, 24, 40)]).toEqual([
      81, 113, 171, 65,
    ])
  })

  it('a line over 48 rows near its left edge: the edge column repeated, averaged down', () => {
    const win = nineWindow(ramp(60, 300), 0.02, 0.06)
    expect(sum(win)).toBe(441160)
    expect([px(win, 0, 0), px(win, 10, 5), px(win, 47, 79), px(win, 24, 40)]).toEqual([
      1, 38, 90, 176,
    ])
  })

  it('near the right edge: within one grey level of OpenCV (its vectorised rounding)', () => {
    const win = nineWindow(ramp(40, 90), 0.9, 0.97)
    expect(Math.abs(sum(win) - 561539)).toBeLessThan(0.0002 * 561539)
    const want = [98, 152, 228, 135]
    ;[px(win, 0, 0), px(win, 10, 5), px(win, 47, 79), px(win, 24, 40)].forEach((v, k) => {
      expect(Math.abs((v ?? 0) - (want[k] ?? 0))).toBeLessThanOrEqual(1)
    })
  })
})

describe('roundHalfEven', () => {
  it("rounds like Python's round()", () => {
    expect([0.5, 1.5, 2.5, 3.5, 2.4, 2.6].map(roundHalfEven)).toEqual([0, 2, 2, 4, 2, 3])
  })
})

describe('onlyNines', () => {
  // the same pairs through line_engine._only_nines: True, False, False, False
  it('takes ๕ turned into ๙ and nothing else', () => {
    expect(onlyNines('๕๕1', '๙๕1')).toBe(true)
    expect(onlyNines('๕', '๘')).toBe(false)
    expect(onlyNines('๕๕', '๙')).toBe(false)
    expect(onlyNines('๙', '๕')).toBe(false)
  })
})

describe('nineTensor', () => {
  it('stacks the windows as grey scaled to -1..1', () => {
    const data = new Uint8Array(80 * 48)
    data[0] = 255
    const x = nineTensor([
      { width: 80, height: 48, data },
      { width: 80, height: 48, data },
    ])
    expect(x).toHaveLength(2 * 80 * 48)
    expect(x[0]).toBe(1)
    expect(x[1]).toBe(-1)
    expect(x[80 * 48]).toBe(1)
  })
})
