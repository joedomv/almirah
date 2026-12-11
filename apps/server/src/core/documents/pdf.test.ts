import { expect, test } from 'vitest'
import { inflatingPdf, madeUpPdf, type Cipher } from './made-up-pdf.ts'
import { createPdfWork, PDF_MEMORY_MB, PDF_TIME_MS } from './pdf.ts'

const pdfs = createPdfWork()

test('the limits are 512 MB and 30 seconds (CAP-30)', () => {
  expect([PDF_MEMORY_MB, PDF_TIME_MS]).toEqual([512, 30_000])
})

test('an unlocked PDF opens with no password, and its text is read only when asked for', async () => {
  const pdf = await madeUpPdf('Made-up statement for March')
  expect(await pdfs.open(pdf, [])).toEqual({ state: 'open', password: undefined })
  expect(await pdfs.open(pdf, [], { text: true })).toMatchObject({ state: 'open', password: undefined, text: expect.stringContaining('Made-up statement for March') })
})

test.each<Cipher>(['RC4', 'AES-128', 'AES-256'])('a PDF locked with %s opens with the stored password that fits, and with no other (CAP-31)', async (cipher) => {
  const locked = await madeUpPdf('Made-up locked statement', { password: 'made-up-pass', cipher })
  expect(await pdfs.open(locked, [])).toEqual({ state: 'locked' })
  expect(await pdfs.open(locked, ['made-up-wrong'])).toEqual({ state: 'locked' })
  expect(await pdfs.open(locked, ['made-up-wrong', 'made-up-pass'], { text: true })).toMatchObject({ state: 'open', password: 'made-up-pass', text: expect.stringContaining('Made-up locked statement') })
})

test('a file pdf.js cannot read is unreadable, not locked', async () => {
  expect(await pdfs.open(new TextEncoder().encode('%PDF-1.7 made-up garbage'), [])).toEqual({ state: 'unreadable' })
})

test('a PDF that inflates past the memory limit is killed and is unreadable; this process goes on meanwhile (CAP-30)', async () => {
  let ticks = 0
  const beat = setInterval(() => ticks++, 10)
  const started = Date.now()
  expect(await createPdfWork({ memoryMb: 256, timeMs: 30_000 }).open(inflatingPdf(400), [])).toEqual({ state: 'unreadable' })
  clearInterval(beat)
  // Not blocked: the beat kept going while the child worked.
  expect(ticks).toBeGreaterThan((Date.now() - started) / 40)
}, 60_000)

test('a PDF still being read at the time limit is killed and is unreadable (CAP-30)', async () => {
  expect(await createPdfWork({ memoryMb: 512, timeMs: 1 }).open(await madeUpPdf('Made-up slow statement'), [])).toEqual({ state: 'unreadable' })
})

test('an open PDF read for its text also gives each page\'s text items where they stand, for readers of tables (HLD-8)', async () => {
  const pdf = await madeUpPdf([
    [
      { x: 22, y: 575, text: 'Made-up ISIN cell' },
      { x: 260, y: 575, text: '100.000' },
    ],
    [{ x: 23, y: 546, text: 'Made-up second page' }],
  ])
  const opened = await pdfs.open(pdf, [], { text: true })
  expect(opened).toMatchObject({
    state: 'open',
    pages: [
      [
        { x: 22, y: 575, text: 'Made-up ISIN cell' },
        { x: 260, y: 575, text: '100.000' },
      ],
      [{ x: 23, y: 546, text: 'Made-up second page' }],
    ],
  })
  // Loading only, the pages are not read.
  expect(await pdfs.open(pdf, [])).not.toHaveProperty('pages')
})

test('a PDF whose text would make a reply over the limit is answered without its text or pages, so the server never holds it all (CAP-30, #56 review finding 4)', async () => {
  const dense = await madeUpPdf([Array.from({ length: 200 }, (_, i) => ({ x: 20 + (i % 10) * 50, y: 800 - Math.floor(i / 10) * 30, text: 'made-up cell text' }))])
  const small = createPdfWork({ replyBytes: 2_000 })
  expect(await small.open(dense, [], { text: true })).toEqual({ state: 'open', password: undefined })
  // Within the limit, the merged text is made from the same pieces as the pages, in reading order.
  const whole = await pdfs.open(dense, [], { text: true })
  expect(whole.state === 'open' && whole.pages?.[0]?.length).toBe(200)
  expect(whole.state === 'open' && whole.text?.split('made-up cell text').length).toBe(201)
})
