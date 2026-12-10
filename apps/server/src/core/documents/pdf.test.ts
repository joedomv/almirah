import { expect, test } from 'vitest'
import { madeUpPdf, type Cipher } from './made-up-pdf.ts'
import { openPdf } from './pdf.ts'

test('an unlocked PDF opens with no password, and its text is read', async () => {
  const opened = await openPdf(await madeUpPdf('Made-up statement for March'), [])
  expect(opened).toEqual({ text: expect.stringContaining('Made-up statement for March'), password: undefined })
})

test.each<Cipher>(['RC4', 'AES-128', 'AES-256'])('a PDF locked with %s opens with the stored password that fits, and with no other (CAP-31)', async (cipher) => {
  const locked = await madeUpPdf('Made-up locked statement', { password: 'made-up-pass', cipher })
  expect(await openPdf(locked, [])).toBe('locked')
  expect(await openPdf(locked, ['made-up-wrong'])).toBe('locked')
  expect(await openPdf(locked, ['made-up-wrong', 'made-up-pass'])).toEqual({ text: expect.stringContaining('Made-up locked statement'), password: 'made-up-pass' })
})

test('a file that is not a PDF is refused, not taken for a locked one', async () => {
  await expect(openPdf(new TextEncoder().encode('%PDF-1.7 made-up garbage'), [])).rejects.toThrow()
})
