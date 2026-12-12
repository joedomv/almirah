// @vitest-environment jsdom
import { createHash } from 'node:crypto'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { fakeFetch, settled } from '../../test-support'
import { documentCalls, endSession, keeping, me, safety, type DocumentItem } from '../api'
import { keptDocuments } from '../device'
import { SessionProvider } from '../shell/session'
import { Documents } from './Documents'

// APP-21, APP-22, acceptance 4: pinned Documents, and the 20 most recently opened, are kept on the device and open with
// the server unreachable; nothing of them is left after sign-out. Every name and byte is made up.

vi.mock('expo-router', () => ({ Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a> }))

const MB = 1024 * 1024
const bytesOf = (id: string) => `made-up bytes of ${id}`
const doc = (n: number, pinned = false, size = 1000): DocumentItem => ({ id: `d${n}`, name: `made-up-${n}.pdf`, type: 'application/pdf', ownerId: 'p-asha', private: false, state: 'open', source: 'upload', addedAt: n, pinned, hash: createHash('sha256').update(bytesOf(`d${n}`)).digest('hex'), size })
const asha = { member: { name: 'Asha', email: 'asha@example.test', role: 'full', personId: 'p-asha', totp: false, guardians: [] }, almirah: { name: 'The Example Family', homeCurrency: 'INR' } }
let listed: DocumentItem[] = []
// A file the made-up server cannot give (500), or gives other bytes for than its hash says.
let failing = new Set<string>()
let wrongBytes = new Set<string>()
const pathOf = (input: RequestInfo | URL) => new URL(String(input instanceof Request ? input.url : input), 'http://almirah.example.test').pathname
const files: string[] = []
const server = () =>
  fakeFetch(async (input, init) => {
    const path = pathOf(input)
    if (path === '/api/me') return Response.json(asha)
    if (path === '/api/documents') return Response.json({ documents: listed, asVisibleToYou: false })
    const file = path.match(/^\/api\/documents\/(d\d+)\/file$/)
    if (file) {
      files.push(file[1]!)
      if (failing.has(file[1]!)) return Response.json({ error: 'Server trouble' }, { status: 500 })
      return new Response(wrongBytes.has(file[1]!) ? 'made-up other bytes' : bytesOf(file[1]!), { headers: { 'content-type': 'application/pdf' } })
    }
    const pin = path.match(/^\/api\/documents\/(d\d+)\/pin$/)
    if (pin) {
      listed = listed.map((d) => (d.id === pin[1] ? { ...d, pinned: init?.method === 'PUT' } : d))
      return new Response(null, { status: 204 })
    }
    return Response.json({ error: 'Not found' }, { status: 404 })
  })
const unreachable = () => fakeFetch(() => Promise.reject(new TypeError('Failed to fetch')))

// What the browser was handed to save: the name, and the bytes behind the object URL.
let saved: { name: string; text: Promise<string> }[] = []
beforeEach(async () => {
  await endSession()
  listed = [doc(1, true), ...Array.from({ length: 22 }, (_, i) => doc(i + 2))]
  failing = new Set()
  wrongBytes = new Set()
  files.length = 0
  saved = []
  const blobs = new Map<string, Blob>()
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: (blob: Blob) => (blobs.set(`blob:${blobs.size}`, blob), `blob:${blobs.size - 1}`), revokeObjectURL: () => {} }))
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    saved.push({ name: this.download, text: blobs.get(this.getAttribute('href') ?? '')?.text() ?? Promise.resolve('') })
  })
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

/** Waits for the made-up server, then for the work on what the device keeps, then for the screen. */
const done = async () => {
  await settled()
  await keeping()
  await settled()
}
/** Asha signs in, with the made-up server as the test set it: the device then fetches what she pinned. */
const start = async () => {
  server()
  await me()
  await done()
}
const open = async (name: string) => {
  fireEvent.click(screen.getByRole('button', { name: `Open ${name}` }))
  await done()
}
// Rendered as the shell does: a signed-in screen, where changes lock while offline.
const signedIn = (
  <SessionProvider value={{ me: asha, refresh: () => {} }}>
    <Documents calls={documentCalls} />
  </SessionProvider>
)
const showDocuments = async () => {
  cleanup()
  render(signedIn)
  await done()
}
const offlineNow = async () => {
  unreachable()
  await showDocuments()
}
const said = (name: string) => screen.getByRole('group', { name }).textContent

