import { expect, test } from 'vitest'
import { fakeModel, jsonInit, startWithAlerts } from '../../test-support.ts'

// Sender discovery (CAP-26 to CAP-28, CAP-33, ADR 0005). Made-up senders and subjects that keep realistic wording.

const DAY = 24 * 60 * 60_000

/** A card issuer no one Tracks yet, writing as such issuers do. Made up. */
const newCard = { from: 'statements@samplecard.example', subject: 'Your Sample Card statement for November-2026 is ready' }

async function start(options: Parameters<typeof startWithAlerts>[0] = {}) {
  const s = await startWithAlerts(options)
  /** Mail lands in an inbox, Asha's unless named, a minute from now, without running any job. */
  const lands = (mail: { from: string; subject: string; text?: string }, to = 'asha@example.test') =>
    s.google.deliver(to, { ...mail, text: mail.text ?? 'A made-up body discovery must never read.', date: s.clock.now + 60_000 })
  /** A day passes, so the daily discovery job runs, and the jobs run until nothing is due. */
  const daily = async () => {
    s.clock.now += DAY
    for (let i = 0; i < 5; i++) await s.jobs.tick()
  }
  /** Each Member's Review items, as Notifications lists them. */
  const items = async (as = s.signedIn) => (await s.get<{ items: { id: string; kind: string }[] }>('/api/review', as)).items
  return { ...s, lands, daily, items }
}

test('once a day, a likely finance sender that is not Tracked becomes a Review item for the Member whose inbox it came from, read from From and Subject alone (CAP-26, CAP-27)', async () => {
  const s = await start()
  await s.daily()
  const id = s.lands(newCard)
  s.lands({ from: 'news@sampleshop.example', subject: 'Weekend sale: 40% off everything' })
  await s.daily()
  const items = await s.items()
  expect(items).toEqual([{ id: expect.any(String), kind: 'sources.new-sender' }])
  expect(await s.get(`/api/sources/discovered/${items[0]!.id}`)).toEqual({ id: items[0]!.id, address: 'statements@samplecard.example', area: 'finance', subjects: [newCard.subject], canTrack: true })
  // Never a body: the one request for the new mail asks for its From and Subject headers and its receipt time, and only
  // those come back (review finding 3).
  expect(s.google.callsOf('asha@example.test').filter((call) => call.includes(id))).toEqual([`GET messages/${id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&fields=payload%28headers%29%2CinternalDate`])
})

test("a Limited Member's inbox is never put through discovery: not one header of it is read, and they get no suggestion (CAP-33)", async () => {
  const s = await start()
  const asKavi = await s.join('Kavi Example', 'kavi@example.test', 'limited')
  await s.connect(asKavi, 'kavi@example.test')
  await s.daily()
  s.lands(newCard, 'kavi@example.test')
  const before = s.google.calls.length
  await s.daily()
  const kaviCalls = s.google.calls.slice(before).filter((call) => /format=metadata&metadataHeaders=From&metadataHeaders=Subject/.test(call))
  expect(kaviCalls).toEqual([])
  // Nothing discovery asks for, by Kavi's mailbox: no window search and no header read (review finding 15).
  expect(s.google.callsOf('kavi@example.test').filter((call) => /before%3A|metadataHeaders=Subject/.test(call))).toEqual([])
  expect(await s.items(asKavi)).toEqual([])
  expect(await s.items()).toEqual([])
})

