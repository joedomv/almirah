import { createHash } from 'node:crypto'
import { crc32, deflateSync } from 'node:zlib'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { startSignedIn } from '../../test-support.ts'
import { Hono } from 'hono'
import { createCore, type SignedIn } from '../core.ts'
import { createAuth } from '../people/auth.ts'
import { createDocuments, type DocumentTables } from './documents.ts'
import { inflatingPdf, madeUpPdf } from './made-up-pdf.ts'

type As = Awaited<ReturnType<typeof startSignedIn>>['signedIn']
type Listed = { documents: { id: string; name: string; type: string; private: boolean; state: string; source: string; pinned: boolean; hash: string; size: number }[]; asVisibleToYou: boolean }

async function start() {
  const s = await startSignedIn()
  const asRavi = await s.join()
  const upload = (as: As, bytes: Uint8Array, name: string, { isPrivate = false, type = '' } = {}) => {
    const form = new FormData()
    form.set('file', new File([new Uint8Array(bytes)], name, { type }))
    form.set('private', String(isPrivate))
    return s.app.request('/api/documents', as({ method: 'POST', body: form }))
  }
  const list = async (as: As): Promise<Listed> => (await s.app.request('/api/documents', as())).json()
  const givePassword = (as: As, password: string) => s.app.request('/api/documents/passwords', as({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password }) }))
  /** Every file kept on disk, by name. */
  const stored = () => readdirSync(join(s.dataDir, 'documents'), { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => f.name)
  return { ...s, asRavi, upload, list, givePassword, stored }
}

test('a Member uploads a file and it is kept as a Document with an Owner and a Private flag, its bytes stored under their hash (CAP-29, CAP-30)', async () => {
  const s = await start()
  const pdf = await madeUpPdf('Made-up statement for March')
  const res = await s.upload(s.signedIn, pdf, 'march.pdf', { type: 'application/pdf' })
  expect(res.status).toBe(201)
  const { id }: { id: string } = await res.json()
  expect((await s.list(s.signedIn)).documents).toEqual([expect.objectContaining({ id, name: 'march.pdf', type: 'application/pdf', private: false, state: 'open', source: 'upload' })])
  expect(s.stored()).toEqual([expect.stringMatching(/^[0-9a-f]{64}$/)])
  const file = await s.app.request(`/api/documents/${id}/file`, s.signedIn())
  expect(file.status).toBe(200)
  expect(new Uint8Array(await file.arrayBuffer())).toEqual(pdf)
  // Downloaded, never shown inline from our origin, and never sniffed into something else.
  expect(file.headers.get('content-disposition')).toMatch(/^attachment/)
  expect(file.headers.get('x-content-type-options')).toBe('nosniff')
  expect(file.headers.get('content-security-policy')).toContain('sandbox')
})

test('uploading the same file twice creates one Document, stored once (CAP-32)', async () => {
  const s = await start()
  const pdf = await madeUpPdf('Made-up statement for April')
  const first: { id: string } = await (await s.upload(s.signedIn, pdf, 'april.pdf')).json()
  const again = await s.upload(s.signedIn, pdf, 'april-copy.pdf')
  expect(again.status).toBe(200)
  expect(await again.json()).toEqual(expect.objectContaining({ id: first.id }))
  expect((await s.list(s.signedIn)).documents).toHaveLength(1)
  // Another Member's copy is their own Document, and the file is still kept once.
  await s.upload(s.asRavi, pdf, 'april.pdf')
  expect((await s.list(s.asRavi)).documents).toHaveLength(2)
  expect(s.stored()).toHaveLength(1)
})

test("a Private Document and its bytes reach nobody but its Owner (HH-21, CAP-30)", async () => {
  const s = await start()
  const { id }: { id: string } = await (await s.upload(s.signedIn, await madeUpPdf('Made-up private letter'), 'letter.pdf', { isPrivate: true })).json()
  expect((await s.list(s.signedIn)).documents).toEqual([expect.objectContaining({ id, private: true })])
  expect(await s.list(s.asRavi)).toEqual({ documents: [], asVisibleToYou: true })
  expect((await s.app.request(`/api/documents/${id}/file`, s.asRavi())).status).toBe(404)
  expect((await s.app.request(`/api/documents/made-up-missing/file`, s.asRavi())).status).toBe(404)
  expect((await s.app.request(`/api/documents/${id}/file`)).status).toBe(401)
})

