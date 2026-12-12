import type { Kysely } from 'kysely'
import { expect, test } from 'vitest'
import { newId } from '../db/id.ts'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { madeUpPdf, startSignedIn, untar } from '../../test-support.ts'

type As = (init?: RequestInit) => RequestInit
const send = (method: string, body: unknown): RequestInit => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

/** Asha and Ravi, both Full Members. Ravi owns a shared wallet and a Private jar. */
async function family() {
  const s = await startSignedIn()
  const asRavi = await s.join()
  const call = async (as: As, path: string, init?: RequestInit) => {
    const res = await s.app.request(path, as(init))
    return { status: res.status, body: (await res.json().catch(() => null)) as any }
  }
  const personOf = async (as: As): Promise<string> => (await call(as, '/api/me')).body.member.personId
  const ids = { asha: await personOf(s.signedIn), ravi: await personOf(asRavi) }
  const account = async (as: As, ownerId: string, name: string, isPrivate: boolean): Promise<string> =>
    (await call(as, '/api/finance/accounts', send('POST', { name, kind: 'cash', currency: 'INR', ownerId, private: isPrivate, balanceMinor: 100 }))).body.id
  const wallet = await account(asRavi, ids.ravi, 'Made-up shared wallet', false)
  const jar = await account(asRavi, ids.ravi, 'Made-up private jar', true)
  const archive = (as: As) => call(as, '/api/members/me/archive')
  /** The archive file a Member saves, unpacked; with `digest`, only if their records still have it. */
  const saved = async (as: As, digest?: string) => {
    const res = await s.app.request(`/api/members/me/archive.tar${digest ? `?digest=${digest}` : ''}`, as())
    return { status: res.status, headers: res.headers, files: res.ok ? untar(new Uint8Array(await res.arrayBuffer())) : {} }
  }
  const recordsIn = (files: Record<string, Buffer>): Record<string, any[]> => JSON.parse(files['records.json']!.toString('utf8'))
  const leave = (as: As, body: unknown) => call(as, '/api/members/me/leave', send('POST', body))
  const signIn = (password = 'made-up correct staple') =>
    s.app.request('http://almirah.example.test/api/auth/sign-in/email', {
      ...send('POST', { email: 'ravi@example.test', password }),
      headers: { 'content-type': 'application/json', origin: 'http://almirah.example.test' },
    })
  const db: Kysely<any> = s.db // Finance's tables are not in the core's types
  const rows = async (table: string) => db.selectFrom(table).selectAll().execute()
  return { ...s, asAsha: s.signedIn, asRavi, call, ids, account, wallet, jar, archive, saved, recordsIn, leave, signIn, db, rows }
}

test('downloading the archive deletes nothing and keeps the Member signed in; it can be downloaded again (HH-28)', async () => {
  const f = await family()
  const first = await f.archive(f.asRavi)
  expect(first.status).toBe(200)
  const file = await f.saved(f.asRavi, first.body.digest)
  expect(file.status).toBe(200)
  expect(file.headers.get('content-type')).toBe('application/x-tar')
  expect(file.headers.get('content-disposition')).toMatch(/^attachment; filename="almirah-private-records-\d{4}-\d\d-\d\d\.tar"$/)
  expect(f.recordsIn(file.files).account!.map((a: any) => a.id)).toEqual([f.jar])
  expect(f.recordsIn(file.files).balance_snapshot).toEqual([expect.objectContaining({ account_id: f.jar, amount_minor: 100 })])
  expect(first.body.digest).toMatch(/^[0-9a-f]{64}$/)
  // The Accounts others can see are not in it: they stay, and need a new Owner.
  expect(first.body.shared).toEqual([{ table: 'account', id: f.wallet, name: 'Made-up shared wallet' }])
  expect(first.body.newOwners).toEqual([{ id: f.ids.asha, name: 'Asha Example' }])

  expect((await f.archive(f.asRavi)).body.digest).toBe(first.body.digest)
  expect((await f.rows('account')).map((a: any) => a.id).sort()).toEqual([f.wallet, f.jar].sort())
  expect((await f.call(f.asRavi, '/api/me')).status).toBe(200)
})

