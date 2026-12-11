import { deflateSync } from 'node:zlib'
import { PDFDocument, StandardFonts } from '@cantoo/pdf-lib'

export type Cipher = 'RC4' | 'AES-128' | 'AES-256'

/** A word placed on a made-up page: by its left edge, or by its right edge as banks set amounts. Size 8 unless given. */
export type Placed = { y: number; text: string; size?: number } & ({ x: number } | { right: number })

/**
 * For tests: a PDF with made-up text, locked with `password` under `cipher` when given (CAP-31). A string is one line on one
 * page; pages of placed words lay a made-up statement out where a bank's real one puts them (TXN-26).
 */
export async function madeUpPdf(content: string | Placed[][], lock?: { password: string; cipher: Cipher }): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  if (typeof content === 'string') doc.addPage().drawText(content, { x: 50, y: 700 })
  else {
    const font = await doc.embedFont(StandardFonts.Helvetica)
    for (const words of content) {
      const page = doc.addPage([595, 842])
      for (const word of words) {
        const size = word.size ?? 8
        const x = 'x' in word ? word.x : word.right - font.widthOfTextAtSize(word.text, size)
        page.drawText(word.text, { x, y: word.y, size, font })
      }
    }
  }
  if (lock) doc.encrypt({ userPassword: lock.password, ownerPassword: `${lock.password}-owner`, algorithm: lock.cipher === 'RC4' ? 'RC4-128' : lock.cipher, allowWeakCryptography: lock.cipher === 'RC4' })
  return doc.save()
}

/**
 * For tests: a pathological PDF of made-up content. Its cross-reference stream is a few hundred kilobytes that inflate
 * to `mb` megabytes of entries, which pdf.js builds in memory as it opens the file (CAP-30).
 */
export function inflatingPdf(mb: number): Uint8Array {
  const entries = Math.floor((mb * 1024 * 1024) / 7)
  const data = deflateSync(Buffer.alloc(entries * 7), { level: 9 })
  const head = '%PDF-1.7\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [] /Count 0 >>\nendobj\n'
  const dict = `3 0 obj\n<< /Type /XRef /Size ${entries} /W [1 4 2] /Root 1 0 R /Filter /FlateDecode /Length ${data.length} >>\nstream\n`
  return Buffer.concat([Buffer.from(head + dict, 'latin1'), data, Buffer.from(`\nendstream\nendobj\nstartxref\n${head.length}\n%%EOF\n`, 'latin1')])
}