test('an upload must be what it claims, of a kind kept, and not too large; its name is never a path', async () => {
  const s = await start()
  const text = new TextEncoder().encode('made-up text pretending to be a PDF')
  expect((await s.upload(s.signedIn, text, 'fake.pdf')).status).toBe(415)
  // A real PDF named as a picture, or sent as another type.
  const pdf = await madeUpPdf('Made-up statement')
  expect((await s.upload(s.signedIn, pdf, 'photo.png')).status).toBe(415)
  expect((await s.upload(s.signedIn, pdf, 'statement.pdf', { type: 'text/html' })).status).toBe(415)
  expect((await s.upload(s.signedIn, new Uint8Array(26 * 1024 * 1024), 'huge.pdf')).status).toBe(413)
  const sneaky = await s.upload(s.signedIn, pdf, '../../keys/master.key.pdf')
  expect(sneaky.status).toBe(201)
  expect((await s.list(s.signedIn)).documents.map((d) => d.name)).toEqual(['master.key.pdf'])
  expect(s.stored()).toEqual([expect.stringMatching(/^[0-9a-f]{64}$/)])
  // A form with no file in it.
  expect((await s.app.request('/api/documents', s.signedIn({ method: 'POST', body: new FormData() }))).status).toBe(400)
})

test('a locked PDF waits for its password, which opens it and every other it fits, and is kept encrypted and never shown (CAP-31)', async () => {
  const s = await start()
  const locked = await madeUpPdf('Made-up locked statement', { password: 'made-up-pass', cipher: 'AES-128' })
  const res = await s.upload(s.signedIn, locked, 'locked.pdf')
  expect(await res.json()).toEqual(expect.objectContaining({ state: 'locked' }))
  // Asked for in Review: a Capture of the Document, waiting for its Owner.
  const waiting = await s.db.selectFrom('capture').select(['kind', 'status', 'document_id']).execute()
  expect(waiting).toEqual([{ kind: 'document', status: 'review', document_id: expect.any(String) }])
  const review = async (as: As) => {
    const { items }: { items: { kind: string }[] } = await (await s.app.request('/api/review', as())).json()
    return items
  }
  expect(await review(s.signedIn)).toEqual([expect.objectContaining({ kind: 'document.needs-password' })])
  expect(await review(s.asRavi)).toEqual([])
  // A password that opens none of their locked Documents is refused and not kept.
  expect((await s.givePassword(s.signedIn, 'made-up-wrong')).status).toBe(422)
  const asha = await personOf(s, 'asha@example.test')
  expect(await s.secrets.names(asha)).toEqual([])
  const given = await s.givePassword(s.signedIn, 'made-up-pass')
  expect(given.status).toBe(200)
  const answer = await given.text()
  expect(JSON.parse(answer)).toEqual({ opened: 1 })
  expect((await s.list(s.signedIn)).documents).toEqual([expect.objectContaining({ state: 'open' })])
  expect(await s.db.selectFrom('capture').select('status').execute()).toEqual([{ status: 'new' }])
  expect(await review(s.signedIn)).toEqual([])
  // Kept as the Person's secret, encrypted; no answer and no row holds it in the clear.
  expect(await s.secrets.names(asha)).toEqual([expect.stringMatching(/^pdf-password:/)])
  const rows = await s.db.selectFrom('secret').select('encrypted_value').execute()
  for (const row of rows) expect(row.encrypted_value.toString('latin1')).not.toContain('made-up-pass')
  // The next PDF it fits opens on arrival.
  const next = await madeUpPdf('Made-up next statement', { password: 'made-up-pass', cipher: 'RC4' })
  expect(await (await s.upload(s.signedIn, next, 'next.pdf')).json()).toEqual(expect.objectContaining({ state: 'open' }))
  // Ravi has no locked Document of his own, so Asha's password does nothing for him.
  expect((await s.givePassword(s.asRavi, 'made-up-pass')).status).toBe(422)
})

const personOf = async (s: Awaited<ReturnType<typeof start>>, email: string) => (await s.db.selectFrom('member').select('personId').where('email', '=', email).executeTakeFirstOrThrow()).personId

