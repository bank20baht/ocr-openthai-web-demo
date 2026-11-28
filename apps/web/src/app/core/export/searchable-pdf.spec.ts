import type { Quad } from '../ocr/geometry'
import { textPlacement } from './searchable-pdf'

describe('textPlacement', () => {
  const box: Quad = [
    [10, 100],
    [210, 100],
    [210, 150],
    [10, 150],
  ]

  it('puts a level line on its box, PDF y running upwards, squeezed to the box width', () => {
    // 1 px = 1 pt, page 1000 pt tall; the font is 0.5 pt wide per pt of size
    const at = textPlacement(box, 1, 1000, (size) => size * 0.5 * 10)
    expect(at).not.toBeNull()
    expect(at?.angle).toBeCloseTo(0, 9)
    expect(at?.x).toBeCloseTo(10, 6)
    expect(at?.y).toBeCloseTo(1000 - (150 - 50 * 0.24), 6)
    expect(at?.size).toBeCloseTo(50 * 0.62, 6)
    // 200 pt of box over 10 * 0.5 * 31 = 155 pt of text
    expect(at?.squeeze).toBeCloseTo((100 * 200) / 155, 6)
  })

  it('follows a box that leans', () => {
    const leaning: Quad = [
      [0, 100],
      [100, 0],
      [110, 10],
      [10, 110],
    ]
    expect(textPlacement(leaning, 1, 500, () => 100)?.angle).toBeCloseTo(Math.PI / 4, 9)
  })

  it('skips a box with no size', () => {
    const flat: Quad = [
      [0, 0],
      [0, 0],
      [0, 0],
      [0, 0],
    ]
    expect(textPlacement(flat, 1, 100, () => 1)).toBeNull()
  })
})
