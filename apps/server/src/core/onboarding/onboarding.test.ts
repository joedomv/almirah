import { expect, test } from 'vitest'
import { jsonInit, madeUpPdf, startSignedIn, startWithAlerts } from '../../test-support.ts'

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
  expect(keys(first)).toEqual(['backups', 'invite', 'dependents', 'gmail', 'senders', 'accounts', 'pdf-passwords', 'history'])
  expect(keys(await cardOf(s, asRavi))).toEqual(['gmail', 'senders', 'accounts', 'pdf-passwords', 'history'])
  expect(keys(await cardOf(s, asKavi))).toEqual(['gmail', 'accounts', 'pdf-passwords', 'history'])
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
  expect(stateOf(before, 'accounts')).toBe('to do: Accounts are proposed from your alert emails once Gmail is connected.')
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
  await s.app.request('/api/documents', s.signedIn({ method: 'POST', body: form(await madeUpPdf('Made-up statement', { password: 'made-up-pw' })) }))
  await s.app.request('/api/onboarding', s.signedIn(jsonInit('PATCH', { dismissed: true, skipped: ['dependents'] })))
  expect(stateOf(await cardOf(s), 'pdf-passwords')).toBe('to do: 1 PDF needs a password.')
  expect(await cardOf(s, s.asRavi)).toEqual(ravis)
})