test("an Area reads a Document's file and text with core.document, through its Viewer's scope only, and is never given a password (#48, #56; review findings 6, 7, 15)", async () => {
  const s = await start()
  const documents = createDocuments({ dir: join(s.dataDir, 'documents'), secrets: s.secrets })
  const core = createCore({ db: s.db, auth: await createAuth(s.db, s.secrets), visibility: s.visibility, now: Date.now, documents })
  // A made-up Area's route, as an Area registers one.
  const area = new Hono<SignedIn<DocumentTables>>().get('/made-up-area/:id', core.signedIn<DocumentTables>(), async (c) => {
    const file = await core.document(c.var.scoped, c.req.param('id'))
    return file ? c.json({ ...file, bytes: Buffer.from(file.bytes).toString('base64') }, 200) : c.json({ error: 'none' }, 404)
  })
  const locked = await madeUpPdf('Made-up locked statement', { password: 'made-up-pass', cipher: 'AES-256' })
  const { id }: { id: string } = await (await s.upload(s.signedIn, locked, 'locked.pdf', { isPrivate: true })).json()
  const read = async (as: As) => {
    const res = await area.request(`/made-up-area/${id}`, as())
    return { status: res.status, raw: await res.text() }
  }
  expect(JSON.parse((await read(s.signedIn)).raw)).toEqual({ type: 'application/pdf', bytes: Buffer.from(locked).toString('base64'), state: 'locked' })
  await s.givePassword(s.signedIn, 'made-up-pass')
  const opened = await read(s.signedIn)
  expect(JSON.parse(opened.raw)).toEqual({ type: 'application/pdf', bytes: Buffer.from(locked).toString('base64'), state: 'open', text: expect.stringContaining('Made-up locked statement'), pages: [[{ x: 50, y: 700, width: expect.any(Number), text: 'Made-up locked statement' }]] })
  expect(opened.raw).not.toContain('made-up-pass')
  // Ravi cannot see Asha's Private Document, so for his Area request it does not exist.
  expect((await read(s.asRavi)).status).toBe(404)
  // A reader the visibility layer did not issue is refused, even one shaped like it.
  await expect(core.document(s.db, id)).rejects.toThrow(/scoped/)
  await expect(core.document({ selectFrom: s.db.selectFrom.bind(s.db) }, id)).rejects.toThrow(/scoped/)
})

test('a PDF that cannot be read, or that is killed for its memory, is kept as a Document marked not readable, with a Review item saying so; the server answers meanwhile (CAP-30)', async () => {
  const s = await start()
  const garbage = await s.upload(s.signedIn, new TextEncoder().encode('%PDF-1.7 made-up garbage'), 'broken.pdf')
  expect(garbage.status).toBe(201)
  expect(await garbage.json()).toEqual(expect.objectContaining({ state: 'unreadable' }))
  // The real limit, 512 MB, kills this one in its own process.
  const upload = s.upload(s.signedIn, inflatingPdf(800), 'inflating.pdf')
  expect((await s.app.request('/api/documents', s.signedIn())).status).toBe(200)
  expect(await (await upload).json()).toEqual(expect.objectContaining({ state: 'unreadable' }))
  expect((await s.list(s.signedIn)).documents.map((d) => [d.name, d.state])).toEqual([['inflating.pdf', 'unreadable'], ['broken.pdf', 'unreadable']])
  const { items }: { items: { kind: string }[] } = await (await s.app.request('/api/review', s.signedIn())).json()
  expect(items.map((item) => item.kind)).toEqual(['document.unreadable', 'document.unreadable'])
}, 120_000)

test("a password opens every locked PDF of its Member's that it fits, and none of another Owner's, even a copy of the same file (CAP-31; review finding 14)", async () => {
  const s = await start()
  const first = await madeUpPdf('Made-up first statement', { password: 'made-up-pass', cipher: 'AES-128' })
  const second = await madeUpPdf('Made-up second statement', { password: 'made-up-pass', cipher: 'RC4' })
  await s.upload(s.signedIn, first, 'first.pdf')
  await s.upload(s.signedIn, second, 'second.pdf')
  await s.upload(s.asRavi, first, 'ravis-copy.pdf')
  expect(await (await s.givePassword(s.signedIn, 'made-up-pass')).json()).toEqual({ opened: 2 })
  const states = async (as: As) => Object.fromEntries((await s.list(as)).documents.map((d) => [d.name, d.state]))
  expect(await states(s.signedIn)).toEqual({ 'first.pdf': 'open', 'second.pdf': 'open', 'ravis-copy.pdf': 'locked' })
  expect((await states(s.asRavi))['ravis-copy.pdf']).toBe('locked')
})

