import { expect, test } from 'vitest'
import { connectIndmoney, createFakeIndmoney, jsonInit, madeUpPdf, startSignedIn, startWithAlerts } from '../../test-support.ts'

interface Card {
  show: boolean
  dismissed: boolean
  steps: { key: string; title: string; href: string; state: 'to do' | 'done' | 'skipped'; detail: string }[]
}

type As = Awaited<ReturnType<typeof startSignedIn>>['signedIn']
/** A Private PDF upload, as Documents takes it. */
const form = (bytes: Uint8Array) => {
  const body = new FormData()
  body.set('file', new File([new Uint8Array(bytes)], 'statement.pdf', { type: 'application/pdf' }))
  body.set('private', 'true')
  return body
}
const cardOf = async (s: Awaited<ReturnType<typeof startSignedIn>>, as: As = s.signedIn): Promise<Card> => (await s.app.request('/api/onboarding', as())).json()
const keys = (card: Card) => card.steps.map((step) => step.key)

test('the first Member starts at backups; an invited Member at "connect Gmail"; a Limited Member gets only what they can do (APP-24, APP-27)', async () => {
  const s = await startSignedIn()
  const asRavi = await s.join()
  const asKavi = await s.join('Kavi Example', 'kavi@example.test', 'limited')
  const first = await cardOf(s)
  expect(first.show).toBe(true)
  expect(keys(first)).toEqual(['backups', 'invite', 'dependents', 'gmail', 'senders', 'accounts', 'pdf-passwords', 'history', 'indmoney'])
  expect(keys(await cardOf(s, asRavi))).toEqual(['gmail', 'senders', 'accounts', 'pdf-passwords', 'history', 'indmoney'])
  // A Limited Member may connect their own INDmoney (HH-30), so the step is theirs too.
  expect(keys(await cardOf(s, asKavi))).toEqual(['gmail', 'accounts', 'pdf-passwords', 'history', 'indmoney'])
  // Every step links to the screen that does the work.
  expect(first.steps.map((step) => step.href)).toEqual([
    '/manage/backups',
    '/manage/people',
    '/manage/people',
    '/manage/sources',
    '/manage/sources',
    '/notifications',
    '/manage/documents',
    '/manage/sources',
    '/manage/sources',
  ])
})

const stateOf = (card: Card, key: string) => {
  const step = card.steps.find((s) => s.key === key)!
  return `${step.state}: ${step.detail}`
}

test("each step's state is worked out from the Member's own records, and loading history counts messages handled (APP-24, APP-26, APP-29, APP-30)", async () => {
  const s = await startWithAlerts()
  // Connected, with the backfill of the Tracked senders still queued.
  const before = await cardOf(s)
  expect(stateOf(before, 'backups')).toBe('to do: You chose "later". Choose a backup target, and confirm you saved the backup password.')
  expect(stateOf(before, 'invite')).toBe('done: Another Member has joined.')
  expect(stateOf(before, 'dependents')).toMatch(/^to do: /)
  expect(stateOf(before, 'gmail')).toBe('done: Your Gmail is connected.')
  expect(stateOf(before, 'senders')).toBe('done: Senders are Tracked.')
  expect(stateOf(before, 'accounts')).toBe('done: No Account is waiting for you.')
  expect(stateOf(before, 'pdf-passwords')).toBe('done: No PDF of yours needs a password.')
  expect(stateOf(before, 'history')).toBe('to do: Loading in the background: 0 messages handled so far.')

  await s.arrives()
  const after = await cardOf(s)
  expect(stateOf(after, 'accounts')).toBe('to do: 1 Account is waiting for you to name them and set Owner and Private.')
  expect(stateOf(after, 'history')).toBe('done: Loaded: 1 message handled.')
  expect(stateOf(await cardOf(s, s.asRavi), 'gmail')).toBe('to do: Connect your Gmail. Only mail from Tracked senders is read.')
})

test("another Member's progress and Private records never change a Member's card (APP-24)", async () => {
  const s = await startWithAlerts()
  const ravis = await cardOf(s, s.asRavi)
  // Asha's proposal, her history, a locked PDF of hers, and her own card's choices.
  await s.arrives()
  await s.app.request('/api/documents', s.signedIn({ method: 'POST', body: form(await madeUpPdf('Made-up statement', { password: 'made-up-pw', cipher: 'AES-256' })) }))
  await s.app.request('/api/onboarding', s.signedIn(jsonInit('PATCH', { dismissed: true, skip: 'dependents' })))
  expect(stateOf(await cardOf(s), 'pdf-passwords')).toBe('to do: 1 PDF needs a password.')
  expect(await cardOf(s, s.asRavi)).toEqual(ravis)
})

