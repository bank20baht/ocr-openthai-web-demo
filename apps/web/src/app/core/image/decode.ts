/**
 * A picked file -> the pages to read, each as an image every browser can show and the OCR worker
 * can read. JPEG, PNG and WebP decode natively; HEIC (iPhone photos) only does in Safari, so
 * elsewhere it is converted to JPEG on this machine with libheif compiled to WebAssembly (heic-to,
 * loaded on first use); a PDF is drawn page by page with pdf.js (also loaded on first use).
 * Nothing is uploaded.
 */

/** One page to read. */
export type PageImage = {
  /** What to call the page: the file's name, with the page number for a PDF. */
  readonly name: string
  /** Object URL of a displayable image of the page. */
  readonly url: string
  /** The same image, to make the worker's bitmap (and the searchable PDF) from. */
  readonly blob: Blob
  /** How the page was turned into an image, when the browser could not show the file itself. */
  readonly converted: 'heic' | 'pdf' | null
}

export type FileKind = 'jpeg' | 'png' | 'webp' | 'heic' | 'pdf'

const BY_NAME: readonly [RegExp, FileKind][] = [
  [/\.jpe?g$/i, 'jpeg'],
  [/\.png$/i, 'png'],
  [/\.webp$/i, 'webp'],
  [/\.hei[cf]$/i, 'heic'],
  [/\.pdf$/i, 'pdf'],
]

const BY_TYPE: Readonly<Record<string, FileKind>> = {
  'image/jpeg': 'jpeg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/heic': 'heic',
  'image/heif': 'heic',
  'image/heic-sequence': 'heic',
  'image/heif-sequence': 'heic',
  'application/pdf': 'pdf',
}

/** The accept list of the file picker. */
export const ACCEPT = '.jpg,.jpeg,.png,.webp,.heic,.heif,.pdf'

export const UNSUPPORTED = 'รองรับเฉพาะไฟล์ .jpg .png .webp .HEIC และ .pdf'

/** The kind of file, by type or (HEIC often has no type) by name; null if none of them. */
export function fileKind(file: Pick<File, 'name' | 'type'>): FileKind | null {
  const byType = BY_TYPE[file.type.toLowerCase()]
  if (byType) return byType
  return BY_NAME.find(([re]) => re.test(file.name))?.[1] ?? null
}

/** The page's pixels, EXIF rotation applied. */
export const bitmapOf = (blob: Blob): Promise<ImageBitmap> =>
  createImageBitmap(blob, { imageOrientation: 'from-image' })

async function heicToJpeg(file: Blob): Promise<Blob> {
  const { heicTo } = await import('heic-to')
  return heicTo({ blob: file, type: 'image/jpeg', quality: 0.92 })
}

const page = (name: string, blob: Blob, converted: PageImage['converted']): PageImage => ({
  name,
  url: URL.createObjectURL(blob),
  blob,
  converted,
})

/**
 * The pages of one file. A PDF reports each page as it is drawn (`onPage(done, total)`); the
 * caller revokes every page's URL when it is done with them.
 */
export async function decodeFile(
  file: File,
  onPage: (done: number, total: number) => void = () => undefined,
): Promise<PageImage[]> {
  const kind = fileKind(file)
  if (kind === null) throw new Error(UNSUPPORTED)
  if (kind === 'pdf') {
    const { pdfPages } = await import('./pdf')
    const blobs = await pdfPages(file, onPage)
    return blobs.map((b, i) =>
      page(blobs.length > 1 ? `${file.name} · หน้า ${String(i + 1)}` : file.name, b, 'pdf'),
    )
  }
  if (kind !== 'heic') return [page(file.name, file, null)]
  try {
    // Safari decodes HEIC itself: no conversion, no extra download.
    ;(await bitmapOf(file)).close()
    return [page(file.name, file, null)]
  } catch {
    return [page(file.name, await heicToJpeg(file), 'heic')]
  }
}