test('password checks: the body is capped before it is read, five wrong ones in 15 minutes lock checking until the window passes, and one runs at a time per Person (review finding 2)', async () => {
  const s = await start()
  await s.upload(s.signedIn, await madeUpPdf('Made-up locked statement', { password: 'made-up-pass', cipher: 'AES-128' }), 'locked.pdf')
  const huge = await s.app.request('/api/documents/passwords', s.signedIn({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: 'x'.repeat(1024 * 1024) }) }))
  expect(huge.status).toBe(413)
  // Two at once: one is checked, the other is refused, not queued. Both requests really overlap: each check takes a child process.
  expect((await Promise.all([s.givePassword(s.signedIn, 'made-up-wrong-1'), s.givePassword(s.signedIn, 'made-up-wrong-2')])).map((r) => r.status).sort()).toEqual([422, 429])
  for (let i = 0; i < 4; i++) expect((await s.givePassword(s.signedIn, `made-up-wrong-${i + 3}`)).status).toBe(422)
  // Five wrong: even the right one is refused for now, and Ravi is not affected.
  expect((await s.givePassword(s.signedIn, 'made-up-pass')).status).toBe(429)
  expect((await s.givePassword(s.asRavi, 'made-up-pass')).status).toBe(422)
  s.clock.now += 15 * 60_000 + 1
  expect((await s.givePassword(s.signedIn, 'made-up-pass')).status).toBe(200)
}, 60_000)

test('a password given while a PDF it fits is being uploaded opens that PDF too (review finding 10)', async () => {
  const s = await start()
  await s.upload(s.signedIn, await madeUpPdf('Made-up waiting statement', { password: 'made-up-pass', cipher: 'AES-128' }), 'waiting.pdf')
  const arriving = await madeUpPdf('Made-up arriving statement', { password: 'made-up-pass', cipher: 'AES-256' })
  // Sent together: the upload's password check and the password's check of locked PDFs each take a child process, so
  // they overlap in practice; the order they finish in is not forced by the test.
  await Promise.all([s.upload(s.signedIn, arriving, 'arriving.pdf'), s.givePassword(s.signedIn, 'made-up-pass')])
  expect(Object.fromEntries((await s.list(s.signedIn)).documents.map((d) => [d.name, d.state]))).toEqual({ 'waiting.pdf': 'open', 'arriving.pdf': 'open' })
})

/** A Member leaves, with nothing shared to hand over. */
const leave = async (s: Awaited<ReturnType<typeof start>>, as: As) => {
  const { digest }: { digest: string } = await (await s.app.request('/api/members/me/archive', as())).json()
  return s.app.request('/api/members/me/leave', as({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ digest, owners: {} }) }))
}
const viewerOf = async (s: Awaited<ReturnType<typeof start>>, email: string) => ({ personId: await personOf(s, email), role: 'full' as const, guardianOf: [] })

test('uploading again with Private chosen makes the Document Private (review finding 3)', async () => {
  const s = await start()
  const pdf = await madeUpPdf('Made-up statement both ways')
  const { id }: { id: string } = await (await s.upload(s.signedIn, pdf, 'shared.pdf')).json()
  expect((await s.list(s.asRavi)).documents.map((d) => d.id)).toEqual([id])
  const again = await s.upload(s.signedIn, pdf, 'shared.pdf', { isPrivate: true })
  expect(await again.json()).toEqual(expect.objectContaining({ id }))
  expect((await s.list(s.signedIn)).documents).toEqual([expect.objectContaining({ id, private: true })])
  expect((await s.list(s.asRavi)).documents).toEqual([])
})

