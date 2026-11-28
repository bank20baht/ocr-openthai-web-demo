import type { OcrResult } from '../ocr/protocol'
import { documentJson, documentText, type ReadPage } from './document'

const result = (text: string): OcrResult => ({
  text,
  lines: [
    {
      text,
      confidence: 0.95,
      row: 0,
      box: [
        [0, 0],
        [10, 0],
        [10, 5],
        [0, 5],
      ],
    },
  ],
  dropped: 0,
  deskew: 0,
  rotation: 0,
  width: 10,
  height: 5,
  timing: { detMs: 1, recMs: 1, lines: 1 },
})

const page = (name: string, text: string, edit: string | null = null): ReadPage => ({
  name,
  result: result(text),
  edit,
  region: null,
})

describe('documentText', () => {
  it('is the page text alone for one page', () => {
    expect(documentText([page('a.jpg', 'หน้า ๑')], 'arabic')).toBe('หน้า 1')
  })

  it('names each page when there are several, and prefers the user edit', () => {
    expect(documentText([page('a', 'หนึ่ง'), page('b', 'สอง', 'สอง (แก้)')], 'keep')).toBe(
      '--- 1/2 · a ---\nหนึ่ง\n\n--- 2/2 · b ---\nสอง (แก้)',
    )
  })
})

describe('documentJson', () => {
  it('keeps the lines and boxes, and the edit only when there is one', () => {
    const json = JSON.parse(documentJson([page('a', 'x'), page('b', 'y', 'z')])) as {
      pages: { text: string; edited?: string; lines: { box: number[][] }[] }[]
    }
    expect(json.pages[0]?.edited).toBeUndefined()
    expect(json.pages[1]?.edited).toBe('z')
    expect(json.pages[0]?.lines[0]?.box).toEqual([
      [0, 0],
      [10, 0],
      [10, 5],
      [0, 5],
    ])
  })
})