test('a Member who turns discovery off gets no suggestions, and their inbox is not read for it; turned on, it reads only mail that comes after (CAP-28)', async () => {
  const s = await start()
  expect(await s.get('/api/sources/discovery')).toEqual({ on: true })
  expect((await s.app.request('/api/sources/discovery', s.signedIn(jsonInit('PUT', { on: false })))).status).toBe(200)
  expect(await s.get('/api/sources/discovery')).toEqual({ on: false })
  // Ravi's own switch is his: Asha's choice does not change it.
  expect(await s.get('/api/sources/discovery', s.asRavi)).toEqual({ on: true })
  await s.daily()
  s.lands(newCard)
  await s.daily()
  expect(await s.items()).toEqual([])
  expect(s.google.calls.some((call) => call.includes('metadataHeaders=Subject'))).toBe(false)
  await s.app.request('/api/sources/discovery', s.signedIn(jsonInit('PUT', { on: true })))
  await s.daily()
  expect(await s.items()).toEqual([])
  s.lands({ from: 'alerts@samplepay.example', subject: 'Payment received for your order' })
  await s.daily()
  const [item] = await s.items()
  expect(await s.get(`/api/sources/discovered/${item!.id}`)).toMatchObject({ address: 'alerts@samplepay.example' })
})

const answer = (s: Awaited<ReturnType<typeof start>>, id: string, said: string, as = s.signedIn) => s.app.request(`/api/sources/discovered/${id}`, as(jsonInit('POST', { answer: said })))

test("a suggestion is the inbox Member's alone: no other Member sees its sender, its subjects or that it exists (CAP-27)", async () => {
  const s = await start()
  await s.daily()
  s.lands(newCard)
  await s.daily()
  const [item] = await s.items()
  expect(await s.items(s.asRavi)).toEqual([])
  expect((await s.app.request(`/api/sources/discovered/${item!.id}`, s.asRavi())).status).toBe(404)
  expect((await answer(s, item!.id, 'track', s.asRavi)).status).toBe(404)
  const senders = JSON.stringify(await s.get('/api/sources/senders', s.asRavi))
  expect(senders).not.toContain('samplecard')
})

test("Track adds the sender to the Almirah's Tracked senders, and its mail is fetched; it is not suggested again (CAP-5, CAP-27)", async () => {
  const s = await start()
  await s.daily()
  const id = s.lands(newCard)
  await s.daily()
  const [item] = await s.items()
  expect((await answer(s, item!.id, 'track')).status).toBe(204)
  expect(await s.items()).toEqual([])
  const { senders } = await s.get<{ senders: { address: string; area: string }[] }>('/api/sources/senders', s.asRavi)
  expect(senders).toContainEqual(expect.objectContaining({ address: 'statements@samplecard.example', area: 'finance' }))
  for (let i = 0; i < 5; i++) await s.jobs.tick()
  expect(s.google.fetched()).toContain(id)
  s.lands({ ...newCard, subject: 'Your Sample Card statement for December-2026 is ready' })
  await s.daily()
  expect(await s.items()).toEqual([])
})

test('Ignore is remembered: the sender is not suggested again, whatever comes from it (CAP-28)', async () => {
  const s = await start()
  await s.daily()
  s.lands(newCard)
  await s.daily()
  const [item] = await s.items()
  expect((await answer(s, item!.id, 'ignore')).status).toBe(204)
  expect(await s.items()).toEqual([])
  for (let day = 0; day < 40; day += 10) {
    s.lands({ ...newCard, subject: `Payment due on your Sample Card in ${day + 5} days` })
    s.clock.now += 9 * 24 * 60 * 60_000
    await s.daily()
  }
  expect(await s.items()).toEqual([])
  // Nobody else's choice: Ravi's inbox would still be asked about it.
  expect(await s.seen(s.raviPerson, 'dismissed_sender')).toEqual([])
})

test('Ask later sets the suggestion aside for 30 days; new mail from the sender after that suggests it again (CAP-27)', async () => {
  const s = await start()
  await s.daily()
  s.lands(newCard)
  await s.daily()
  const [item] = await s.items()
  expect((await answer(s, item!.id, 'later')).status).toBe(204)
  s.lands({ ...newCard, subject: 'Your Sample Card statement for December-2026 is ready' })
  await s.daily()
  expect(await s.items()).toEqual([])
  s.clock.now += 30 * 24 * 60 * 60_000
  await s.daily()
  expect(await s.items()).toEqual([])
  s.lands({ ...newCard, subject: 'Your Sample Card statement for January-2027 is ready' })
  await s.daily()
  expect(await s.items()).toHaveLength(1)
})

