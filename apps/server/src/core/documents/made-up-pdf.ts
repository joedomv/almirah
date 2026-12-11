import { deflateSync } from 'node:zlib'
import { PDFDocument } from '@cantoo/pdf-lib'

export type Cipher = 'RC4' | 'AES-128' | 'AES-256'

/** A piece of text where it stands on an A4 page, in points from the bottom left. */
export interface Placed {
  x: number
  y: number
  text: string
}

/**
 * For tests: a PDF of made-up text, locked with `password` under `cipher` when given (CAP-31). A string is one page;
 * pages of placed text lay a statement's table out where a real one has it (HLD-8).
 */
export async function madeUpPdf(text: string | Placed[][], lock?: { password: string; cipher: Cipher }): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  if (typeof text === 'string') doc.addPage().drawText(text, { x: 50, y: 700 })
  else for (const items of text) {
    const page = doc.addPage([595, 842])
    for (const item of items) page.drawText(item.text, { x: item.x, y: item.y, size: 7 })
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
