import { toArabic, toThai, withDigits } from './digits'

describe('digits', () => {
  it('turns Thai digits into Arabic ones and back', () => {
    expect(toArabic('ราคา ๑,๒๕๐.๙๙ บาท')).toBe('ราคา 1,250.99 บาท')
    expect(toThai('พ.ศ. 2569')).toBe('พ.ศ. ๒๕๖๙')
  })

  it('leaves the text alone when asked to keep it', () => {
    expect(withDigits('๑ and 1', 'keep')).toBe('๑ and 1')
    expect(withDigits('๑ and 1', 'arabic')).toBe('1 and 1')
    expect(withDigits('๑ and 1', 'thai')).toBe('๑ and ๑')
  })
})
