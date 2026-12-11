// A child process for one untrusted PDF (CAP-30, CAP-31): started by `pdf.ts` with a memory and a time limit, and killed
// past either. It gets the file and the passwords to try, answers once, and exits. It never logs: nothing it reads,
// a password least of all, reaches the server's output.
import { extractText, getDocumentProxy } from 'unpdf'

export interface Ask {
  bytes: Uint8Array
  passwords: string[]
  text: boolean
}
/** A piece of a page's text and where it starts, in points from the page's bottom left. */
export interface TextItem {
  x: number
  y: number
  text: string
}
/** Which password opened it (-1: none was needed), and its text when asked for: merged, and page by page where it stands. */
export type Answer = { state: 'open'; password: number; text?: string; pages?: TextItem[][] } | { state: 'locked' } | { state: 'unreadable' }

/** More text items than this, over all pages, and the pages are not sent: no statement has so many, and the server keeps them all in memory. */
const MAX_ITEMS = 100_000
/** No item of a statement's table is longer; a longer one is cut. */
const MAX_ITEM = 1_000

/** pdf.js says "no password given" or "incorrect password" with a PasswordException. */
const needsPassword = (e: unknown) => e instanceof Error && e.name === 'PasswordException'

/** Each page's text items where they stand (HLD-8), or undefined past MAX_ITEMS. */
async function pagesOf(pdf: Awaited<ReturnType<typeof getDocumentProxy>>): Promise<TextItem[][] | undefined> {
  const pages: TextItem[][] = []
  let count = 0
  for (let n = 1; n <= pdf.numPages; n++) {
    const items: TextItem[] = []
    for (const item of (await (await pdf.getPage(n)).getTextContent()).items) {
      if (!('str' in item) || !item.str.trim()) continue
      if (++count > MAX_ITEMS) return undefined
      items.push({ x: Math.round(Number(item.transform[4]) * 10) / 10, y: Math.round(Number(item.transform[5]) * 10) / 10, text: item.str.slice(0, MAX_ITEM) })
    }
    pages.push(items)
  }
  return pages
}

async function answer({ bytes, passwords, text }: Ask): Promise<Answer> {
  for (let i = -1; i < passwords.length; i++) {
    try {
      // pdf.js takes over the buffer it is given, so each try gets its own copy.
      const pdf = await getDocumentProxy(new Uint8Array(bytes), { password: passwords[i], stopAtErrors: true })
      // Checking a password loads the document only; the text is read only when asked for.
      if (!text) return { state: 'open', password: i }
      const pages = await pagesOf(pdf)
      return { state: 'open', password: i, text: (await extractText(pdf, { mergePages: true })).text, ...(pages && { pages }) }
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