test('leaving deletes a file only while no Document names it, so an upload checked meanwhile keeps its bytes (review finding 4)', async () => {
  const s = await start()
  const documents = createDocuments({ dir: join(s.dataDir, 'documents'), secrets: s.secrets })
  const letter = await madeUpPdf('Made-up letter both keep')
  const asha = await viewerOf(s, 'asha@example.test')
  // Ravi has the letter, Private. Asha's copy is checked; Ravi leaves, the last Document naming the file; then Asha's is
  // recorded. The three steps run in that order for real, at the module's seam.
  await s.upload(s.asRavi, letter, 'letter.pdf', { isPrivate: true })
  const ashas = await documents.check(letter, 'letter.pdf', 'application/pdf', asha.personId)
  expect((await leave(s, s.asRavi)).status).toBe(200)
  const { id } = await s.visibility.scoped<DocumentTables>(asha).transaction((write) => documents.record(write, ashas, { ownerId: asha.personId, isPrivate: true, source: 'upload' }, 0))
  const file = await s.app.request(`/api/documents/${id}/file`, s.signedIn())
  expect(file.status).toBe(200)
  expect(new Uint8Array(await file.arrayBuffer())).toEqual(letter)
})

test('an upload checked before its Member left records nothing after they leave (review finding 8)', async () => {
  const s = await start()
  const documents = createDocuments({ dir: join(s.dataDir, 'documents'), secrets: s.secrets })
  const ravi = await viewerOf(s, 'ravi@example.test')
  // Checked, then Ravi leaves, then the write: in that order for real, at the module's seam.
  const checked = await documents.check(await madeUpPdf('Made-up late upload'), 'late.pdf', 'application/pdf', ravi.personId)
  expect((await leave(s, s.asRavi)).status).toBe(200)
  await expect(s.visibility.scoped<DocumentTables>(ravi).transaction((write) => documents.record(write, checked, { ownerId: ravi.personId, isPrivate: true, source: 'upload' }, 0))).rejects.toThrow(/left/)
  expect(await s.db.selectFrom('document').select('id').execute()).toEqual([])
})

test("a password whose check outlasts its Member's leaving is not kept (review finding 8)", async () => {
  const s = await start()
  await s.upload(s.asRavi, await madeUpPdf('Made-up locked letter', { password: 'made-up-pass', cipher: 'AES-128' }), 'locked.pdf', { isPrivate: true })
  const ravi = await personOf(s, 'ravi@example.test')
  const { digest }: { digest: string } = await (await s.app.request('/api/members/me/archive', s.asRavi())).json()
  // Leaving is sent 100 ms after the password, while the password's check runs in its child process (several hundred ms
  // here). That is timing, not a forced order: the test holds for either order.
  const later = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
  const [given, left] = await Promise.all([
    s.givePassword(s.asRavi, 'made-up-pass'),
    later(100).then(() => s.app.request('/api/members/me/leave', s.asRavi({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ digest, owners: {} }) }))),
  ])
  expect(left.status).toBe(200)
  expect(given.status).not.toBe(200)
  expect(await s.secrets.names(ravi)).toEqual([])
})

/** A one-pixel PNG, made here: signature, IHDR, IDAT and IEND, each chunk with its CRC. */
const madeUpPng = () => {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
    const length = Buffer.alloc(4)
    length.writeUInt32BE(data.length)
    const crc = Buffer.alloc(4)
    crc.writeUInt32BE(crc32(body))
    return Buffer.concat([length, body, crc])
  }
  const header = Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 0, 0, 0, 0])
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.from([0, 0]))), chunk('IEND', Buffer.alloc(0))])
}

test('a PNG or JPEG is kept only when it is whole: its signature, its first and its last part (review finding 12)', async () => {
  const s = await start()
  const png = madeUpPng()
  expect((await s.upload(s.signedIn, png, 'pixel.png')).status).toBe(201)
  expect((await s.upload(s.signedIn, png.subarray(0, 8), 'signature-only.png')).status).toBe(415)
  expect((await s.upload(s.signedIn, png.subarray(0, png.length - 12), 'no-end.png')).status).toBe(415)
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0xff, 0xd9])
  expect((await s.upload(s.signedIn, jpeg, 'tiny.jpg')).status).toBe(201)
  expect((await s.upload(s.signedIn, jpeg.subarray(0, 3), 'start-only.jpg')).status).toBe(415)
  expect((await s.upload(s.signedIn, jpeg.subarray(0, jpeg.length - 2), 'no-end.jpg')).status).toBe(415)
})

