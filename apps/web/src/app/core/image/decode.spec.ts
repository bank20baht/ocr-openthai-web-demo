import { fileKind } from './decode'

describe('fileKind', () => {
  it('knows JPEG by type or name', () => {
    expect(fileKind({ name: 'scan.JPG', type: '' })).toBe('jpeg')
    expect(fileKind({ name: 'x', type: 'image/jpeg' })).toBe('jpeg')
  })

  it('knows HEIC by type or name (browsers often give no type)', () => {
    expect(fileKind({ name: 'IMG_0001.HEIC', type: '' })).toBe('heic')
    expect(fileKind({ name: 'a', type: 'image/heif' })).toBe('heic')
  })

  it('knows PNG, WebP and PDF', () => {
    expect(fileKind({ name: 'doc.png', type: 'image/png' })).toBe('png')
    expect(fileKind({ name: 'shot.webp', type: '' })).toBe('webp')
    expect(fileKind({ name: 'doc.pdf', type: 'application/pdf' })).toBe('pdf')
    expect(fileKind({ name: 'scan.PDF', type: '' })).toBe('pdf')
  })

  it('refuses anything else', () => {
    expect(fileKind({ name: 'doc.gif', type: 'image/gif' })).toBeNull()
    expect(fileKind({ name: 'notes.txt', type: 'text/plain' })).toBeNull()
  })
})