test('leaving with the digest of the saved archive deletes the Private records, hands over the shared ones, and ends the login, together (HH-27, HH-28)', async () => {
  const f = await family()
  const { digest } = (await f.archive(f.asRavi)).body
  const left = await f.leave(f.asRavi, { digest, owners: { [f.wallet]: f.ids.asha } })
  expect(left.status).toBe(200)

  expect((await f.rows('account')).map((a: any) => [a.id, a.owner_id])).toEqual([[f.wallet, f.ids.asha]])
  expect((await f.rows('balance_snapshot')).map((b: any) => b.account_id)).toEqual([f.wallet])
  expect((await f.call(f.asRavi, '/api/me')).status).toBe(401)
  expect((await f.signIn()).status).toBe(401)
  // His Person stays, so history still adds up.
  expect((await f.call(f.asAsha, '/api/people')).body.people.find((p: any) => p.id === f.ids.ravi)).toMatchObject({ name: 'Ravi Example', left: true })
})

test('a shared Account can be handed to the Almirah, even by a Limited Member who will not see it afterwards (HH-27)', async () => {
  const f = await family()
  const asKavi = await f.join('Kavi Example', 'kavi@example.test', 'limited')
  const kavi: string = (await f.call(asKavi, '/api/me')).body.member.personId
  const savings = await f.account(asKavi, kavi, 'Made-up savings', false)
  const { digest, shared } = (await f.archive(asKavi)).body
  expect(shared.map((r: any) => r.id)).toEqual([savings])
  expect((await f.leave(asKavi, { digest, owners: { [savings]: null } })).status).toBe(200)
  expect((await f.rows('account')).find((a: any) => a.id === savings)?.owner_id).toBeNull()
})

test('leaving is refused, and nothing changes, without the digest of the archive as it stands now (HH-28)', async () => {
  const f = await family()
  const { digest } = (await f.archive(f.asRavi)).body
  expect((await f.leave(f.asRavi, { owners: { [f.wallet]: null } })).status).toBe(400)
  // A Private record added after the archive was saved is not in it.
  await f.account(f.asRavi, f.ids.ravi, 'Made-up later jar', true)
  const stale = await f.leave(f.asRavi, { digest, owners: { [f.wallet]: null } })
  expect(stale.status).toBe(409)
  expect(stale.body.error).toMatch(/Save them again/)
  expect(await f.rows('account')).toHaveLength(3)
  expect((await f.call(f.asRavi, '/api/me')).status).toBe(200)
})

test('leaving is refused, and nothing changes, until every shared record has a new Owner (HH-27)', async () => {
  const f = await family()
  const { digest } = (await f.archive(f.asRavi)).body
  for (const owners of [{}, { [f.wallet]: f.ids.ravi }, { [f.wallet]: 'made-up-person' }]) {
    expect((await f.leave(f.asRavi, { digest, owners })).status, JSON.stringify(owners)).toBe(400)
  }
  expect(await f.rows('account')).toHaveLength(2)
  expect((await f.call(f.asRavi, '/api/me')).status).toBe(200)
})

test('a reset link made before a Member left no longer works, and a Member who left is given no session (HH-27)', async () => {
  const f = await family()
  const { link } = (await f.call(f.asAsha, '/api/reset-links', send('POST', { email: 'ravi@example.test' }))).body
  const token = new URL(link).searchParams.get('token')!
  const { digest } = (await f.archive(f.asRavi)).body
  expect((await f.leave(f.asRavi, { digest, owners: { [f.wallet]: null } })).status).toBe(200)

  const reset = await f.app.request('/reset-password', { method: 'POST', body: new URLSearchParams({ token, password: 'made-up brand new words' }) })
  expect(reset.status).toBeGreaterThanOrEqual(400)
  expect((await f.signIn('made-up brand new words')).status).toBe(401)
  expect((await f.call(f.asAsha, '/api/reset-links', send('POST', { email: 'ravi@example.test' }))).status).toBe(404)

  // Even a password that came back some other way, such as a restored backup, signs nobody in.
  const member = await f.db.selectFrom('member').select('id').where('email', '=', 'ravi@example.test').executeTakeFirstOrThrow()
  const hash = await (await import('better-auth/crypto')).hashPassword('made-up correct staple')
  const at = new Date().toISOString()
  await f.db.insertInto('credential').values({ id: newId(), accountId: member.id, providerId: 'credential', userId: member.id, password: hash, createdAt: at, updatedAt: at }).execute()
  expect((await f.signIn()).status).not.toBe(200)
})

