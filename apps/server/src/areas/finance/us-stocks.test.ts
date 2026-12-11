import type { Kysely } from 'kysely'
import { expect, test } from 'vitest'
import { newId } from '../../core/db/id.ts'
import { jsonInit, startWithAlerts } from '../../test-support.ts'
import { indmoneyUsBuy } from './parsers/indmoney-us-buy.ts'
import { indmoneyUsDeposit } from './parsers/indmoney-us-deposit.ts'
import { indmoneyUsDividends } from './parsers/indmoney-us-dividends.ts'
import { indmoneyUsSip } from './parsers/indmoney-us-sip.ts'

// HLD-7: US stocks from INDmoney's emails, as investment Transactions on the Member's US stocks Account, with Holdings
// worked out from them. Every email here is a made-up fixture in INDmoney's wording.

type As = Awaited<ReturnType<typeof startWithAlerts>>['signedIn']
interface Holding { id: string; name: string; units: string; account: string; returns: { costMinor: number | null; unknownUnits: string | null; derived: boolean } }

async function start() {
  const s = await startWithAlerts()
  await s.app.request('/api/sources/senders', s.signedIn(jsonInit('POST', { address: 'transactions.indmoney.com', area: 'finance' })))
  const holdings = async (as: As = s.signedIn): Promise<Holding[]> => ((await s.get<{ groups: { holdings: Holding[] }[] }>('/api/finance/holdings', as)).groups.flatMap((group) => group.holdings))
  const review = async (as: As = s.signedIn) => (await s.get<{ items: { id: string; kind: string }[] }>('/api/review', as)).items.filter((item) => item.kind.startsWith('finance.us-'))
  const mail = (fixture: { from: string; subject: string; text?: string }, n: number) => ({ ...fixture, messageId: `made-up-${n}` })
  return { ...s, holdings, review, mail }
}

test('an SIP instalment makes the Member\'s own Private US stocks Account and a Holding of its ticker; the rupees paid are its cost, the dollar cost worked out and said so (HLD-7, HLD-17)', async () => {
  const s = await start()
  await s.arrives(s.mail(indmoneyUsSip.fixtures[0]!, 1))
  const [holding] = await s.holdings()
  expect(holding).toMatchObject({ name: 'MUPX', units: '0.112947', account: 'INDmoney US stocks', returns: { costMinor: 200_000, unknownUnits: null, derived: true } })
  const accounts = (await s.get<{ accounts: { name: string; kind: string; currency: string; private: boolean }[] }>('/api/finance/accounts')).accounts
  expect(accounts.find((account) => account.name === 'INDmoney US stocks')).toMatchObject({ kind: 'investment', currency: 'USD', private: true })
  const { transactions } = await s.get<{ transactions: { kind: string; amountMinor: number; currency: string; note: string | null }[] }>(`/api/finance/holdings/${holding!.id}/transactions`)
  expect(transactions).toEqual([expect.objectContaining({ kind: 'buy', amountMinor: 200_000, currency: 'INR', note: expect.stringContaining('dollar cost') })])
  // Ravi sees none of it.
  expect(await s.holdings(s.asRavi)).toEqual([])
})

test('the same SIP instalment read twice (its order id) is one Transaction', async () => {
  const s = await start()
  await s.arrives(s.mail(indmoneyUsSip.fixtures[0]!, 1))
  await s.arrives(s.mail(indmoneyUsSip.fixtures[0]!, 2))
  expect((await s.holdings()).map((holding) => holding.units)).toEqual(['0.112947'])
})

test('a buy names a company: never matched by guessing; the Member says its ticker once, and the next buy of it goes by itself (HLD-7)', async () => {
  const s = await start()
  await s.arrives(s.mail(indmoneyUsBuy.fixtures[0]!, 1))
  expect(await s.holdings()).toEqual([])
  const [item] = await s.review()
  expect(item).toMatchObject({ kind: 'finance.us-ticker' })
  expect(await s.get(`/api/finance/investments/review/${item!.id}`)).toEqual({ id: item!.id, kind: 'finance.us-ticker', company: 'Made-up Robotics Inc', units: '0.134005', amountMinor: 2513, currency: 'USD' })
  // Not a ticker: refused, nothing changes.
  expect((await s.app.request(`/api/finance/investments/review/${item!.id}`, s.signedIn(jsonInit('POST', { ticker: 'not a ticker' })))).status).toBe(400)
  expect((await s.app.request(`/api/finance/investments/review/${item!.id}`, s.signedIn(jsonInit('POST', { ticker: 'MURB' })))).status).toBe(200)
  expect(await s.review()).toEqual([])
  expect((await s.holdings()).map(({ name, units }) => ({ name, units }))).toEqual([{ name: 'MURB', units: '0.134005' }])
  // The same company again: placed on its own, through what the Member said.
  await s.arrives(s.mail({ ...indmoneyUsBuy.fixtures[0]!, subject: 'BUY order again' }, 2))
  expect(await s.review()).toEqual([])
  expect((await s.holdings()).map((holding) => holding.units)).toEqual(['0.26801'])
  // Another Member cannot answer Asha's item.
  await s.arrives(s.mail(indmoneyUsBuy.fixtures[1]!, 3))
  const [other] = await s.review()
  expect((await s.app.request(`/api/finance/investments/review/${other!.id}`, s.asRavi(jsonInit('POST', { ticker: 'EXSC' })))).status).toBe(404)
})