test('steps can be skipped, except backups; the card goes when dismissed or when nothing is left to do, and comes back when reopened (APP-25)', async () => {
  const s = await startSignedIn()
  const patch = async (body: unknown, as: As = s.signedIn) => s.app.request('/api/onboarding', as(jsonInit('PATCH', body)))
  expect((await patch({ skip: 'backups' })).status).toBe(400)
  expect((await patch({ skip: 'made-up-step' })).status).toBe(400)
  expect((await patch({ dismissed: 'yes' })).status).toBe(400)

  await patch({ skip: 'invite' })
  const skipped: Card = await (await patch({ skip: 'dependents' })).json()
  expect(stateOf(skipped, 'invite')).toMatch(/^skipped: /)
  expect(skipped.show).toBe(true)
  // An invited Member has no backups step; skipping every one of theirs that is left to do takes the card away.
  const asRavi = await s.join()
  for (const key of ['gmail', 'senders', 'indmoney']) await patch({ skip: key }, asRavi)
  const ravis: Card = await (await patch({ skip: 'history' }, asRavi)).json()
  expect(ravis.show).toBe(false)

  const dismissed: Card = await (await patch({ dismissed: true })).json()
  expect([dismissed.show, dismissed.dismissed]).toEqual([false, true])
  // Reopened from Manage.
  expect((await (await patch({ dismissed: false })).json()).show).toBe(true)
})

/** Every due job runs, a few times over, with the clock moved past each retry's wait. */
const runRetries = async (s: Awaited<ReturnType<typeof startWithAlerts>>) => {
  for (let i = 0; i < 8; i++) {
    s.clock.now += 20 * 60_000
    for (let j = 0; j < 3; j++) await s.jobs.tick()
  }
}

test("each Member's Gmail and history change only their own card; a Guardian's card ignores a Limited Member's progress, which ignores backups (APP-24, review findings 1, 2)", async () => {
  const s = await startWithAlerts()
  await s.connect(s.asRavi, 'ravi@example.test')
  await runRetries(s)
  const asKavi = await s.join('Kavi Example', 'kavi@example.test', 'limited')
  const kaviPerson = (await s.get<{ member: { personId: string } }>('/api/me', asKavi)).member.personId
  await s.app.request(`/api/people/${kaviPerson}/guardians`, s.signedIn(jsonInit('PUT', { guardians: [s.ashaPerson] })))
  const ravis = await cardOf(s, s.asRavi)
  const kavis = await cardOf(s, asKavi)
  expect(stateOf(ravis, 'history')).toMatch(/^done: Loaded/)

  // Asha connects again: a new backfill for her alone, waiting.
  await s.app.request('/api/sources/gmail', s.signedIn({ method: 'DELETE' }))
  expect(stateOf(await cardOf(s), 'gmail')).toMatch(/^to do: /)
  await s.connect(s.signedIn, 'asha@example.test')
  expect(stateOf(await cardOf(s), 'history')).toMatch(/^to do: Loading in the background/)
  expect(await cardOf(s, s.asRavi)).toEqual(ravis)

  // Kavi's own progress, which her Guardian can see the records of: Asha's card does not move.
  const ashas = await cardOf(s)
  await s.app.request('/api/documents', asKavi({ method: 'POST', body: form(await madeUpPdf('Made-up statement', { password: 'made-up-pw', cipher: 'AES-256' })) }))
  expect(stateOf(await cardOf(s, asKavi), 'pdf-passwords')).toBe('to do: 1 PDF needs a password.')
  expect(await cardOf(s)).toEqual(ashas)
  // Backups are not Kavi's to set up: her card is the same whatever their state.
  const kavisNow = await cardOf(s, asKavi)
  await s.db.updateTable('almirah').set({ backups_later: 0 }).execute()
  expect(await cardOf(s, asKavi)).toEqual(kavisNow)
  expect(kavis.steps.map((step) => step.key)).toEqual(kavisNow.steps.map((step) => step.key))
})

