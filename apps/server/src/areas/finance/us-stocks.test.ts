import type { Kysely } from 'kysely'
import { expect, test } from 'vitest'
import { newId } from '../../core/db/id.ts'
import { jsonInit, startWithAlerts } from '../../test-support.ts'
import { indmoneyUsBuy } from './parsers/indmoney-us-buy.ts'
import { indmoneyUsDeposit } from './parsers/indmoney-us-deposit.ts'
import { indmoneyUsDividends } from './parsers/indmoney-us-dividends.ts'
import { indmoneyUsSip } from './parsers/indmoney-us-sip.ts'

// HLD-7: US stocks from INDmoney's emails, as investment Transactions on the Member's own Private US stocks Account, with
// Holdings worked out from them. Every email here is a made-up fixture in INDmoney's wording.

type As = Awaited<ReturnType<typeof startWithAlerts>>['signedIn']
type Not = { not: string }
interface Returns { units: string; cost: { minor: number; unknownUnits: string | null } | Not; gain: { minor: number } | Not; xirr: { rate: number; excluding: string | null } | Not; derived: boolean }
interface Holding { id: string; name: string; units: string; account: string; onDate: string; returns: Returns }

async function start() {
  const s = await startWithAlerts()
  await s.app.request('/api/sources/senders', s.signedIn(jsonInit('POST', { address: 'transactions.indmoney.com', area: 'finance' })))
  const finance: Kysely<any> = s.db // Finance's tables are not in the core's type
  const answer = async (as: As = s.signedIn) => s.get<{ groups: { holdings: Holding[] }[]; unchecked: number }>('/api/finance/holdings', as)
  const holdings = async (as: As = s.signedIn): Promise<Holding[]> => (await answer(as)).groups.flatMap((group) => group.holdings)
  const review = async (as: As = s.signedIn) => (await s.get<{ items: { id: string; kind: string }[] }>('/api/review', as)).items.filter((item) => item.kind.startsWith('finance.us-'))
  const mail = (fixture: { from: string; subject: string; text?: string }, n: number) => ({ ...fixture, messageId: `made-up-${n}` })
  /** An INDmoney US-dollar investment Account, made directly: of a Person (Private or not) or of the Almirah. */
  const usAccount = async (ownerId: string | null, isPrivate: boolean, name = 'Made-up US account') => {
    const id = newId()
    await finance.insertInto('account').values({ id, name, kind: 'investment', institution: 'INDmoney', currency: 'USD', owner_id: ownerId, private: isPrivate ? 1 : 0, in_totals: 1, proposed_for: null }).execute()
    return id
  }
  const rate = (day: string, value: string) => finance.insertInto('fx_rate').values({ id: newId(), currency: 'USD', on_date: day, rate: value, source: 'rbi' }).execute()
  const decide = (id: string, body: unknown, as: As = s.signedIn) => s.app.request(`/api/finance/investments/review/${id}`, as(jsonInit('POST', body)))
  return { ...s, finance, answer, holdings, review, mail, usAccount, rate, decide }
}

