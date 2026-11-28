import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  signal,
  viewChild,
  type ElementRef,
} from '@angular/core'
import type { FormDefinition, TabItem } from '@20baht/ui'
import {
  BahtAlertDirective,
  BahtBadgeDirective,
  BahtButtonDirective,
  BahtCardDirective,
  BahtEmptyStateDirective,
  BahtFormDirective,
  BahtPageHeaderDirective,
  BahtPaginationDirective,
  BahtProgressDirective,
  BahtSpinnerDirective,
  BahtTabsDirective,
  BahtToastDirective,
} from '@20baht/angular'
import {
  ACCEPT,
  UNSUPPORTED,
  bitmapOf,
  decodeFile,
  fileKind,
  type PageImage,
} from '../../core/image/decode'
import { withDigits, type DigitMode } from '../../core/export/digits'
import {
  documentJson,
  documentText,
  pageText,
  saveFile,
  type ReadPage,
  type Region,
} from '../../core/export/document'
import { OcrService } from '../../core/ocr/ocr.service'
import { pageConfidence, type OcrLine, type OcrResult } from '../../core/ocr/protocol'

const MAX_BYTES = 40 * 1024 * 1024
/** Pages one scan reads at most, across every file picked. */
const MAX_PAGES = 50
/** A region smaller than this (image pixels, either side) is taken for a stray click. */
const MIN_REGION = 12

type ScanState = 'empty' | 'decoding' | 'reading' | 'done' | 'failed'

type Drag = { readonly x0: number; readonly y0: number; readonly x1: number; readonly y1: number }

const DIGIT_MODES: readonly DigitMode[] = ['keep', 'arabic', 'thai']

const isDigitMode = (v: unknown): v is DigitMode => DIGIT_MODES.some((m) => m === v)

const ROTATION_TEXT: Readonly<Record<number, string>> = {
  90: 'หน้านี้วางตะแคง หมุนตามเข็มนาฬิกา 90° ก่อนอ่าน',
  180: 'หน้านี้กลับหัว หมุน 180° ก่อนอ่าน',
  270: 'หน้านี้วางตะแคง หมุนทวนเข็มนาฬิกา 90° ก่อนอ่าน',
}

const regionOf = (d: Drag): Region => ({
  x: Math.round(Math.min(d.x0, d.x1)),
  y: Math.round(Math.min(d.y0, d.y1)),
  w: Math.round(Math.abs(d.x1 - d.x0)),
  h: Math.round(Math.abs(d.y1 - d.y0)),
})

/** A result read from a region of the page, its boxes moved onto the whole page. */
function onPage(r: OcrResult, at: Region, width: number, height: number): OcrResult {
  return {
    ...r,
    width,
    height,
    lines: r.lines.map((l) => ({
      ...l,
      box: l.box.map(([x, y]) => [x + at.x, y + at.y] as const),
    })),
  }
}

/**
 * One scan: pick photos or PDFs (or drop, paste or take one), read their text on the right.
 * Everything stays on this machine.
 */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    BahtAlertDirective,
    BahtBadgeDirective,
    BahtButtonDirective,
    BahtCardDirective,
    BahtEmptyStateDirective,
    BahtFormDirective,
    BahtPageHeaderDirective,
    BahtPaginationDirective,
    BahtProgressDirective,
    BahtSpinnerDirective,
    BahtTabsDirective,
    BahtToastDirective,
  ],
  selector: 'app-scan-page',
  templateUrl: './scan.page.html',
  styleUrl: './scan.page.css',
  host: {
    '(document:paste)': 'onPaste($event)',
    '(dragover)': 'onDragOver($event)',
    '(dragleave)': 'onDragLeave($event)',
    '(drop)': 'onDrop($event)',
    '[class.dragging]': 'dragging()',
  },
})
export class ScanPage {
  protected readonly ocr = inject(OcrService)
  private readonly toast = viewChild.required(BahtToastDirective)
  private readonly sheet = viewChild<ElementRef<HTMLElement>>('sheet')

  protected readonly digitsForm: FormDefinition = {
    form_id: 'scan-digits',
    form_name: 'Digits',
    fields: [
      {
        order: 1,
        type: 'dropdown',
        key: 'digits',
        label: 'ตัวเลขในข้อความ',
        options: [
          { key: 'keep', label: 'ตามเอกสาร' },
          { key: 'arabic', label: 'อารบิก 123' },
          { key: 'thai', label: 'ไทย ๑๒๓' },
        ],
        width: 'full',
        value: 'keep',
      },
    ],
  }