test('a buy of a company whose ticker an SIP made known is still asked: a ticker is never guessed from a name', async () => {
  const s = await start()
  await s.arrives(s.mail(indmoneyUsSip.fixtures[1]!, 1))
  await s.arrives(s.mail(indmoneyUsBuy.fixtures[1]!, 2))
  expect((await s.review()).map((item) => item.kind)).toEqual(['finance.us-ticker'])
})

test('a deposit links the savings debit it names to the US stocks Account as a Transfer; none to be found waits in Review (TXN-18)', async () => {
  const s = await start()
  // The US stocks Account exists once an SIP has been read.
  await s.arrives(s.mail(indmoneyUsSip.fixtures[0]!, 1))
  const finance: Kysely<any> = s.db // Finance's tables are not in the core's type
  const savings = newId()
  await finance.insertInto('account').values({ id: savings, name: 'Made-up savings', kind: 'savings', institution: 'HDFC Bank', currency: 'INR', owner_id: s.ashaPerson, private: 0, in_totals: 1, proposed_for: null }).execute()
  await finance.insertInto('account_identifier').values({ id: newId(), account_id: savings, type: 'account', value: '00009918', holder_id: null }).execute()
  const debit = newId()
  const today = new Date(s.clock.now).toISOString().slice(0, 10)
  await finance.insertInto('transaction').values({ id: debit, account_id: savings, on_date: today, at_time: null, amount_minor: 2_501_700, currency: 'INR', direction: 'debit', description: 'MADE-UP REMITTANCE', spender_id: s.ashaPerson, notes: null, status: 'provisional', original_amount_minor: null, original_currency: null, reference: null, refund_of: null, payee_id: null, alias_id: null, category_id: null }).execute()
  await s.arrives(s.mail(indmoneyUsDeposit.fixtures[0]!, 2))
  const transfers = await finance.selectFrom('transfer').innerJoin('account', 'account.id', 'transfer.to_account_id').select(['transfer.debit_id', 'transfer.credit_id', 'account.name']).execute()
  expect(transfers).toEqual([{ debit_id: debit, credit_id: null, name: 'INDmoney US stocks' }])
  // The second deposit's savings account is none of Asha's: it waits for her.
  await s.arrives(s.mail(indmoneyUsDeposit.fixtures[1]!, 3))
  expect((await s.review()).map((item) => item.kind)).toEqual(['finance.us-deposit'])
})

test('a month\'s dividends are kept on the US stocks Account, in dollars, on the month\'s last day', async () => {
  const s = await start()
  await s.arrives(s.mail(indmoneyUsSip.fixtures[0]!, 1))
  await s.arrives(s.mail(indmoneyUsDividends.fixtures[1]!, 2))
  const rows = await s.seen(s.ashaPerson, 'investment_transaction')
  // November, read in December 2026.
  expect(rows.filter((row) => row.kind === 'dividend')).toEqual([expect.objectContaining({ instrument_id: null, amount_minor: 1209, currency: 'USD', on_date: '2026-11-30', source: 'email' })])
})

test('an opening position, entered by hand for what was held before the emails (the holdings report is not read), adds its units; its cost may be left out and given later (HLD-7, HLD-17)', async () => {
  const s = await start()
  await s.arrives(s.mail(indmoneyUsSip.fixtures[0]!, 1))
  const account = (await s.get<{ accounts: { id: string; name: string }[] }>('/api/finance/accounts')).accounts.find((one) => one.name === 'INDmoney US stocks')!
  const open = (body: unknown, as: As = s.signedIn) => s.app.request('/api/finance/holdings/opening', as(jsonInit('POST', body)))
  expect((await open({ accountId: account.id, ticker: 'MUPX', units: '1.5', onDate: '2026-01-15' })).status).toBe(201)
  const [holding] = await s.holdings()
  expect(holding).toMatchObject({ name: 'MUPX', units: '1.612947', returns: { costMinor: 200_000, unknownUnits: '1.5' } })
  // $150.00 for those 1.5 shares, given later: in rupees at that day's rate (made up), so a rate must be known.
  const rates: Kysely<any> = s.db // Finance's tables are not in the core's type
  await rates.insertInto('fx_rate').values({ id: newId(), currency: 'USD', on_date: '2026-01-14', rate: '87.1307', source: 'rbi' }).execute()
  expect((await s.app.request(`/api/finance/holdings/${holding!.id}/cost`, s.signedIn(jsonInit('PUT', { onDate: '2026-01-15', amountMinor: 15_000 })))).status).toBe(204)
  expect((await s.holdings())[0]).toMatchObject({ units: '1.612947', returns: { unknownUnits: null, costMinor: 200_000 + 1_306_961 } })
  // Refused: not a ticker, units that are not a number, an Account the Member does not see.
  expect((await open({ accountId: account.id, ticker: 'not one', units: '1', onDate: '2026-01-15' })).status).toBe(400)
  expect((await open({ accountId: account.id, ticker: 'MUPX', units: 'many', onDate: '2026-01-15' })).status).toBe(400)
  expect((await open({ accountId: account.id, ticker: 'MUPX', units: '1', onDate: '2026-01-15' }, s.asRavi)).status).toBe(404)
})
