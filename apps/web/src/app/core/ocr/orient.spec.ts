import { applyAffine, composeAffine, invertAffine, type Quad } from './geometry'
import {
  flipQuad,
  flipSample,
  readsBetterFlipped,
  rotationOf,
  sidewaysSample,
  sidewaysTurn,
  turnMap,
  vertical,
} from './orient'

/** An axis-aligned box w wide and h tall at (x, y): top-left, top-right, bottom-right, bottom-left. */
const box = (x: number, y: number, w: number, h: number): Quad => [
  [x, y],
  [x + w, y],
  [x + w, y + h],
  [x, y + h],
]

describe('vertical', () => {
  it('tells tall, wide and squarish boxes apart', () => {
    expect(vertical(box(0, 0, 10, 40))).toBe(1)
    expect(vertical(box(0, 0, 40, 10))).toBe(-1)
    expect(vertical(box(0, 0, 15, 20))).toBe(0)
  })
})

describe('sidewaysSample', () => {
  it('is empty for an upright page', () => {
    expect(sidewaysSample([box(0, 0, 200, 20), box(0, 30, 180, 20), box(0, 60, 10, 50)])).toEqual(
      [],
    )
  })

  it('needs three vertical lines, and more than the horizontal ones', () => {
    const tall = [box(0, 0, 20, 200), box(30, 0, 20, 100)]
    expect(sidewaysSample(tall)).toEqual([])
    expect(
      sidewaysSample([...tall, box(60, 0, 20, 90), ...[0, 1, 2].map(() => box(0, 0, 90, 9))]),
    ).toEqual([])
  })

  it('keeps the longest vertical lines first, up to the sample size', () => {
    const lines = [box(0, 0, 20, 100), box(30, 0, 20, 300), box(60, 0, 20, 200), box(90, 0, 20, 50)]
    const got = sidewaysSample(lines, 3)
    expect(got.map((q) => q[3][1])).toEqual([300, 200, 100])
  })
})

describe('sidewaysTurn', () => {
  it('turns the way the lines read with more confidence', () => {
    expect(sidewaysTurn([0.9, 0.95], [0.4, 0.5])).toBe(1)
    expect(sidewaysTurn([0.4, 0.5], [0.9, 0.95])).toBe(-1)
  })
})

describe('flipSample', () => {
  const wide = [0, 1, 2, 3].map((i) => box(0, i * 30, 100 + i * 10, 20))
  const reads = (conf: number) => wide.map(() => ({ text: 'ข้อความ', confidence: conf }))

  it('leaves a page that reads well alone', () => {
    expect(flipSample(wide, reads(0.95))).toEqual([])
  })

  it('takes the longest horizontal lines of a page that reads badly', () => {
    expect(flipSample(wide, reads(0.5), 3)).toEqual([3, 2, 1])
  })

  it('ignores single-character readings and needs three of them', () => {
    expect(
      flipSample(
        wide,
        wide.map(() => ({ text: 'ก', confidence: 0.1 })),
      ),
    ).toEqual([])
  })
})

describe('readsBetterFlipped', () => {
  it('needs the margin', () => {
    expect(readsBetterFlipped([0.5, 0.5], [0.6, 0.6])).toBe(false)
    expect(readsBetterFlipped([0.5, 0.5], [0.9, 0.9])).toBe(true)
  })
})

describe('turnMap', () => {
  // a 40 x 10 page: its top-left corner goes where np.rot90 puts it
  it('turns counter-clockwise: top-left -> bottom-left, page 10 x 40', () => {
    const t = turnMap(1, 40, 10)
    expect([t.w, t.h]).toEqual([10, 40])
    expect(applyAffine(t.map, [0, 0])).toEqual([0, 40])
    expect(applyAffine(t.map, [40, 0])).toEqual([0, 0])
  })

  it('turns clockwise: top-left -> top-right', () => {
    const t = turnMap(-1, 40, 10)
    expect(applyAffine(t.map, [0, 0])).toEqual([10, 0])
    expect(applyAffine(t.map, [0, 10])).toEqual([0, 0])
  })

  it('turns half a turn, and back again', () => {
    const t = turnMap(2, 40, 10)
    expect(applyAffine(t.map, [0, 0])).toEqual([40, 10])
    const back = composeAffine(invertAffine(t.map), t.map)
    expect(applyAffine(back, [7, 3])).toEqual([7, 3])
  })

  it('reports the turn in clockwise degrees', () => {
    expect([rotationOf(-1), rotationOf(1), rotationOf(2)]).toEqual([90, 270, 180])
  })
})

describe('flipQuad', () => {
  it('starts the crop at the opposite corner', () => {
    expect(flipQuad(box(0, 0, 4, 2))).toEqual([
      [4, 2],
      [0, 2],
      [0, 0],
      [4, 0],
    ])
  })
})

describe('composeAffine', () => {
  it('applies the right-hand map first', () => {
    const shift = [1, 0, 5, 0, 1, 0] as const
    const double = [2, 0, 0, 0, 2, 0] as const
    expect(applyAffine(composeAffine(double, shift), [1, 1])).toEqual([12, 2])
  })
})