  protected readonly textForm: FormDefinition = {
    form_id: 'scan-text',
    form_name: 'Text',
    fields: [
      {
        order: 1,
        type: 'textarea',
        key: 'text',
        label: 'ข้อความที่อ่านได้ (แก้ไขได้)',
        rows: 14,
        width: 'full',
        value: '',
      },
    ],
  }

  protected readonly uploadForm: FormDefinition = {
    form_id: 'scan-upload',
    form_name: 'Scan',
    fields: [
      {
        order: 1,
        type: 'file',
        key: 'document',
        label: 'ภาพหรือ PDF ของเอกสาร',
        help: 'เลือกได้หลายไฟล์ ลากมาวาง หรือวางภาพด้วย Ctrl+V ก็ได้ ประมวลผลในเบราว์เซอร์นี้ ไฟล์ไม่ถูกอัปโหลดไปที่ใด',
        accept: ACCEPT,
        multiple: true,
        max_size: MAX_BYTES,
        width: 'full',
        value: null,
      },
    ],
  }

  protected readonly state = signal<ScanState>('empty')
  protected readonly pages = signal<readonly PageImage[]>([])
  protected readonly results = signal<readonly (OcrResult | null)[]>([])
  protected readonly edits = signal<readonly (string | null)[]>([])
  protected readonly regions = signal<readonly (Region | null)[]>([])
  /** The page on screen (0-based). */
  protected readonly current = signal(0)
  /** The page the worker is reading, while a scan runs. */
  protected readonly reading = signal<number | null>(null)
  protected readonly decoded = signal<{ done: number; total: number } | null>(null)
  protected readonly error = signal<string | null>(null)
  protected readonly notice = signal<string | null>(null)
  protected readonly hovered = signal<number | null>(null)
  protected readonly tab = signal('text')
  protected readonly digits = signal<DigitMode>('keep')
  protected readonly dragging = signal(false)
  protected readonly selecting = signal(false)
  protected readonly drag = signal<Drag | null>(null)
  protected readonly exporting = signal(false)

  /** Each scan's number: a newer one stops an older one from writing its results. */
  private run = 0

  protected readonly page = computed(() => this.pages()[this.current()] ?? null)
  protected readonly result = computed(() => this.results()[this.current()] ?? null)
  protected readonly region = computed(() => this.regions()[this.current()] ?? null)
  protected readonly edited = computed(() => (this.edits()[this.current()] ?? null) !== null)

  protected readonly readPages = computed<ReadPage[]>(() =>
    this.pages().map((p, i) => ({
      name: p.name,
      result: this.results()[i] ?? null,
      edit: this.edits()[i] ?? null,
      region: this.regions()[i] ?? null,
    })),
  )

  /** The current page's text as shown and edited: the user's edit, digits as chosen. */
  protected readonly shownText = computed(() => {
    const p = this.readPages()[this.current()]
    return p ? withDigits(pageText(p), this.digits()) : ''
  })

  /** The text form's data: the form keeps what the user types while this stays the same. */
  protected readonly textValue = computed(() => ({ text: this.shownText() }))

  protected readonly hasText = computed(() => this.readPages().some((p) => pageText(p) !== ''))

  protected readonly tabs = computed<TabItem[]>(() => [
    { key: 'text', label: 'ข้อความ' },
    { key: 'lines', label: 'รายบรรทัด', badge: String(this.result()?.lines.length ?? 0) },
  ])

  protected readonly busy = computed(
    () => this.state() === 'decoding' || this.state() === 'reading',
  )

  protected readonly modelBadge = computed(() => {
    switch (this.ocr.state()) {
      case 'loading':
        return { tone: 'info', label: 'กำลังโหลดโมเดล', busy: true } as const
      case 'ready':
        return { tone: 'success', label: 'โมเดลพร้อม', busy: false } as const
      case 'error':
        return { tone: 'danger', label: 'โหลดโมเดลไม่สำเร็จ', busy: false } as const
      case 'idle':
        return { tone: 'neutral', label: 'ยังไม่โหลดโมเดล', busy: false } as const
    }
  })

  /** Share of the current page read so far, 0-100. */
  private readonly pageShare = computed(() => {
    const p = this.ocr.progress()
    if (!p) return 0
    if (p.stage === 'detect') return p.done === 0 ? 5 : 15
    return 15 + Math.round((85 * p.done) / Math.max(p.total, 1))
  })

