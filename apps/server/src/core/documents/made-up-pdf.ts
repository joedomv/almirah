import { PDFDocument } from '@cantoo/pdf-lib'

export type Cipher = 'RC4' | 'AES-128' | 'AES-256'

/** For tests: a one-page PDF with made-up text, locked with `password` under `cipher` when given (CAP-31). */
export async function madeUpPdf(text: string, lock?: { password: string; cipher: Cipher }): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  doc.addPage().drawText(text, { x: 50, y: 700 })
  if (lock) doc.encrypt({ userPassword: lock.password, ownerPassword: `${lock.password}-owner`, algorithm: lock.cipher === 'RC4' ? 'RC4-128' : lock.cipher, allowWeakCryptography: lock.cipher === 'RC4' })
  return doc.save()
}
