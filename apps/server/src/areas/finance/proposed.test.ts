import { expect, test } from 'vitest'
import { ALMIRAH } from '../../core/secrets/secrets.ts'
import { addressOf } from '../../core/sources/capturing.ts'
import { createFakeGoogle, startSignedIn } from '../../test-support.ts'
import { hdfcUpiDebit } from './rules/hdfc-upi-debit.ts'

// From an alert in a Member's Gmail to a Transaction on a confirmed Account: CAP-15 to CAP-17, TXN-6 to TXN-8, TXN-16, TXN-17.

const json = (method: string, body?: unknown): RequestInit => ({ method, headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
const [upi] = hdfcUpiDebit.fixtures

/** Asha and Ravi, both Full Members; Asha's Gmail is connected and HDFC Bank's two domains are Tracked. */
async function start() {
  const google = createFakeGoogle()
  const clock = { now: Date.parse('2026-12-06T10:00:00Z') }
  const s = await startSignedIn(() => clock.now, undefined, undefined, google.fetch)
  const asRavi = await s.join()
  await s.secrets.set('google-client-id', ALMIRAH, google.clientId)
  await s.secrets.set('google-client-secret', ALMIRAH, google.clientSecret)
  for (const address of ['hdfcbank.bank.in', 'hdfcbank.net']) await s.app.request('/api/sources/senders', s.signedIn(json('POST', { address, area: 'finance' })))
  const started: { url: string } = await (await s.app.request('/api/sources/gmail/connect', s.signedIn(json('POST')))).json()
  const state = new URL(started.url).searchParams.get('state') ?? ''
  await s.app.request(`/api/sources/gmail/callback?${new URLSearchParams({ state, code: google.consent('asha@example.test', started.url) })}`)
  await s.app.request('/api/sources/gmail/confirm', s.signedIn(json('POST')))
  type As = typeof s.signedIn
  /** An alert arrives in Asha's inbox, and the jobs run until nothing is due. */
  const arrives = async (alert = upi!) => {
    google.deliver('asha@example.test', { from: addressOf(alert.from), subject: alert.subject, text: alert.text, date: clock.now - 60_000 })
    clock.now += 5 * 60_000
    for (let i = 0; i < 5; i++) await s.jobs.tick()
  }
  const get = async <T>(path: string, as: As = s.signedIn): Promise<T> => (await s.app.request(path, as())).json()
  const ashaPerson = (await get<{ member: { personId: string } }>('/api/me')).member.personId
  return { ...s, asRavi, arrives, get, ashaPerson }
}

interface Proposed {
  proposed: { id: string; institution: string; kind: string; currency: string; identifiers: { type: string; value: string }[]; transactions: number }[]
}

test("an HDFC UPI debit alert becomes a Capture of its kind, with the fields its rule read, and who and what produced it (CAP-15 to CAP-17)", async () => {
  const s = await start()
  await s.arrives()
  const captures = await s.visibility.scoped<any>({ personId: s.ashaPerson, role: 'full', guardianOf: [] }).selectFrom('capture').selectAll().execute()
  expect(captures).toEqual([
    expect.objectContaining({
      kind: 'finance.alert.hdfc.upi-debit',
      person_id: s.ashaPerson,
      source: 'gmail',
      produced_by: 'rule:hdfc.upi-debit',
      status: 'merged',
      private: 1,
      raw_text: expect.stringContaining('is debited from your account ending 9914'),
    }),
  ])
  expect(JSON.parse(captures[0].fields)).toEqual(upi!.fields)
})

test('an alert for an account the Almirah does not know proposes one, seen only by the Member whose inbox it came from (TXN-6, TXN-7)', async () => {
  const s = await start()
  await s.arrives()
  const ashas = await s.get<Proposed>('/api/finance/accounts/proposed')
  expect(ashas.proposed).toEqual([{ id: expect.any(String), name: 'HDFC Bank ending 9914', institution: 'HDFC Bank', kind: 'savings', currency: 'INR', identifiers: [{ type: 'account', value: '9914', holderId: null }], transactions: 1 }])
  // Not among the Accounts until it is confirmed, for her either.
  expect((await s.get<{ accounts: unknown[] }>('/api/finance/accounts')).accounts).toEqual([])
  // Ravi, a Full Member too, sees nothing of it anywhere.
  expect(await s.get<Proposed>('/api/finance/accounts/proposed', s.asRavi)).toEqual({ proposed: [] })
  expect((await s.get<{ accounts: unknown[] }>('/api/finance/accounts', s.asRavi)).accounts).toEqual([])
  const id = ashas.proposed[0]!.id
  expect((await s.app.request(`/api/finance/transactions?accountId=${id}`, s.asRavi())).status).toBe(404)
})

test('a second alert for the same account joins the proposed Account instead of proposing another (TXN-6)', async () => {
  const s = await start()
  await s.arrives(hdfcUpiDebit.fixtures[0])
  await s.arrives(hdfcUpiDebit.fixtures[1])
  const { proposed } = await s.get<Proposed>('/api/finance/accounts/proposed')
  expect(proposed).toHaveLength(1)
  expect(proposed[0]!.transactions).toBe(2)
})