test('a long name is cut between characters, never inside one, so its download still works (review finding 13)', async () => {
  const s = await start()
  // 199 letters, then an emoji: two UTF-16 units across the 200th character.
  const name = `${'a'.repeat(199)}\u{1F4C4}${'b'.repeat(10)}.pdf`
  const { id }: { id: string } = await (await s.upload(s.signedIn, await madeUpPdf('Made-up long name'), name)).json()
  const listed = (await s.list(s.signedIn)).documents[0]!.name
  expect([...listed]).toHaveLength(200)
  expect(listed.endsWith('\u{1F4C4}')).toBe(true)
  const file = await s.app.request(`/api/documents/${id}/file`, s.signedIn())
  expect(file.status).toBe(200)
  expect(decodeURIComponent(file.headers.get('content-disposition')!.split("''")[1]!)).toBe(listed)
})

test('an upload is a Source: refused, and nothing kept, until a backup target exists or "later" was chosen (APP-26, #55 review finding 3)', async () => {
  const s = await start()
  await s.db.updateTable('almirah').set({ backups_later: 0 }).execute()
  for (const as of [s.signedIn, s.asRavi]) {
    const res = await s.upload(as, await madeUpPdf('Made-up statement'), 'statement.pdf')
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: expect.stringContaining('Manage → Backups'), needs: 'backups' })
  }
  expect(await s.db.selectFrom('document').select('id').execute()).toEqual([])
  expect(await s.db.selectFrom('capture').select('id').execute()).toEqual([])
  await s.app.request('/api/backups/later', s.signedIn({ method: 'POST' }))
  expect((await s.upload(s.signedIn, await madeUpPdf('Made-up statement'), 'statement.pdf')).status).toBe(201)
})

test('a Member pins a Document they see, for themselves alone; unpinning takes it back; one they cannot see cannot be pinned (APP-21)', async () => {
  const s = await start()
  const open: { id: string } = await (await s.upload(s.signedIn, await madeUpPdf('Made-up policy'), 'policy.pdf')).json()
  const hidden: { id: string } = await (await s.upload(s.signedIn, await madeUpPdf('Made-up will'), 'will.pdf', { isPrivate: true })).json()
  const pin = (as: As, id: string, method: 'PUT' | 'DELETE') => s.app.request(`/api/documents/${id}/pin`, as({ method }))
  const pinned = async (as: As) => (await s.list(as)).documents.filter((d) => d.pinned).map((d) => d.id)

  expect((await pin(s.asRavi, open.id, 'PUT')).status).toBe(204)
  expect((await pin(s.asRavi, open.id, 'PUT')).status).toBe(204)
  expect(await pinned(s.asRavi)).toEqual([open.id])
  expect(await pinned(s.signedIn)).toEqual([])
  expect((await pin(s.asRavi, hidden.id, 'PUT')).status).toBe(404)

  expect((await pin(s.asRavi, open.id, 'DELETE')).status).toBe(204)
  expect(await pinned(s.asRavi)).toEqual([])
})

test('a pin on a Document the Member no longer sees is deleted when pins are read, so it does not come back when the Document is shared again (APP-21, #63 review finding 10)', async () => {
  const s = await start()
  const pdf = await madeUpPdf('Made-up shared plan')
  const { id }: { id: string } = await (await s.upload(s.signedIn, pdf, 'plan.pdf')).json()
  await s.app.request(`/api/documents/${id}/pin`, s.asRavi({ method: 'PUT' }))
  // Asha makes it Private, Ravi reads his list, then she shares it again.
  await s.db.updateTable('document').set({ private: 1 }).where('id', '=', id).execute()
  expect((await s.list(s.asRavi)).documents).toEqual([])
  expect(await s.db.selectFrom('pinned_document').select('id').execute()).toEqual([])
  await s.db.updateTable('document').set({ private: 0 }).where('id', '=', id).execute()
  expect((await s.list(s.asRavi)).documents).toEqual([expect.objectContaining({ id, pinned: false })])
})

test("the list gives each Document's SHA-256 and size, so a device can check the file it keeps (APP-21, #63 review finding 11)", async () => {
  const s = await start()
  const pdf = await madeUpPdf('Made-up kept policy')
  await s.upload(s.signedIn, pdf, 'policy.pdf')
  const [listed] = (await s.list(s.signedIn)).documents
  expect(listed).toEqual(expect.objectContaining({ hash: createHash('sha256').update(pdf).digest('hex'), size: pdf.length }))
})
