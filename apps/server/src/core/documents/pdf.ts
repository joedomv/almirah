import { fork } from 'node:child_process'
import { readFileSync } from 'node:fs'
import type { Answer, Ask, TextItem } from './pdf-child.ts'

export type { TextItem } from './pdf-child.ts'

/** How much memory one PDF may take, in megabytes, and how long, in milliseconds, before it is killed (CAP-30). */
export const PDF_MEMORY_MB = 512
export const PDF_TIME_MS = 30_000
/** The most a PDF's text may weigh in the reply to the server, pages and merged text together (#56 review finding 4). */
export const PDF_REPLY_BYTES = 16 * 1024 * 1024
/** How many PDFs are worked on at once, so a burst of them cannot take more than this many times the limit. */
const AT_ONCE = 2
/** How often the child's memory is looked at. */
const WATCH_MS = 25

export type Opened = { state: 'open'; password: string | undefined; text?: string; pages?: TextItem[][] } | { state: 'locked' } | { state: 'unreadable' }

/** The child's resident memory in bytes, from Linux's /proc; 0 where that cannot be read. */
const residentBytes = (pid: number) => {
  try {
    return Number(readFileSync(`/proc/${pid}/statm`, 'utf8').split(' ')[1]) * 4096
  } catch {
    return 0
  }
}

/**
 * All work on an untrusted PDF, each in its own child process (`pdf-child.ts`): opening it, trying passwords, reading
 * its text. The child's V8 heap is capped and its resident memory watched; past `memoryMb` or `timeMs` it is killed, and
 * the PDF is 'unreadable'. The server's own process never parses a PDF, so a hostile one cannot take it down or block it.
 */
export function createPdfWork({ memoryMb = PDF_MEMORY_MB, timeMs = PDF_TIME_MS, replyBytes = PDF_REPLY_BYTES } = {}) {
  let running = 0
  const waiting: (() => void)[] = []
  const turn = async () => {
    if (running >= AT_ONCE) await new Promise<void>((resolve) => waiting.push(resolve))
    running++
  }
  const done = () => {
    running--
    waiting.shift()?.()
  }

  const inChild = (ask: Ask) =>
    new Promise<Answer>((resolve) => {
      const child = fork(new URL('./pdf-child.ts', import.meta.url), [], {
        execArgv: [`--max-old-space-size=${memoryMb}`],
        serialization: 'advanced',
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      })
      let answer: Answer = { state: 'unreadable' }
      const kill = () => child.kill('SIGKILL')
      const timer = setTimeout(kill, timeMs)
      const watch = setInterval(() => {
        if (child.pid && residentBytes(child.pid) > memoryMb * 1024 * 1024) kill()
      }, WATCH_MS)
      child.on('message', (reply: Answer) => (answer = reply))
      // An error starting it, a crash, or a kill all end here: no answer means unreadable.
      child.on('error', kill)
      child.on('exit', () => {
        clearTimeout(timer)
        clearInterval(watch)
        resolve(answer)
      })
      child.send(ask)
    })

  return {
    /**
     * Opens a PDF, trying no password, then each of `passwords` (CAP-31). With `text`, also reads its text; without, it
     * only loads the document. Never throws: a file that cannot be read, or that is killed, is 'unreadable'.
     */
    async open(bytes: Uint8Array, passwords: readonly string[], { text = false } = {}): Promise<Opened> {
      await turn()
      try {
        const answer = await inChild({ bytes, passwords: [...passwords], text, replyBytes })
        if (answer.state !== 'open') return answer
        const opened: Opened = { state: 'open', password: answer.password < 0 ? undefined : passwords[answer.password] }
        return { ...opened, ...(answer.text !== undefined && { text: answer.text }), ...(answer.pages && { pages: answer.pages }) }
      } finally {
        done()
      }
    },
  }
}

export type PdfWork = ReturnType<typeof createPdfWork>