test('a backfill that fails for good says so, and a new connection starts over (APP-30, review finding 6)', async () => {
  const s = await startWithAlerts()
  s.google.intercept((call) => (call.path === 'messages' && call.method === 'GET' ? new Response('made-up outage', { status: 500 }) : undefined))
  await runRetries(s)
  expect(stateOf(await cardOf(s), 'history')).toBe('to do: Some of your history could not be loaded. Disconnect Gmail and connect it again to try again.')

  s.google.intercept(() => undefined)
  await s.app.request('/api/sources/gmail', s.signedIn({ method: 'DELETE' }))
  await s.connect(s.signedIn, 'asha@example.test')
  await runRetries(s)
  expect(stateOf(await cardOf(s), 'history')).toBe('done: Loaded: 0 messages handled.')
})

test('the Dependents step needs a Dependent: a Limited Member with a Guardian is not one (review finding 10)', async () => {
  const s = await startSignedIn()
  const asKavi = await s.join('Kavi Example', 'kavi@example.test', 'limited')
  const asha = (await (await s.app.request('/api/me', s.signedIn())).json()).member.personId
  const kavi = (await (await s.app.request('/api/me', asKavi())).json()).member.personId
  await s.app.request(`/api/people/${kavi}/guardians`, s.signedIn(jsonInit('PUT', { guardians: [asha] })))
  expect(stateOf(await cardOf(s), 'dependents')).toMatch(/^to do: /)
  await s.app.request('/api/people', s.signedIn(jsonInit('POST', { name: 'Mira Example', guardians: [asha] })))
  expect(stateOf(await cardOf(s), 'dependents')).toBe('done: A Dependent has a Guardian.')
})

test('"Confirm Accounts" is done whenever no proposal waits for the Member, and a new one makes it "to do" again (APP-24, review finding 5)', async () => {
  const s = await startWithAlerts()
  expect(stateOf(await cardOf(s), 'accounts')).toBe('done: No Account is waiting for you.')
  await s.arrives()
  expect(stateOf(await cardOf(s), 'accounts')).toBe('to do: 1 Account is waiting for you to name them and set Owner and Private.')
  const [proposed] = (await s.get<{ proposed: { id: string }[] }>('/api/finance/accounts/proposed')).proposed
  // Given to the Almirah: nothing of Asha's own, and still nothing left to do.
  await s.app.request(`/api/finance/accounts/${proposed!.id}/confirm`, s.signedIn(jsonInit('POST', { name: 'Made-up savings', ownerId: null, private: false })))
  expect(stateOf(await cardOf(s), 'accounts')).toBe('done: No Account is waiting for you.')
})

test('a skip or its undo changes that one step; two at once, on a card never saved, both stay (APP-25, review finding 4)', async () => {
  const s = await startSignedIn()
  const patch = (body: unknown) => s.app.request('/api/onboarding', s.signedIn(jsonInit('PATCH', body)))
  const answers = await Promise.all([patch({ skip: 'invite' }), patch({ skip: 'dependents' })])
  expect(answers.map((res) => res.status)).toEqual([200, 200])
  const card = await cardOf(s)
  expect([stateOf(card, 'invite'), stateOf(card, 'dependents')].map((state) => state.split(':')[0])).toEqual(['skipped', 'skipped'])
  // A step skipped while done (here, none is) stays skipped when it is "to do" again: only its own undo clears it.
  await patch({ skip: 'gmail' })
  await patch({ unskip: 'invite' })
  const after = await cardOf(s)
  expect(['invite', 'dependents', 'gmail'].map((key) => stateOf(after, key).split(':')[0])).toEqual(['to do', 'skipped', 'skipped'])
  expect((await patch({ skip: 'backups' })).status).toBe(400)
  expect((await patch({ skip: 'made-up-step' })).status).toBe(400)
})

test('"Connect INDmoney" is done once the Member\'s own INDmoney is connected, and only theirs counts (APP-24, HLD-23)', async () => {
  const indmoney = createFakeIndmoney()
  const s = await startSignedIn(undefined, undefined, 'https://almirah.example.test', undefined, undefined, undefined, indmoney.fetch)
  const asRavi = await s.join()
  expect(stateOf(await cardOf(s), 'indmoney')).toMatch(/^to do: /)
  await connectIndmoney(s.app, indmoney, asRavi, 'ravi')
  expect(stateOf(await cardOf(s, asRavi), 'indmoney')).toBe('done: Your INDmoney is connected.')
  expect(stateOf(await cardOf(s), 'indmoney')).toMatch(/^to do: /)
  indmoney.revoke('ravi')
  s.clock.now += 24 * 60 * 60 * 1000
  for (let i = 0; i < 3; i++) await s.jobs.tick()
  expect(stateOf(await cardOf(s, asRavi), 'indmoney')).toBe('to do: INDmoney no longer accepts your connection. Connect it again.')
})