test('the last Full Member cannot leave (HH-13)', async () => {
  const f = await family()
  const { digest } = (await f.archive(f.asRavi)).body
  expect((await f.leave(f.asRavi, { digest, owners: { [f.wallet]: null } })).status).toBe(200)
  expect((await f.leave(f.asAsha, { digest: (await f.archive(f.asAsha)).body.digest, owners: {} })).status).toBe(409)
  expect((await f.call(f.asAsha, '/api/me')).status).toBe(200)
})

test('two Full Members leaving at once leave one Full Member (HH-13)', async () => {
  const f = await family()
  const owners = { [f.wallet]: null }
  const [a, r] = await Promise.all([f.archive(f.asAsha), f.archive(f.asRavi)])
  const statuses = (await Promise.all([f.leave(f.asAsha, { digest: a.body.digest, owners: {} }), f.leave(f.asRavi, { digest: r.body.digest, owners })])).map((x) => x.status)
  expect(statuses.sort()).toEqual([200, 409])
  expect(await f.db.selectFrom('member').select('id').where('role', '=', 'full').where('left_at', 'is', null).execute()).toHaveLength(1)
})

/** Uploads a file as `as`; returns the Document's id. */
async function upload(f: Awaited<ReturnType<typeof family>>, as: As, bytes: Uint8Array, name: string, isPrivate: boolean): Promise<string> {
  const form = new FormData()
  form.set('file', new File([new Uint8Array(bytes)], name))
  form.set('private', String(isPrivate))
  return (await f.call(as, '/api/documents', { method: 'POST', body: form })).body.id
}
const fileOf = (f: Awaited<ReturnType<typeof family>>, hash: string) => join(f.dataDir, 'documents', hash.slice(0, 2), hash)

test("the archive carries the Member's Private Documents, bytes and all, and shared ones are handed over (HH-27, HH-28)", async () => {
  const f = await family()
  const letter = await madeUpPdf('Made-up private letter')
  const doc = await upload(f, f.asRavi, letter, 'letter.pdf', true)
  const kept = await upload(f, f.asRavi, await madeUpPdf('Made-up shared statement'), 'statement.pdf', false)
  const { body } = await f.archive(f.asRavi)
  const { files } = await f.saved(f.asRavi, body.digest)
  expect(f.recordsIn(files).document!.map((d: any) => d.id)).toEqual([doc])
  const hash: string = f.recordsIn(files).document![0].hash
  // Each Private Document is in it as itself, named by its hash: the records name each one's file.
  expect(Object.keys(files).sort()).toEqual([`documents/${hash}.pdf`, 'records.json'])
  expect(files[`documents/${hash}.pdf`]).toEqual(Buffer.from(letter))
  expect(body.shared).toEqual(expect.arrayContaining([{ table: 'document', id: kept, name: 'statement.pdf' }]))

  expect((await f.leave(f.asRavi, { digest: body.digest, owners: { [f.wallet]: f.ids.asha, [kept]: f.ids.asha } })).status).toBe(200)
  expect((await f.rows('document')).map((d: any) => [d.id, d.owner_id])).toEqual([[kept, f.ids.asha]])
  // The Private Document's file goes with it.
  expect(existsSync(fileOf(f, hash))).toBe(false)
})

test("leaving keeps a file another Member's Document still names (HH-28, CAP-32)", async () => {
  const f = await family()
  const letter = await madeUpPdf('Made-up letter both keep')
  await upload(f, f.asRavi, letter, 'letter.pdf', true)
  await upload(f, f.asAsha, letter, 'letter.pdf', true)
  const { body } = await f.archive(f.asRavi)
  const hash: string = f.recordsIn((await f.saved(f.asRavi)).files).document![0].hash
  expect((await f.leave(f.asRavi, { digest: body.digest, owners: { [f.wallet]: f.ids.asha } })).status).toBe(200)
  expect(existsSync(fileOf(f, hash))).toBe(true)
})

