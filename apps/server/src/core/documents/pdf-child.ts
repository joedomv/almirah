// A child process for one untrusted PDF (CAP-30, CAP-31): started by `pdf.ts` with a memory and a time limit, and killed
// past either. It gets the file and the passwords to try, answers once, and exits. It never logs: nothing it reads,
// a password least of all, reaches the server's output.
import { extractText, getDocumentProxy } from 'unpdf'

type PDFDocumentProxy = Awaited<ReturnType<typeof getDocumentProxy>>

export interface Ask {
  bytes: Uint8Array
  passwords: string[]
  text: boolean
  /** Also each page's words with where they sit (TXN-26). */
  layout?: boolean
}
/** A run of text on a page: its left and right edges and its baseline, in points from the page's bottom left. */
export interface Word {
  x: number
  right: number
  y: number
  text: string
}
/** Which password opened it (-1: none was needed), and its text and layout when asked for. */
export type Answer = { state: 'open'; password: number; text?: string; pages?: Word[][] } | { state: 'locked' } | { state: 'unreadable' }

/** pdf.js says "no password given" or "incorrect password" with a PasswordException. */
const needsPassword = (e: unknown) => e instanceof Error && e.name === 'PasswordException'

const rounded = (n: number) => Math.round(n * 10) / 10

async function layoutOf(pdf: PDFDocumentProxy): Promise<Word[][]> {
  const pages: Word[][] = []
  for (let n = 1; n <= pdf.numPages; n++) {
    const { items } = await (await pdf.getPage(n)).getTextContent()
    const words: Word[] = []
    for (const item of items) {
      if (!('str' in item) || !item.str.trim()) continue
      const [x, y] = [item.transform[4] as number, item.transform[5] as number]
      words.push({ x: rounded(x), right: rounded(x + item.width), y: rounded(y), text: item.str.trim() })
    }
    pages.push(words)
  }
  return pages
}

async function answer({ bytes, passwords, text, layout }: Ask): Promise<Answer> {
  for (let i = -1; i < passwords.length; i++) {
    try {
      // pdf.js takes over the buffer it is given, so each try gets its own copy.
      const pdf = await getDocumentProxy(new Uint8Array(bytes), { password: passwords[i], stopAtErrors: true })
      // Checking a password loads the document only; the text is read only when asked for.
      if (!text) return { state: 'open', password: i }
      const read = (await extractText(pdf, { mergePages: true })).text
      return layout ? { state: 'open', password: i, text: read, pages: await layoutOf(pdf) } : { state: 'open', password: i, text: read }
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