test('an answer that is none of the three is refused, and changes nothing', async () => {
  const s = await start()
  await s.daily()
  s.lands(newCard)
  await s.daily()
  const [item] = await s.items()
  expect((await answer(s, item!.id, 'maybe')).status).toBe(400)
  expect(await s.items()).toEqual([item])
})

test('one run reads at most 500 messages of an inbox; the next run goes on from where it stopped (CAP-26)', async () => {
  const s = await start()
  await s.daily()
  for (let i = 0; i < 520; i++) s.lands({ from: `friend${i}@mail.example`, subject: `Photos from the trip, part ${i}` })
  s.lands(newCard)
  const before = s.google.calls.length
  await s.daily()
  const headersRead = () => s.google.calls.slice(before).filter((call) => call.includes('metadataHeaders=Subject')).length
  expect(headersRead()).toBe(500)
  expect(await s.items()).toEqual([])
  await s.daily()
  expect(headersRead()).toBe(521)
  expect(await s.items()).toHaveLength(1)
})

test("with a model, it is asked about a likely sender by its address and masked subject lines only; a sender it calls unlikely is not suggested (ADR 0005, ADR 0006)", async () => {
  const model = fakeModel({ extraction: { area: 'finance' } })
  const s = await start({ model })
  await s.models.set('discovery', { model: 'fake:model', localOnly: false, fallback: null })
  await s.daily()
  const account = '5010' + '0123' + '4567'
  s.lands({ from: 'alerts@samplecard.example', subject: `Rs 1,250.00 debited from a/c ${account} for Asha Example` })
  await s.daily()
  const [item] = await s.items()
  expect(await s.get(`/api/sources/discovered/${item!.id}`)).toMatchObject({ address: 'alerts@samplecard.example', area: 'finance' })
  const asked = model.prompts.filter((p) => p.includes('alerts@samplecard.example'))
  expect(asked).toHaveLength(1)
  for (const secret of [account, '4567', 'Asha', '1,250']) expect(asked[0]).not.toContain(secret)
  expect(asked[0]).not.toContain('A made-up body')

  model.extraction = { area: null }
  s.lands({ from: 'hello@samplebank-offers.example', subject: 'Your account balance tips for December' })
  await s.daily()
  expect(await s.items()).toHaveLength(1)
  s.lands({ from: 'hello@samplebank-offers.example', subject: 'Your account balance tips for January' })
  await s.daily()
  expect(model.prompts.filter((p) => p.includes('samplebank-offers'))).toHaveLength(1)
})

test('with a cloud model set for Discovery, discovery makes no model request at all: the keyword and domain check decides alone (review finding 1, ADR 0005)', async () => {
  const model = fakeModel({ extraction: { area: null } }, false)
  const s = await start({ model })
  await s.models.set('discovery', { model: 'fake:model', localOnly: false, fallback: null })
  await s.daily()
  s.lands(newCard)
  await s.daily()
  expect(model.prompts).toEqual([])
  expect(await s.items()).toHaveLength(1)
})

test('a sender at a personal mailbox domain is never suggested, and never sent to a model, even a local one (review finding 1)', async () => {
  const model = fakeModel({ extraction: { area: 'finance' } })
  const s = await start({ model })
  await s.models.set('discovery', { model: 'fake:model', localOnly: true, fallback: null })
  await s.daily()
  for (const from of ['meera.sample@gmail.com', 'ravi.sample@yahoo.co.in', 'a.friend@outlook.com', 'kin@icloud.com']) s.lands({ from, subject: 'Payment for the school trip, Rs 1,200 due' })
  await s.daily()
  expect(model.prompts).toEqual([])
  expect(await s.items()).toEqual([])
})