  protected readonly progressValue = computed(() => {
    if (this.state() === 'decoding') {
      const d = this.decoded()
      return d && d.total > 0 ? Math.round((100 * d.done) / d.total) : null
    }
    const n = this.pages().length
    const at = this.reading()
    if (at === null || n === 0) return null
    return Math.round((100 * at + this.pageShare()) / n)
  })

  protected readonly progressLabel = computed(() => {
    if (this.state() === 'decoding') {
      const d = this.decoded()
      return d && d.total > 1
        ? `กำลังเปิด PDF หน้า ${String(d.done)}/${String(d.total)}…`
        : 'กำลังเปิดไฟล์…'
    }
    const n = this.pages().length
    const at = this.reading()
    const of = n > 1 && at !== null ? `หน้า ${String(at + 1)}/${String(n)} · ` : ''
    const p = this.ocr.progress()
    if (this.ocr.state() === 'loading') return `${of}กำลังโหลดโมเดล (ครั้งแรกประมาณ 8 MB)…`
    if (!p || p.stage === 'detect') return `${of}กำลังหาบรรทัดข้อความ…`
    return `${of}กำลังอ่านข้อความ ${String(p.done)}/${String(p.total)} บรรทัด`
  })

  protected readonly summary = computed(() => {
    const r = this.result()
    if (!r) return ''
    const conf = Math.round(pageConfidence(r.lines) * 100)
    const secs = ((r.timing.detMs + r.timing.recMs) / 1000).toFixed(1)
    return `${String(r.lines.length)} บรรทัด · ความมั่นใจเฉลี่ย ${String(conf)}% · ${secs} วินาที`
  })

  protected readonly rotationText = computed(() => ROTATION_TEXT[this.result()?.rotation ?? 0])

  /** SVG polygon points per line, in the image's own pixels. */
  protected readonly polygons = computed(() =>
    (this.result()?.lines ?? []).map((line) =>
      line.box.map(([x, y]) => `${String(x)},${String(y)}`).join(' '),
    ),
  )

  /** The region being dragged, or the one read, in the image's pixels. */
  protected readonly shownRegion = computed<Region | null>(() => {
    const d = this.drag()
    return d ? regionOf(d) : this.region()
  })

  constructor() {
    // Start fetching the model while the user looks for a file.
    this.ocr.load()
    inject(DestroyRef).onDestroy(() => {
      this.run++
      this.revokePages()
    })
  }

  // -- picking files -----------------------------------------------------------
  protected onChange(detail: { key: string; value: unknown }): void {
    if (detail.key !== 'document') return
    const files = (Array.isArray(detail.value) ? detail.value : [detail.value]).filter(
      (f): f is File => f instanceof File,
    )
    if (files.length > 0) void this.open(files)
  }

  protected onPaste(event: ClipboardEvent): void {
    // Pasting into a text box is typing, not a new document.
    const target = event.target
    if (target instanceof Element && target.closest('textarea, input')) return
    const files = [...(event.clipboardData?.files ?? [])]
    if (files.length === 0) return
    event.preventDefault()
    // A pasted screenshot has a generic name; give it one that says what it is.
    void this.open(
      files.map((f) =>
        f.name && f.name !== 'image.png'
          ? f
          : new File([f], `ภาพที่วาง.${f.type.split('/')[1] ?? 'png'}`, { type: f.type }),
      ),
    )
  }

  protected onDragOver(event: DragEvent): void {
    if (!event.dataTransfer?.types.includes('Files')) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
    this.dragging.set(true)
  }

  protected onDragLeave(event: DragEvent): void {
    // Only when the pointer leaves the page, not when it crosses into a child.
    if (event.relatedTarget === null) this.dragging.set(false)
  }

  protected onDrop(event: DragEvent): void {
    this.dragging.set(false)
    const files = [...(event.dataTransfer?.files ?? [])]
    if (files.length === 0) return
    event.preventDefault()
    void this.open(files)
  }

  // -- reading ---------------------------------------------------------------
  /** Why these files cannot be read, or null. */
  private refusal(files: readonly File[]): string | null {
    const bad = files.find((f) => fileKind(f) === null)
    if (bad) return `${bad.name}: ${UNSUPPORTED}`
    const big = files.find((f) => f.size > MAX_BYTES)
    return big ? `${big.name}: ไฟล์ใหญ่เกิน 40 MB` : null
  }

