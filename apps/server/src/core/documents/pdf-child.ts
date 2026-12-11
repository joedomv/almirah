// A child process for one untrusted PDF (CAP-30, CAP-31): started by `pdf.ts` with a memory and a time limit, and killed
// past either. It gets the file and the passwords to try, answers once, and exits. It never logs: nothing it reads,
// a password least of all, reaches the server's output.
import { getDocumentProxy } from 'unpdf'

export interface Ask {
  bytes: Uint8Array
  passwords: string[]
  text: boolean
  /** The most the reply's text may weigh, in bytes, pages and merged text together. */
  replyBytes: number
}
/** A piece of a page's text and where it starts, in points from the page's bottom left, and how wide it is: a bank sets amounts by their right edge (TXN-26). */
export interface TextItem {
  x: number
  y: number
  width: number
  text: string
}
/** Which password opened it (-1: none was needed), and its text when asked for: merged, and page by page where it stands. */
export type Answer = { state: 'open'; password: number; text?: string; pages?: TextItem[][] } | { state: 'locked' } | { state: 'unreadable' }

/** What a piece weighs in the reply beyond its text: its place and the structure around it, counted generously. */
const PIECE_BYTES = 48

/** pdf.js says "no password given" or "incorrect password" with a PasswordException. */
const needsPassword = (e: unknown) => e instanceof Error && e.name === 'PasswordException'

/**
 * One pass over the text: each page's pieces where they stand (HLD-8), and the merged text made from the same pieces, as
 * pdf.js lays it out (a piece, then a line break where it ends a line; pages one after another). Undefined once the reply
 * would weigh more than `replyBytes`, so a dense PDF is answered with neither.
 */
async function textOf(pdf: Awaited<ReturnType<typeof getDocumentProxy>>, replyBytes: number) {
  const pages: TextItem[][] = []
  const merged: string[] = []
  let weight = 0
  for (let n = 1; n <= pdf.numPages; n++) {
    const items: TextItem[] = []
    let page = ''
    for (const item of (await (await pdf.getPage(n)).getTextContent()).items) {
      if (!('str' in item)) continue
      page += item.str + (item.hasEOL ? '\n' : '')
      weight += item.str.length * 2 + (item.hasEOL ? 1 : 0)
      if (item.str.trim()) {
        weight += item.str.length * 2 + PIECE_BYTES
        items.push({ x: Math.round(Number(item.transform[4]) * 10) / 10, y: Math.round(Number(item.transform[5]) * 10) / 10, width: Math.round(item.width * 10) / 10, text: item.str })
      }
      if (weight > replyBytes) return undefined
    }
    pages.push(items)
    merged.push(page)
  }
  return { text: merged.join('\n'), pages }
}

async function answer({ bytes, passwords, text, replyBytes }: Ask): Promise<Answer> {
  for (let i = -1; i < passwords.length; i++) {
    try {
      // pdf.js takes over the buffer it is given, so each try gets its own copy.
      const pdf = await getDocumentProxy(new Uint8Array(bytes), { password: passwords[i], stopAtErrors: true })
      // Checking a password loads the document only; the text is read only when asked for.
      if (!text) return { state: 'open', password: i }
      return { state: 'open', password: i, ...(await textOf(pdf, replyBytes)) }
    } catch (e) {
      if (!needsPassword(e)) return { state: 'unreadable' }
    }
  }
  return { state: 'locked' }
}

process.once('message', (ask: Ask) => {
  answer(ask).then(
    (reply) => process.send?.(reply, () => process.exit(0)),
    () => process.send?.({ state: 'unreadable' }, () => process.exit(0)),
  )
})
