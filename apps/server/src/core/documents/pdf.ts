import { extractText, getDocumentProxy } from 'unpdf'

/** pdf.js says "no password given" (1) or "incorrect password" (2) with a PasswordException. */
const needsPassword = (e: unknown) => e instanceof Error && e.name === 'PasswordException'

/**
 * Opens a PDF with pdf.js (research/parsers.md: RC4, AES-128 and AES-256 all open), trying no password, then each of
 * `passwords` in turn (CAP-31). Its text and the password that opened it, or 'locked' when none does.
 * Throws for a file pdf.js cannot read at all. Never put a password in what it throws or logs.
 */
export async function openPdf(bytes: Uint8Array, passwords: readonly string[]): Promise<{ text: string; password: string | undefined } | 'locked'> {
  for (const password of [undefined, ...passwords]) {
    try {
      // pdf.js takes over the buffer it is given, so each try gets its own copy.
      const pdf = await getDocumentProxy(new Uint8Array(bytes), { password, isEvalSupported: false, stopAtErrors: true })
      try {
        const { text } = await extractText(pdf, { mergePages: true })
        return { text, password }
      } finally {
        await pdf.cleanup()
      }
    } catch (e) {
      if (!needsPassword(e)) throw e
    }
  }
  return 'locked'
}