test('an SIP instalment makes the Member\'s own Private US stocks Account and a Holding of its ticker; the rupees paid are its cost, the dollar cost worked out and said so (HLD-7, HLD-17)', async () => {
  const s = await start()
  await s.arrives(s.mail(indmoneyUsSip.fixtures[0]!, 1))
  const [holding] = await s.holdings()
  expect(holding).toMatchObject({ name: 'MUPX', units: '0.112947', account: 'INDmoney US stocks', returns: { cost: { minor: 200_000, unknownUnits: null }, derived: true } })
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

test('a trade goes only on an Account its Member owns that is Private: with only a shared or an Almirah one, nothing is placed until the Member places it there (review finding 1)', async () => {
  for (const owner of ['asha', 'almirah'] as const) {
    const s = await start()
    const shared = await s.usAccount(owner === 'asha' ? s.ashaPerson : null, false)
    await s.arrives(s.mail(indmoneyUsSip.fixtures[0]!, 1))
    // Nothing on the shared Account, which Ravi sees; Asha is asked.
    expect(await s.holdings(s.asRavi)).toEqual([])
    const [item] = await s.review()
    expect(item).toMatchObject({ kind: 'finance.us-shared' })
    expect(await s.get(`/api/finance/investments/review/${item!.id}`)).toMatchObject({ kind: 'finance.us-shared', account: { id: shared, name: 'Made-up US account' } })
    // Ravi cannot place it; Asha can, and then it is on the Account others see.
    expect((await s.decide(item!.id, { place: true }, s.asRavi)).status).toBe(404)
    expect((await s.decide(item!.id, { place: true })).status).toBe(200)
    expect((await s.holdings(s.asRavi)).map((holding) => holding.account)).toEqual(['Made-up US account'])
  }
})

test('with a Private Account of the Member\'s own beside a shared one, a trade goes on the Private one without asking (review finding 1)', async () => {
  const s = await start()
  await s.usAccount(s.ashaPerson, false, 'Made-up shared US account')
  await s.usAccount(s.ashaPerson, true, 'Made-up own US account')
  await s.arrives(s.mail(indmoneyUsSip.fixtures[0]!, 1))
  expect(await s.review()).toEqual([])
  expect((await s.holdings()).map((holding) => holding.account)).toEqual(['Made-up own US account'])
  expect(await s.holdings(s.asRavi)).toEqual([])
})

test('a buy names a company: never matched by guessing; the Member says its ticker once, and the next buy of it goes by itself (HLD-7)', async () => {
  const s = await start()
  await s.arrives(s.mail(indmoneyUsBuy.fixtures[0]!, 1))
  expect(await s.holdings()).toEqual([])
  const [item] = await s.review()
  expect(item).toMatchObject({ kind: 'finance.us-ticker' })
  expect(await s.get(`/api/finance/investments/review/${item!.id}`)).toEqual({ id: item!.id, kind: 'finance.us-ticker', company: 'Made-up Robotics Inc', units: '0.134005', amountMinor: 2513, currency: 'USD', account: null })
  // Not a ticker: refused, nothing changes.
  expect((await s.decide(item!.id, { ticker: 'not a ticker' })).status).toBe(400)
  expect((await s.decide(item!.id, { ticker: 'MURB' })).status).toBe(200)
  expect(await s.review()).toEqual([])
  expect((await s.holdings()).map(({ name, units }) => ({ name, units }))).toEqual([{ name: 'MURB', units: '0.134005' }])
  // The same company again: placed on its own, through what the Member said.
  await s.arrives(s.mail({ ...indmoneyUsBuy.fixtures[0]!, subject: 'BUY order again' }, 2))
  expect(await s.review()).toEqual([])
  expect((await s.holdings()).map((holding) => holding.units)).toEqual(['0.26801'])
  // Another Member cannot answer Asha's item.
  await s.arrives(s.mail(indmoneyUsBuy.fixtures[1]!, 3))
  const [other] = await s.review()
  expect((await s.decide(other!.id, { ticker: 'EXSC' }, s.asRavi)).status).toBe(404)
})

test('a ticker answer is the Member\'s own: another Member\'s buy of the same company is still asked (review finding 2)', async () => {
  const s = await start()
  await s.connect(s.asRavi, 'ravi@example.test')
  await s.arrives(s.mail(indmoneyUsBuy.fixtures[0]!, 1))
  const [item] = await s.review()
  expect((await s.decide(item!.id, { ticker: 'MURB' })).status).toBe(200)
  await s.arrives(s.mail(indmoneyUsBuy.fixtures[0]!, 2), 'ravi@example.test')
  expect((await s.review(s.asRavi)).map((one) => one.kind)).toEqual(['finance.us-ticker'])
  expect(await s.holdings(s.asRavi)).toEqual([])
})

test('a name the Member has answered with two tickers is ambiguous, and asks again (review finding 2)', async () => {
  const s = await start()
  await s.arrives(s.mail(indmoneyUsBuy.fixtures[0]!, 1))
  await s.arrives(s.mail({ ...indmoneyUsBuy.fixtures[0]!, subject: 'second' }, 2))
  const [first, second] = await s.review()
  expect((await s.decide(first!.id, { ticker: 'MURB' })).status).toBe(200)
  expect((await s.decide(second!.id, { ticker: 'MURC' })).status).toBe(200)
  await s.arrives(s.mail({ ...indmoneyUsBuy.fixtures[0]!, subject: 'third' }, 3))
  expect((await s.review()).map((one) => one.kind)).toEqual(['finance.us-ticker'])
})

test('a ticker answer is kept only once its buy can be placed: an Account made shared meanwhile refuses it, and nothing is kept (review finding 2)', async () => {
  const s = await start()
  await s.arrives(s.mail(indmoneyUsBuy.fixtures[0]!, 1))
  const [item] = await s.review()
  const account = (await s.get<{ accounts: { id: string; name: string }[] }>('/api/finance/accounts')).accounts.find((one) => one.name === 'INDmoney US stocks')!
  expect((await s.app.request(`/api/finance/accounts/${account.id}`, s.signedIn(jsonInit('PATCH', { private: false })))).status).toBe(200)
  expect((await s.decide(item!.id, { ticker: 'MURB' })).status).toBe(409)
  expect(await s.holdings()).toEqual([])
  expect(await s.seen(s.ashaPerson, 'instrument_alias')).toEqual([])
})

test('a buy of a company whose ticker an SIP made known is still asked: a ticker is never guessed from a name', async () => {
  const s = await start()
  await s.arrives(s.mail(indmoneyUsSip.fixtures[1]!, 1))
  await s.arrives(s.mail(indmoneyUsBuy.fixtures[1]!, 2))
  expect((await s.review()).map((item) => item.kind)).toEqual(['finance.us-ticker'])
})

/** A savings or other Account of Asha's ending in `digits`, with a debit of the made-up deposit's rupees today. */
async function debitOn(s: Awaited<ReturnType<typeof start>>, kind: string, digits: string) {
  const account = newId()
  await s.finance.insertInto('account').values({ id: account, name: `Made-up ${kind} ${digits}`, kind, institution: 'HDFC Bank', currency: 'INR', owner_id: s.ashaPerson, private: 0, in_totals: 1, proposed_for: null }).execute()
  await s.finance.insertInto('account_identifier').values({ id: newId(), account_id: account, type: 'account', value: `0000${digits}`, holder_id: null }).execute()
  const debit = newId()
  const today = new Date(s.clock.now).toISOString().slice(0, 10)
  await s.finance.insertInto('transaction').values({ id: debit, account_id: account, on_date: today, at_time: null, amount_minor: 2_501_700, currency: 'INR', direction: 'debit', description: 'MADE-UP REMITTANCE', spender_id: s.ashaPerson, notes: null, status: 'provisional', original_amount_minor: null, original_currency: null, reference: null, refund_of: null, payee_id: null, alias_id: null, category_id: null }).execute()
  return debit
}

const transfers = (s: Awaited<ReturnType<typeof start>>) => s.finance.selectFrom('transfer').innerJoin('account', 'account.id', 'transfer.to_account_id').select(['transfer.debit_id', 'transfer.credit_id', 'account.name']).execute()

test('a deposit links the savings debit it names to the US stocks Account as a Transfer; none to be found waits in Review (TXN-18)', async () => {
  const s = await start()
  await s.arrives(s.mail(indmoneyUsSip.fixtures[0]!, 1))
  const debit = await debitOn(s, 'savings', '9918')
  await s.arrives(s.mail(indmoneyUsDeposit.fixtures[0]!, 2))
  expect(await transfers(s)).toEqual([{ debit_id: debit, credit_id: null, name: 'INDmoney US stocks' }])
  // The second deposit's savings account is none of Asha's: it waits for her.
  await s.arrives(s.mail(indmoneyUsDeposit.fixtures[1]!, 3))
  expect((await s.review()).map((item) => item.kind)).toEqual(['finance.us-deposit'])
})

test('a deposit is linked only to a savings Account\'s debit, and its remittance id once: read again, it takes no second debit (review finding 9)', async () => {
  const s = await start()
  await s.arrives(s.mail(indmoneyUsSip.fixtures[0]!, 1))
  // A wallet ending in the same digits, with the same amount: not where a remittance comes from.
  await debitOn(s, 'wallet', '9918')
  const first = await debitOn(s, 'savings', '9918')
  await s.arrives(s.mail(indmoneyUsDeposit.fixtures[0]!, 2))
  expect(await transfers(s)).toEqual([{ debit_id: first, credit_id: null, name: 'INDmoney US stocks' }])
  // The same remittance under a new message id, with another savings debit of its amount in reach: nothing more is linked.
  await debitOn(s, 'savings', '9918')
  await s.arrives(s.mail(indmoneyUsDeposit.fixtures[0]!, 3))
  expect(await transfers(s)).toHaveLength(1)
  expect(await s.review()).toEqual([])
})

test('a month\'s dividends are kept on the US stocks Account, in dollars, on the month\'s last day', async () => {
  const s = await start()
  await s.arrives(s.mail(indmoneyUsSip.fixtures[0]!, 1))
  await s.arrives(s.mail(indmoneyUsDividends.fixtures[1]!, 2))
  const rows = await s.seen(s.ashaPerson, 'investment_transaction')
  // November, read in December 2026.
  expect(rows.filter((row) => row.kind === 'dividend')).toEqual([expect.objectContaining({ instrument_id: null, amount_minor: 1209, currency: 'USD', on_date: '2026-11-30', source: 'email' })])
})

test('Holdings worked out from emails say so and show no XIRR until the Member confirms their units; then the XIRR says it leaves out dividends kept on the Account (review findings 3, 14)', async () => {
  const s = await start()
  await s.arrives(s.mail(indmoneyUsSip.fixtures[0]!, 1))
  const instrument = (await s.finance.selectFrom('instrument').select('id').where('ticker', '=', 'MUPX').executeTakeFirstOrThrow()).id
  await s.finance.insertInto('price').values({ id: newId(), instrument_id: instrument, on_date: '2026-12-04', price: '20.00', source: 'tiingo' }).execute()
  await s.rate('2026-12-04', '87.0000')
  const [before] = await s.holdings()
  // 0.112947 × $20.00 × ₹87.00 = ₹196.53; it cost ₹2,000.00.
  expect(before!.returns).toMatchObject({ units: 'unchecked', gain: { minor: 19_653 - 200_000 }, xirr: { not: 'Not shown until the units are confirmed.' } })
  expect((await s.answer()).unchecked).toBe(1)
  expect((await s.get<{ unchecked: number }>('/api/finance/net-worth')).unchecked).toBe(1)
  // Units other than the ones shown are not confirmed.
  const confirm = (body: unknown) => s.app.request(`/api/finance/holdings/${before!.id}/confirm`, s.signedIn(jsonInit('POST', body)))
  expect((await confirm({ units: '0.2', onDate: before!.onDate })).status).toBe(409)
  expect((await confirm({ units: '0.112947', onDate: before!.onDate })).status).toBe(204)
  const [after] = await s.holdings()
  expect(after!.returns).toMatchObject({ units: 'confirmed', xirr: { excluding: 'dividends kept on the Account' } })
  expect((await s.answer()).unchecked).toBe(0)
  // A later trade is from an email again: not checked until confirmed.
  await s.arrives(s.mail(indmoneyUsSip.fixtures[1]!, 2))
  await s.arrives(s.mail({ ...indmoneyUsSip.fixtures[0]!, text: indmoneyUsSip.fixtures[0]!.text!.replace('2026-03-02', '2026-04-02').replace('IND-3-1077713-SIP', 'IND-3-1077714-SIP') }, 3))
  expect((await s.holdings()).find((holding) => holding.name === 'MUPX')!.returns.units).toBe('unchecked')
})

test('an opening position, entered by hand for what was held before the emails (the holdings report is not read), adds its units; its cost may be left out and given later (HLD-7, HLD-17)', async () => {
  const s = await start()
  await s.arrives(s.mail(indmoneyUsSip.fixtures[0]!, 1))
  const account = (await s.get<{ accounts: { id: string; name: string }[] }>('/api/finance/accounts')).accounts.find((one) => one.name === 'INDmoney US stocks')!
  const open = (body: unknown, as: As = s.signedIn) => s.app.request('/api/finance/holdings/opening', as(jsonInit('POST', body)))
  expect((await open({ accountId: account.id, ticker: 'MUPX', units: '1.5', onDate: '2026-01-15' })).status).toBe(201)
  const [holding] = await s.holdings()
  expect(holding).toMatchObject({ name: 'MUPX', units: '1.612947', returns: { cost: { minor: 200_000, unknownUnits: '1.5' } } })
  // $150.00 for those 1.5 shares, given later: in rupees at that day's own rate (made up).
  await s.rate('2026-01-15', '87.1307')
  expect((await s.app.request(`/api/finance/holdings/${holding!.id}/cost`, s.signedIn(jsonInit('PUT', { units: '1.5', onDate: '2026-01-15', amountMinor: 15_000 })))).status).toBe(204)
  expect((await s.holdings())[0]).toMatchObject({ units: '1.612947', returns: { cost: { minor: 200_000 + 1_306_961, unknownUnits: null } } })
  // Refused: not a ticker, units that are not a number, an Account the Member does not see.
  expect((await open({ accountId: account.id, ticker: 'not one', units: '1', onDate: '2026-01-15' })).status).toBe(400)
  expect((await open({ accountId: account.id, ticker: 'MUPX', units: 'many', onDate: '2026-01-15' })).status).toBe(400)
  expect((await open({ accountId: account.id, ticker: 'MUPX', units: '1', onDate: '2026-01-15' }, s.asRavi)).status).toBe(404)
})

test('one opening position per Account and Instrument: sent again it replaces the first, and it must come before the first recorded trade (review finding 7)', async () => {
  const s = await start()
  await s.arrives(s.mail(indmoneyUsSip.fixtures[0]!, 1))
  const account = (await s.get<{ accounts: { id: string; name: string }[] }>('/api/finance/accounts')).accounts.find((one) => one.name === 'INDmoney US stocks')!
  const open = (body: unknown) => s.app.request('/api/finance/holdings/opening', s.signedIn(jsonInit('POST', body)))
  expect((await open({ accountId: account.id, ticker: 'MUPX', units: '1.5', onDate: '2026-01-15' })).status).toBe(201)
  expect((await open({ accountId: account.id, ticker: 'MUPX', units: '1.5', onDate: '2026-01-15' })).status).toBe(201)
  expect((await s.holdings())[0]!.units).toBe('1.612947')
  // The SIP was on 2026-03-02: an opening position on or after it is refused.
  expect((await open({ accountId: account.id, ticker: 'MUPX', units: '2', onDate: '2026-03-02' })).status).toBe(409)
  expect((await s.holdings())[0]!.units).toBe('1.612947')
})

test('a dollar cost takes that day\'s own rate: a weekend or a weekday between two kept rates takes the last one before; a weekday with none yet is not known (review finding 13)', async () => {
  const s = await start()
  await s.arrives(s.mail(indmoneyUsSip.fixtures[0]!, 1))
  const account = (await s.get<{ accounts: { id: string; name: string }[] }>('/api/finance/accounts')).accounts.find((one) => one.name === 'INDmoney US stocks')!
  const open = (onDate: string) => s.app.request('/api/finance/holdings/opening', s.signedIn(jsonInit('POST', { accountId: account.id, ticker: 'MUPX', units: '1.5', onDate, amountMinor: 15_000 })))
  const cost = async () => (await s.holdings())[0]!.returns.cost
  await s.rate('2026-01-09', '87.1307')
  // Monday 2026-01-12, no rate for it and none after: not known.
  await open('2026-01-12')
  expect(await cost()).toEqual({ minor: 200_000, unknownUnits: '1.5' })
  // A rate for Tuesday: Monday lies between two kept rates, a holiday, so Friday's holds.
  await s.rate('2026-01-13', '88.0000')
  expect(await cost()).toEqual({ minor: 200_000 + 1_306_961, unknownUnits: null })
  // Saturday 2026-01-10 takes Friday's.
  await open('2026-01-10')
  expect(await cost()).toEqual({ minor: 200_000 + 1_306_961, unknownUnits: null })
})