test('with the server unreachable, a pinned Document and the 20 most recently opened open from the device, and nothing can be changed (APP-21, acceptance 4)', async () => {
  await start()
  await showDocuments()
  // The pinned one is fetched to the device as soon as the list is read.
  expect(files).toEqual(['d1'])
  expect(said('made-up-1.pdf')).toContain('Kept on this device')
  for (let n = 2; n <= 23; n++) await open(`made-up-${n}.pdf`)

  await offlineNow()
  saved = []
  await open('made-up-1.pdf')
  await open('made-up-4.pdf')
  expect(saved.map((s) => s.name)).toEqual(['made-up-1.pdf', 'made-up-4.pdf'])
  expect(await saved[0]!.text).toBe(bytesOf('d1'))
  // 22 were opened: the two opened first are no longer kept, and opening one says so in words.
  await open('made-up-3.pdf')
  expect(saved).toHaveLength(2)
  expect(screen.getByText(/not kept on this device/)).toBeTruthy()
  for (const label of ['Choose a file to upload', 'Unpin made-up-1.pdf', 'Pin made-up-4.pdf']) expect(screen.getByRole('button', { name: label }).getAttribute('aria-disabled')).toBe('true')
})

test('a Member pins a Document and it is kept; unpinned and not recently opened, it is no longer kept (APP-21)', async () => {
  await start()
  await showDocuments()
  fireEvent.click(screen.getByRole('button', { name: 'Pin made-up-9.pdf' }))
  await settled()
  expect(files).toContain('d9')
  fireEvent.click(screen.getByRole('button', { name: 'Unpin made-up-1.pdf' }))
  await settled()

  await offlineNow()
  await open('made-up-9.pdf')
  await open('made-up-1.pdf')
  expect(saved.map((s) => s.name)).toEqual(['made-up-9.pdf'])
})

test('a pinned Document the device could not fetch says it will be kept when next online, not that it is kept (#63 review finding 11)', async () => {
  failing.add('d1')
  await start()
  await showDocuments()
  expect(said('made-up-1.pdf')).toContain('Will be kept when this device is next online')
  expect(said('made-up-1.pdf')).not.toContain('Kept on this device')
})

test('a kept file whose bytes do not match the Document is never opened (#63 review finding 11)', async () => {
  wrongBytes.add('d1')
  await start()
  await showDocuments()
  expect(said('made-up-1.pdf')).toContain('Will be kept when this device is next online')
  await offlineNow()
  await open('made-up-1.pdf')
  expect(saved).toEqual([])
})

test('pinned and recent Documents share 200 MB on the device, pins first, and reaching it is said in words (#63 review finding 11)', async () => {
  listed = [doc(1, true, 150 * MB), doc(2, true, 100 * MB), doc(3, false, 10 * MB)]
  await start()
  await showDocuments()
  expect(files).toEqual(['d1'])
  expect(said('made-up-2.pdf')).toContain('Will be kept when this device is next online')
  expect(screen.getByText(/200 MB/)).toBeTruthy()
})

test('on reconnecting, files the Member no longer sees go before anything is fetched, even when a fetch then fails (#63 review finding 10)', async () => {
  await start()
  await showDocuments()
  await open('made-up-2.pdf')
  expect(await keptDocuments()).toContain('d2')
  // Offline, then back: d2 is no longer the Member's to see, and a newly pinned d30 cannot be fetched.
  unreachable()
  await me()
  listed = [...listed.filter((d) => d.id !== 'd2'), doc(30, true)]
  failing.add('d30')
  server()
  await me()
  await settled()
  expect(files).toContain('d30')
  expect(await keptDocuments()).not.toContain('d2')
})

test('a Document opened offline counts as recently opened (#63 review finding 13)', async () => {
  listed = Array.from({ length: 22 }, (_, i) => doc(i + 2))
  await start()
  await showDocuments()
  for (let n = 2; n <= 21; n++) await open(`made-up-${n}.pdf`)
  await offlineNow()
  await open('made-up-2.pdf')
  server()
  await me()
  await showDocuments()
  await open('made-up-22.pdf')
  await offlineNow()
  saved = []
  await open('made-up-2.pdf')
  await open('made-up-3.pdf')
  expect(saved.map((s) => s.name)).toEqual(['made-up-2.pdf'])
})

test('a pinned file still being fetched when the session ends is never written (#63 review finding 2)', async () => {
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  server()
  const answer = globalThis.fetch
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    if (pathOf(input).endsWith('/file')) await held
    return answer(input, init)
  })
  await me()
  // The list is answered; the pinned file's answer is held.
  await settled()
  await endSession()
  release()
  await keeping()
  expect(files).toEqual(['d1'])
  expect(await keptDocuments()).toEqual([])
})

test('after sign-out, no Document is left on the device (APP-22, acceptance 5)', async () => {
  await start()
  await showDocuments()
  await open('made-up-2.pdf')
  saved = []
  unreachable()
  await safety.signOut()
  expect(await keptDocuments()).toEqual([])
  expect(await documentCalls.open(doc(1, true))).toMatch(/not kept on this device/)
  expect(saved).toEqual([])
})
