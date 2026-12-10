// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { fakeFetch, settled } from '../../test-support'
import { documentCalls, dropCopy, safety, type DocumentItem } from '../api'
import { Documents } from './Documents'

// APP-21, APP-22, acceptance 4: pinned Documents, and the 20 most recently opened, are kept on the device and open with
// the server unreachable; nothing of them is left after sign-out. Every name and byte is made up.

vi.mock('expo-router', () => ({ Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a> }))

const doc = (n: number, pinned = false): DocumentItem => ({ id: `d${n}`, name: `made-up-${n}.pdf`, type: 'application/pdf', ownerId: 'p-asha', private: false, state: 'open', source: 'upload', addedAt: n, pinned })
let listed = [doc(1, true), ...Array.from({ length: 22 }, (_, i) => doc(i + 2))]
const pathOf = (input: RequestInfo | URL) => new URL(String(input instanceof Request ? input.url : input), 'http://almirah.example.test').pathname
const files: string[] = []
const server = () =>
  fakeFetch(async (input, init) => {
    const path = pathOf(input)
    if (path === '/api/documents') return Response.json({ documents: listed, asVisibleToYou: false })
    const file = path.match(/^\/api\/documents\/(d\d+)\/file$/)
    if (file) {
      files.push(file[1]!)
      return new Response(`made-up bytes of ${file[1]}`, { headers: { 'content-type': 'application/pdf' } })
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
  await dropCopy()
  listed = [doc(1, true), ...Array.from({ length: 22 }, (_, i) => doc(i + 2))]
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

const open = async (name: string) => {
  fireEvent.click(screen.getByRole('button', { name: `Open ${name}` }))
  await settled()
}

test('with the server unreachable, a pinned Document and the 20 most recently opened open from the device, and nothing can be changed (APP-21, acceptance 4)', async () => {
  server()
  render(<Documents calls={documentCalls} />)
  await settled()
  // The pinned one is fetched to the device as soon as the list is read.
  expect(files).toEqual(['d1'])
  expect(screen.getByRole('group', { name: 'made-up-1.pdf' }).textContent).toContain('Pinned: kept on this device')
  for (let n = 2; n <= 23; n++) await open(`made-up-${n}.pdf`)
  cleanup()

  unreachable()
  render(<Documents calls={documentCalls} />)
  await settled()
  saved = []
  await open('made-up-1.pdf')
  await open('made-up-4.pdf')
  expect(saved.map((s) => s.name)).toEqual(['made-up-1.pdf', 'made-up-4.pdf'])
  expect(await saved[0]!.text).toBe('made-up bytes of d1')
  // 22 were opened: the two opened first are no longer kept, and opening one says so in words.
  await open('made-up-3.pdf')
  expect(saved).toHaveLength(2)
  expect(screen.getByText(/not kept on this device/)).toBeTruthy()
  for (const label of ['Choose a file to upload', 'Unpin made-up-1.pdf', 'Pin made-up-4.pdf']) expect(screen.getByRole('button', { name: label }).getAttribute('aria-disabled')).toBe('true')
})

test('a Member pins a Document and it is kept; unpinned and not recently opened, it is no longer kept (APP-21)', async () => {
  server()
  render(<Documents calls={documentCalls} />)
  await settled()
  fireEvent.click(screen.getByRole('button', { name: 'Pin made-up-9.pdf' }))
  await settled()
  expect(files).toContain('d9')
  fireEvent.click(screen.getByRole('button', { name: 'Unpin made-up-1.pdf' }))
  await settled()
  cleanup()

  unreachable()
  render(<Documents calls={documentCalls} />)
  await settled()
  await open('made-up-9.pdf')
  await open('made-up-1.pdf')
  expect(saved.map((s) => s.name)).toEqual(['made-up-9.pdf'])
})

test('after sign-out, no Document is left on the device (APP-22, acceptance 5)', async () => {
  server()
  render(<Documents calls={documentCalls} />)
  await settled()
  await open('made-up-2.pdf')
  saved = []
  unreachable()
  await safety.signOut().catch(() => undefined)
  expect(await documentCalls.open(doc(1, true))).toMatch(/not kept on this device/)
  expect(await documentCalls.open(doc(2))).toMatch(/not kept on this device/)
  expect(saved).toEqual([])
})