test("a PDF handed to a new Owner is opened again with the new Owner's passwords: one the leaver's password opened waits for theirs, in Review (review finding 9)", async () => {
  const f = await family()
  const locked = await madeUpPdf('Made-up shared locked statement', { password: 'made-up-pass', cipher: 'AES-128' })
  const plain = await madeUpPdf('Made-up shared plain statement')
  const lockedId = await upload(f, f.asRavi, locked, 'locked.pdf', false)
  const plainId = await upload(f, f.asRavi, plain, 'plain.pdf', false)
  await f.call(f.asRavi, '/api/documents/passwords', send('POST', { password: 'made-up-pass' }))
  const { body } = await f.archive(f.asRavi)
  const left = await f.leave(f.asRavi, { digest: body.digest, owners: { [f.wallet]: f.ids.asha, [lockedId]: f.ids.asha, [plainId]: f.ids.asha } })
  expect(left.status).toBe(200)
  const states = Object.fromEntries((await f.call(f.asAsha, '/api/documents')).body.documents.map((d: any) => [d.name, d.state]))
  expect(states).toEqual({ 'locked.pdf': 'locked', 'plain.pdf': 'open' })
  // Each has a Capture of Asha's again, and the locked one asks her for its password.
  expect((await f.rows('capture')).filter((c: any) => c.kind === 'document').map((c: any) => [c.document_id, c.person_id, c.status]).sort()).toEqual(
    [[lockedId, f.ids.asha, 'review'], [plainId, f.ids.asha, 'new']].sort(),
  )
  expect((await f.call(f.asAsha, '/api/review')).body.items.map((i: any) => i.kind)).toEqual(['document.needs-password'])
  expect((await f.call(f.asAsha, '/api/documents/passwords', send('POST', { password: 'made-up-pass' }))).body).toEqual({ opened: 1 })
})

test('the archive file is streamed, and only for the records as they stand: a stale digest gets 409 (HH-28, review finding 5)', async () => {
  const f = await family()
  await upload(f, f.asRavi, await madeUpPdf('Made-up first letter'), 'first.pdf', true)
  await upload(f, f.asRavi, await madeUpPdf('Made-up second letter'), 'second.pdf', true)
  const { digest } = (await f.archive(f.asRavi)).body
  const res = await f.app.request(`/api/members/me/archive.tar?digest=${digest}`, f.asRavi())
  expect(res.headers.get('x-archive-digest')).toBe(digest)
  // A stream, not one finished body.
  expect(res.body).toBeInstanceOf(ReadableStream)
  expect(Object.keys(untar(new Uint8Array(await res.arrayBuffer()))).filter((name) => name.startsWith('documents/'))).toHaveLength(2)
  await f.account(f.asRavi, f.ids.ravi, 'Made-up later jar', true)
  expect((await f.saved(f.asRavi, digest)).status).toBe(409)
})

test('a Member can leave whatever links their Private records to shared ones: both ends of a Transfer, the Account it went into, either way (health 1)', async () => {
  const f = await family()
  const transaction = async (accountId: string, direction: 'debit' | 'credit', onDate: string) => {
    const id = newId()
    await f.db.insertInto('transaction').values({ id, account_id: accountId, on_date: onDate, amount_minor: 50_000, currency: 'INR', direction, status: 'confirmed' }).execute()
    return id
  }
  // From the shared wallet into his Private jar, linked by the Account it went into, and by both sides.
  const intoJar = await transaction(f.wallet, 'debit', '2026-11-02')
  expect((await f.call(f.asRavi, '/api/finance/transfers', send('POST', { debitId: intoJar, accountId: f.jar }))).status).toBe(201)
  const paired = await transaction(f.wallet, 'debit', '2026-11-03')
  const jarCredit = await transaction(f.jar, 'credit', '2026-11-03')
  expect((await f.call(f.asRavi, '/api/finance/transfers', send('POST', { debitId: paired, creditId: jarCredit }))).status).toBe(201)
  // And out of the jar into the shared wallet.
  const fromJar = await transaction(f.jar, 'debit', '2026-11-04')
  const walletCredit = await transaction(f.wallet, 'credit', '2026-11-04')
  expect((await f.call(f.asRavi, '/api/finance/transfers', send('POST', { debitId: fromJar, creditId: walletCredit }))).status).toBe(201)

  // A set of Holdings in the jar, made with the Balance snapshot it gave (HLD-5).
  const [snapshot] = await f.db.selectFrom('balance_snapshot').select('id').where('account_id', '=', f.jar).execute()
  await f.db.insertInto('holding_set').values({ id: newId(), account_id: f.jar, on_date: '2026-11-05', value_minor: 100, snapshot_id: snapshot.id, content_hash: 'made-up' }).execute()

  const { digest } = (await f.archive(f.asRavi)).body
  const left = await f.leave(f.asRavi, { digest, owners: { [f.wallet]: f.ids.asha } })
  expect(left.status).toBe(200)
  // The shared side stays, and what it was linked to in the jar is gone with the jar.
  expect((await f.rows('transaction')).map((t: any) => t.id).sort()).toEqual([intoJar, paired, walletCredit].sort())
  expect(await f.rows('transfer')).toEqual([])
})