  private async open(files: readonly File[]): Promise<void> {
    const refused = this.refusal(files)
    if (refused) {
      this.error.set(refused)
      return
    }
    const run = ++this.run
    this.error.set(null)
    this.notice.set(null)
    this.hovered.set(null)
    this.selecting.set(false)
    this.drag.set(null)
    this.revokePages()
    this.setPages([])
    this.current.set(0)
    this.state.set('decoding')
    try {
      const pages = await this.decodeAll(files, run)
      if (!pages) return
      this.setPages(pages)
      this.state.set('reading')
      if (await this.readAll(pages, run)) this.state.set('done')
    } catch (err) {
      if (run !== this.run) return
      this.error.set(err instanceof Error ? err.message : String(err))
      this.state.set(this.pages().length > 0 ? 'done' : 'failed')
    } finally {
      if (run === this.run) {
        this.reading.set(null)
        this.decoded.set(null)
      }
    }
  }

  /** Every file's pages, at most MAX_PAGES; null if a newer scan started meanwhile. */
  private async decodeAll(files: readonly File[], run: number): Promise<PageImage[] | null> {
    const pages: PageImage[] = []
    for (const file of files) {
      this.decoded.set(null)
      const got = await decodeFile(file, (done, total) => {
        if (run === this.run) this.decoded.set({ done, total })
      })
      if (run !== this.run) {
        for (const p of [...pages, ...got]) URL.revokeObjectURL(p.url)
        return null
      }
      pages.push(...got)
      if (pages.length >= MAX_PAGES) break
    }
    for (const p of pages.splice(MAX_PAGES)) URL.revokeObjectURL(p.url)
    if (pages.length === MAX_PAGES && files.length > 1)
      this.notice.set(`อ่านได้ครั้งละไม่เกิน ${String(MAX_PAGES)} หน้า ไฟล์ที่เหลือไม่ได้อ่าน`)
    return pages
  }

  /** Read the pages in turn; false if a newer scan started meanwhile. */
  private async readAll(pages: readonly PageImage[], run: number): Promise<boolean> {
    for (const [i, p] of pages.entries()) {
      this.reading.set(i)
      const result = await this.ocr.read(await bitmapOf(p.blob))
      if (run !== this.run) return false
      this.results.update((r) => r.map((x, j) => (j === i ? result : x)))
    }
    return true
  }

  private setPages(pages: readonly PageImage[]): void {
    this.pages.set(pages)
    this.results.set(pages.map(() => null))
    this.edits.set(pages.map(() => null))
    this.regions.set(pages.map(() => null))
  }

  /** Read the current page again, only inside `region` (null: the whole page). */
  private async reread(region: Region | null): Promise<void> {
    const i = this.current()
    const p = this.pages()[i]
    if (!p || this.busy()) return
    const run = ++this.run
    this.state.set('reading')
    this.reading.set(i)
    this.error.set(null)
    try {
      const full = await bitmapOf(p.blob)
      const { width, height } = full
      let image = full
      if (region) {
        image = await createImageBitmap(full, region.x, region.y, region.w, region.h)
        full.close()
      }
      const r = await this.ocr.read(image)
      if (run !== this.run) return
      const result = region ? onPage(r, region, width, height) : r
      this.results.update((all) => all.map((x, j) => (j === i ? result : x)))
      this.regions.update((all) => all.map((x, j) => (j === i ? region : x)))
      this.edits.update((all) => all.map((x, j) => (j === i ? null : x)))
      this.hovered.set(null)
    } catch (err) {
      if (run === this.run) this.error.set(err instanceof Error ? err.message : String(err))
    } finally {
      if (run === this.run) {
        this.reading.set(null)
        this.state.set('done')
      }
    }
  }

  protected retryModel(): void {
    this.ocr.load()
  }

  protected goTo(page: number): void {
    this.current.set(Math.min(Math.max(page - 1, 0), this.pages().length - 1))
    this.hovered.set(null)
    this.selecting.set(false)
    this.drag.set(null)
  }

  // -- region ------------------------------------------------------------------
  protected toggleSelecting(): void {
    this.selecting.update((v) => !v)
    this.drag.set(null)
  }

  /** A pointer position in the image's own pixels. */
  private imagePoint(event: PointerEvent): { x: number; y: number } | null {
    const el = this.sheet()?.nativeElement
    const img = el?.querySelector('img')
    if (!el || !img || img.naturalWidth === 0) return null
    const box = img.getBoundingClientRect()
    const clamp = (v: number, max: number) => Math.min(Math.max(v, 0), max)
    return {
      x: clamp(((event.clientX - box.left) * img.naturalWidth) / box.width, img.naturalWidth),
      y: clamp(((event.clientY - box.top) * img.naturalHeight) / box.height, img.naturalHeight),
    }
  }