test('a message whose From is not exactly one header holding exactly one valid mailbox is skipped (review finding 4)', async () => {
  const s = await start()
  await s.daily()
  const statement = 'Your Sample Card statement for November-2026 is ready'
  s.google.deliver('asha@example.test', { from: '', fromHeaders: ['Sample Card <statements@samplecard.example>, Helper <help@sample-imposter.example>'], subject: statement, text: 'Made-up body', date: s.clock.now + 60_000 })
  s.google.deliver('asha@example.test', { from: '', fromHeaders: ['Sample Card <statements@samplecard.example>', 'Helper <help@sample-imposter.example>'], subject: statement, text: 'Made-up body', date: s.clock.now + 60_000 })
  s.google.deliver('asha@example.test', { from: '', fromHeaders: ['statements@samplecard.example <help@sample-imposter.example>'], subject: statement, text: 'Made-up body', date: s.clock.now + 60_000 })
  s.google.deliver('asha@example.test', { from: '', fromHeaders: ['Sample Card <statements@samplecard.example'], subject: statement, text: 'Made-up body', date: s.clock.now + 60_000 })
  await s.daily()
  expect(await s.items()).toEqual([])
})

test('Ask later holds back mail received during the 30 days, even when the scan reaches it after they end (review finding 10)', async () => {
  const s = await start()
  await s.daily()
  s.lands(newCard)
  await s.daily()
  const [item] = await s.items()
  await answer(s, item!.id, 'later')
  // A backlog: the next mail from the sender comes behind 600 others, a day into the 30.
  s.clock.now += 24 * 60 * 60_000
  for (let i = 0; i < 600; i++) s.lands({ from: `friend${i}@mail.example`, subject: `Photos from the trip, part ${i}` })
  s.lands({ ...newCard, subject: 'Your Sample Card statement for December-2026 is ready' })
  s.clock.now += 30 * 24 * 60 * 60_000
  await s.daily()
  await s.daily()
  expect(await s.items()).toEqual([])
})

test('answering a suggestion deletes its Capture, with the sender and subjects it held; Track and Ignore keep only what they must (review finding 5)', async () => {
  for (const said of ['track', 'ignore', 'later']) {
    const s = await start()
    await s.daily()
    s.lands(newCard)
    await s.daily()
    const [item] = await s.items()
    await answer(s, item!.id, said)
    const kept = await s.db.selectFrom('capture').select('raw_text').where('raw_text', 'like', '%Sample Card statement%').execute()
    expect(kept, said).toEqual([])
  }
})

test('a suggestion cannot be dismissed without an answer: Track, Ignore or Ask later (review finding 11)', async () => {
  const s = await start()
  await s.daily()
  s.lands(newCard)
  await s.daily()
  const [item] = await s.items()
  expect((await s.app.request(`/api/review/${item!.id}`, s.signedIn({ method: 'DELETE' }))).status).toBe(409)
  expect(await s.items()).toEqual([item])
})

test('turning discovery on when it is on already keeps where the scan stands (review finding 12)', async () => {
  const s = await start()
  await s.daily()
  s.lands(newCard)
  // Retried, or sent twice: it was on, so nothing is reset and the mail is still read.
  await s.app.request('/api/sources/discovery', s.signedIn(jsonInit('PUT', { on: true })))
  s.clock.now += 60 * 60_000
  await s.app.request('/api/sources/discovery', s.signedIn(jsonInit('PUT', { on: true })))
  await s.daily()
  expect(await s.items()).toHaveLength(1)
})

test("a Limited Member is told discovery is off for them; a suggestion left from before they were made Limited offers no Track (review finding 14)", async () => {
  const s = await start()
  await s.daily()
  s.lands(newCard)
  await s.daily()
  const [item] = await s.items()
  expect(await s.get(`/api/sources/discovered/${item!.id}`)).toMatchObject({ canTrack: true })
  expect((await s.app.request(`/api/members/${s.ashaPerson}/role`, s.signedIn(jsonInit('PATCH', { role: 'limited' })))).status).toBe(200)
  expect(await s.get('/api/sources/discovery')).toEqual({ on: false })
  expect(await s.get(`/api/sources/discovered/${item!.id}`)).toMatchObject({ canTrack: false })
  expect((await answer(s, item!.id, 'track')).status).toBe(403)
  expect((await answer(s, item!.id, 'ignore')).status).toBe(204)
})
