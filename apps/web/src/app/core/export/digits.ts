/** Thai digits (๐-๙) and Arabic digits (0-9), one for the other, in text the user copies. */

export type DigitMode = 'keep' | 'arabic' | 'thai'

const THAI_ZERO = 0x0e50

export const toArabic = (text: string): string =>
  text.replace(/[๐-๙]/g, (d) => String((d.codePointAt(0) ?? THAI_ZERO) - THAI_ZERO))

export const toThai = (text: string): string =>
  text.replace(/[0-9]/g, (d) => String.fromCodePoint(THAI_ZERO + Number(d)))

export function withDigits(text: string, mode: DigitMode): string {
  if (mode === 'arabic') return toArabic(text)
  if (mode === 'thai') return toThai(text)
  return text
}