  protected onPointerDown(event: PointerEvent): void {
    if (!this.selecting() || event.button !== 0) return
    const p = this.imagePoint(event)
    if (!p) return
    event.preventDefault()
    ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
    this.drag.set({ x0: p.x, y0: p.y, x1: p.x, y1: p.y })
  }

  protected onPointerMove(event: PointerEvent): void {
    const d = this.drag()
    if (!d) return
    const p = this.imagePoint(event)
    if (p) this.drag.set({ ...d, x1: p.x, y1: p.y })
  }

  protected onPointerUp(): void {
    const d = this.drag()
    if (!d) return
    this.drag.set(null)
    const region = regionOf(d)
    if (region.w < MIN_REGION || region.h < MIN_REGION) return
    this.selecting.set(false)
    void this.reread(region)
  }

  protected readWholePage(): void {
    void this.reread(null)
  }

  // -- the text --------------------------------------------------------------
  protected onEdit(detail: { key: string; value: unknown }): void {
    if (detail.key !== 'text') return
    const text = typeof detail.value === 'string' ? detail.value : ''
    // Typing the text back as it was read is no edit.
    if (text === this.shownText()) return
    const i = this.current()
    this.edits.update((all) => all.map((x, j) => (j === i ? text : x)))
  }

  protected resetEdit(): void {
    const i = this.current()
    this.edits.update((all) => all.map((x, j) => (j === i ? null : x)))
  }

  protected setDigits(detail: { key: string; value: unknown }): void {
    if (detail.key === 'digits' && isDigitMode(detail.value)) this.digits.set(detail.value)
  }

  /** A box on the page was clicked: show its line in the list. */
  protected showLine(index: number): void {
    if (this.selecting()) return
    this.tab.set('lines')
    this.hovered.set(index)
    setTimeout(() => {
      document.getElementById(`line-${String(index)}`)?.scrollIntoView({ block: 'nearest' })
    })
  }

  protected lineText(line: OcrLine): string {
    return withDigits(line.text, this.digits())
  }

  protected async copyLine(line: OcrLine): Promise<void> {
    await this.copyText(this.lineText(line), 'คัดลอกบรรทัดนี้แล้ว')
  }

  protected async copy(): Promise<void> {
    await this.copyText(documentText(this.readPages(), this.digits()), 'คัดลอกแล้ว')
  }

  private async copyText(text: string, done: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(text)
      this.toast().element.show({ message: done, tone: 'success' })
    } catch {
      this.toast().element.show({ message: 'คัดลอกไม่ได้', tone: 'danger' })
    }
  }

  // -- export ----------------------------------------------------------------
  private baseName(): string {
    const first = this.pages()[0]?.name ?? 'scan'
    return first.replace(/ · หน้า \d+$/, '').replace(/\.[^.]+$/, '') || 'scan'
  }

  protected downloadText(): void {
    const text = documentText(this.readPages(), this.digits())
    saveFile(new Blob([text], { type: 'text/plain;charset=utf-8' }), `${this.baseName()}.txt`)
  }

  protected downloadJson(): void {
    const json = documentJson(this.readPages())
    saveFile(new Blob([json], { type: 'application/json' }), `${this.baseName()}.json`)
  }

  protected async downloadPdf(): Promise<void> {
    if (this.exporting()) return
    this.exporting.set(true)
    try {
      const { searchablePdf } = await import('../../core/export/searchable-pdf')
      const results = this.results()
      const pages = this.pages().map((p, i) => ({ blob: p.blob, lines: results[i]?.lines ?? [] }))
      const pdf = await searchablePdf(pages, this.baseName())
      saveFile(pdf, `${this.baseName()}-ocr.pdf`)
    } catch (err) {
      this.toast().element.show({
        message: `สร้าง PDF ไม่สำเร็จ: ${err instanceof Error ? err.message : String(err)}`,
        tone: 'danger',
      })
    } finally {
      this.exporting.set(false)
    }
  }

  // -- view helpers ----------------------------------------------------------
  protected tone(line: OcrLine): 'success' | 'warning' {
    return line.confidence >= 0.95 ? 'success' : 'warning'
  }

  protected percent(value: number): string {
    return `${String(Math.round(value * 100))}%`
  }

  protected percentOf(value: number, of: number): string {
    return `${String((100 * value) / Math.max(of, 1))}%`
  }

  private revokePages(): void {
    for (const p of this.pages()) URL.revokeObjectURL(p.url)
  }
}
