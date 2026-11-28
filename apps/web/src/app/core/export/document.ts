/** What the scan page exports: the text of every page, or everything read, as JSON. */
import type { OcrResult } from '../ocr/protocol'
import { withDigits, type DigitMode } from './digits'

/** A page as the user ends up with it: what was read, and their edit of its text if any. */
export type ReadPage = {
  readonly name: string
  readonly result: OcrResult | null
  readonly edit: string | null
  /** The part of the page that was read, in its pixels; null = the whole page. */
  readonly region: Region | null
}

export type Region = {
  readonly x: number
  readonly y: number
  readonly w: number
  readonly h: number
}

/** A page's text: the user's edit if they made one, else what was read. */
export const pageText = (p: ReadPage): string => p.edit ?? p.result?.text ?? ''

/** Every page's text; with more than one page, each under a line numbering and naming it. */
export function documentText(pages: readonly ReadPage[], mode: DigitMode): string {
  if (pages.length === 1 && pages[0]) return withDigits(pageText(pages[0]), mode)
  return pages
    .map(
      (p, i) =>
        `--- ${String(i + 1)}/${String(pages.length)} · ${p.name} ---\n${withDigits(pageText(p), mode)}`,
    )
    .join('\n\n')
}

export const MODEL_NAME = 'OpenThai2.2-OCR-Text v2.2.1'

/** Everything read, for a program to use: each page's lines with their boxes and confidence. */
export function documentJson(pages: readonly ReadPage[]): string {
  return JSON.stringify(
    {
      model: MODEL_NAME,
      pages: pages.map((p, i) => ({
        page: i + 1,
        name: p.name,
        width: p.result?.width ?? null,
        height: p.result?.height ?? null,
        rotation: p.result?.rotation ?? 0,
        deskew: p.result?.deskew ?? 0,
        region: p.region,
        text: p.result?.text ?? '',
        ...(p.edit === null ? {} : { edited: p.edit }),
        dropped: p.result?.dropped ?? 0,
        lines: (p.result?.lines ?? []).map((l) => ({
          text: l.text,
          confidence: l.confidence,
          row: l.row,
          box: l.box,
        })),
      })),
    },
    null,
    2,
  )
}

/** Hand the user a file to save. */
export function saveFile(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  setTimeout(() => {
    URL.revokeObjectURL(url)
  }, 0)
}
