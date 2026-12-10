// A child process for one untrusted PDF (CAP-30, CAP-31): started by `pdf.ts` with a memory and a time limit, and killed
// past either. It gets the file and the passwords to try, answers once, and exits. It never logs: nothing it reads,
// a password least of all, reaches the server's output.
import { extractText, getDocumentProxy } from 'unpdf'

export interface Ask {
  bytes: Uint8Array
  passwords: string[]
  text: boolean
}
/** Which password opened it (-1: none was needed), and its text when asked for. */
export type Answer = { state: 'open'; password: number; text?: string } | { state: 'locked' } | { state: 'unreadable' }

/** pdf.js says "no password given" or "incorrect password" with a PasswordException. */
const needsPassword = (e: unknown) => e instanceof Error && e.name === 'PasswordException'

async function answer({ bytes, passwords, text }: Ask): Promise<Answer> {
  for (let i = -1; i < passwords.length; i++) {
    try {
      // pdf.js takes over the buffer it is given, so each try gets its own copy.
      const pdf = await getDocumentProxy(new Uint8Array(bytes), { password: passwords[i], stopAtErrors: true })
      // Checking a password loads the document only; the text is read only when asked for.
      return text ? { state: 'open', password: i, text: (await extractText(pdf, { mergePages: true })).text } : { state: 'open', password: i }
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
