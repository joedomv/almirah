import type { Transaction } from 'kysely'
import { newId } from '../core/db/id.ts'
import { SafeError } from '../core/safe-error.ts'
import type { Database, Db } from '../core/db/open.ts'
import { accountKinds, type Tables as FinanceTables } from '../areas/finance/schema/tables.ts'
import seedFile from './almirah.json' with { type: 'json' }

// The synthetic Almirah (ASK-26): an invented family, read from one plain data file (`almirah.json`), loaded into a fresh
// server for Ask's eval and for a demo. Members are made the way a family makes them, through setup and invites; the
// Finance records are written as they would stand once captured. Every value in the file is made up.

export type Seed = typeof seedFile
export const seed: Seed = seedFile

type App = { request(input: string, init?: RequestInit): Response | Promise<Response> }
/** Adds a Member's session to a request. */
export type SignedIn = (init?: RequestInit) => RequestInit

const json = (method: string, body: unknown): RequestInit => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
const withCookie = (response: Response): SignedIn => {
  const cookie = response.headers.get('set-cookie')?.split(';')[0]
  if (!cookie) throw new SafeError('Signing in gave no session.')
  return (init = {}) => ({ ...init, headers: { ...Object.fromEntries(new Headers(init.headers)), cookie } })
}

/** Rupees as the file writes them ("2,45,678.91") in paise. */
export function minorOf(written: string): number {
  const match = /^(\d[\d,]*)\.(\d{2})$/.exec(written)
  if (!match) throw new SafeError(`Not an amount written as rupees and paise: ${written}`)
  return Number(match[1]!.replace(/,/g, '')) * 100 + Number(match[2])
}

/** `YYYY-MM` plus `n` months. */
const monthAfter = (month: string, n: number) => {
  const at = new Date(`${month}-01T00:00:00Z`)
  at.setUTCMonth(at.getUTCMonth() + n)
  return at.toISOString().slice(0, 7)
}

/**
 * Loads `data` into a server nobody has set up: its first Person sets it up with `setupPassword`, the others join by invite.
 * Refuses a database that already has a Member. Returns each Person's session and id, by the file's key.
 */
export async function loadSynthetic(app: App, db: Db, setupPassword: string, data: Seed = seed) {
  if (await db.selectFrom('member').select('id').limit(1).executeTakeFirst()) throw new SafeError('This Almirah already has a Member: the synthetic Almirah loads only into a fresh one.')
  const [first, ...others] = data.people
  if (!first) throw new SafeError('The file names no people.')
  const unlocked = await (await app.request('/setup', { method: 'POST', body: new URLSearchParams({ setupPassword }) })).text()
  const token = /name="token" value="([0-9a-f]{32})"/.exec(unlocked)?.[1]
  if (!token) throw new SafeError('Setup did not open: is the setup password right?')
  const sessions: Record<string, SignedIn> = {}
  sessions[first.key] = withCookie(
    await app.request('/setup', { method: 'POST', body: new URLSearchParams({ token, almirahName: data.almirah.name, homeCurrency: data.almirah.homeCurrency, name: first.name, email: first.email, password: first.password }) }),
  )
  const inviter = sessions[first.key]!
  for (const person of others) {
    const invite: { link?: string } = await (await app.request('/api/invites', inviter(json('POST', { server: 'https://almirah.example.test', role: person.role })))).json()
    if (!invite.link) throw new SafeError(`Inviting ${person.name} failed.`)
    await app.request('/api/invites/accept', json('POST', { token: new URL(invite.link).searchParams.get('token'), name: person.name, email: person.email, password: person.password }))
    const origin = 'http://almirah.example.test'
    sessions[person.key] = withCookie(await app.request(`${origin}/api/auth/sign-in/email`, { ...json('POST', { email: person.email, password: person.password }), headers: { 'content-type': 'application/json', origin } }))
  }
  const members = await db.selectFrom('member').select(['personId', 'email']).execute()
  const personOf = Object.fromEntries(data.people.map((person) => [person.key, members.find((member) => member.email === person.email)!.personId]))
  await db.transaction().execute(async (trx) => finance(trx, data, personOf))
  return { sessions, persons: personOf }
}

/** Writes the file's Finance records, as captured and categorised. */
async function finance(trx: Transaction<Database>, data: Seed, personOf: Record<string, string>) {
  const db = trx.withTables<{ [Table in keyof FinanceTables]: FinanceTables[Table] }>()
  const accounts = new Map<string, { id: string; owner: string | null; private: boolean }>()
  for (const account of data.accounts) {
    const id = newId()
    const owner = account.owner === null ? null : personOf[account.owner]!
    const isPrivate = 'private' in account && account.private === true
    accounts.set(account.key, { id, owner, private: isPrivate })
    await db.insertInto('account').values({ id, name: account.name, kind: oneOf(accountKinds, account.kind, 'An Account kind'), institution: null, currency: 'INR', owner_id: owner, private: isPrivate ? 1 : 0, in_totals: 1, proposed_for: null }).execute()
    if (account.balance) await db.insertInto('balance_snapshot').values({ id: newId(), account_id: id, on_date: account.balance[0]!, amount_minor: minorOf(account.balance[1]!), source: 'member' }).execute()
  }
  const accountOf = (key: string) => accounts.get(key) ?? fail(`No account ${key}.`)

  const categories = new Map((await db.selectFrom('category').select(['id', 'builtin']).execute()).map((row) => [row.builtin, row.id]))
  const categoryOf = (key: string) => categories.get(key) ?? fail(`No built-in Category ${key}.`)
  // A Private Account's Payees are its Owner's, on their side; every other Account's are the Almirah's shared ones.
  const payees = new Map<string, string>()
  const payeeOf = async (name: string, accountKey: string) => {
    const account = accountOf(accountKey)
    const side = account.private ? account.owner : null
    const key = `${name}|${side}`
    if (!payees.has(key)) {
      const id = newId()
      const kind = oneOf(PAYEE_KINDS, data.payees.find((payee) => payee.name === name)?.kind ?? 'business', 'A Payee kind')
      await db.insertInto('payee').values({ id, name, kind, category_id: null, suggested_id: null, named_by: 'code', held_for: null, owner_id: side, private: side ? 1 : 0 }).execute()
      payees.set(key, id)
    }
    return payees.get(key)!
  }
  const transaction = async (t: { date: string; account: string; amount: string; direction?: string; payee?: string; category?: string }) => {
    const account = accountOf(t.account)
    const id = newId()
    await db
      .insertInto('transaction')
      .values({
        id,
        account_id: account.id,
        on_date: t.date,
        at_time: null,
        amount_minor: minorOf(t.amount),
        currency: 'INR',
        direction: t.direction === 'credit' ? 'credit' : 'debit',
        description: t.payee ?? null,
        spender_id: t.direction === 'credit' ? null : account.owner,
        notes: null,
        status: 'confirmed',
        original_amount_minor: null,
        original_currency: null,
        reference: null,
        refund_of: null,
        payee_id: t.payee ? await payeeOf(t.payee, t.account) : null,
        alias_id: null,
        category_id: t.category ? categoryOf(t.category) : null,
      })
      .execute()
    return id
  }

  for (const line of data.monthly) {
    for (const [i, amount] of line.amounts.entries()) {
      await transaction({ ...line, amount, date: `${monthAfter(line.from, i)}-${String(line.day).padStart(2, '0')}` })
    }
  }
  for (const t of data.transactions) await transaction(t)
  for (const t of data.transfers) {
    const debit = await transaction({ date: t.date, account: t.from, amount: t.amount })
    const credit = await transaction({ date: t.date, account: t.to, amount: t.amount, direction: 'credit' })
    await db.insertInto('transfer').values({ id: newId(), debit_id: debit, credit_id: credit, to_account_id: accountOf(t.to).id, linked_by: 'member' }).execute()
  }
  // A statement is read from a Document's Capture: the Capture stands for the uploaded file, already read.
  for (const s of data.statements) {
    const account = accountOf(s.account)
    const capture = newId()
    await db.insertInto('capture').values({ id: capture, kind: 'document', person_id: account.owner, private: account.private ? 1 : 0, source: 'upload', raw_text: '', fields: null, produced_by: null, status: 'merged' }).execute()
    await db.insertInto('statement').values({ id: newId(), capture_id: capture, rule: 'synthetic', account_id: account.id, from_date: s.from, to_date: s.to, opening_minor: 0, closing_minor: minorOf(s.closing), gap_minor: 0 }).execute()
  }
  for (const bill of data.bills) {
    const id = newId()
    const cycles = bill.cycles.map(([due = '', expected = '', status = '']) => ({ due, expected, status: oneOf(CYCLE_STATUSES, status, 'A Cycle status') }))
    await db
      .insertInto('bill')
      .values({
        id,
        account_id: accountOf(bill.account).id,
        kind: oneOf(BILL_KINDS, bill.kind, 'A Bill kind'),
        name: bill.name,
        payee_id: 'payee' in bill && bill.payee ? await payeeOf(bill.payee, bill.account) : null,
        instruction: null,
        every: 'month',
        every_days: null,
        expected_minor: minorOf(bill.expected),
        fixed: 'fixed' in bill && bill.fixed ? 1 : 0,
        status: 'confirmed',
        first_due: cycles[0]?.due ?? null,
        rate_bp: 'rateBp' in bill ? bill.rateBp : null,
      })
      .execute()
    for (const { due, expected, status } of cycles) {
      await db.insertInto('cycle').values({ id: newId(), bill_id: id, due_on: due, scheduled_on: due, expected_minor: minorOf(expected), status, transaction_id: null }).execute()
    }
  }
  const sets = new Map<string, string>()
  for (const h of data.holdings) {
    const account = accountOf(h.account)
    const setKey = `${h.account}|${h.on}`
    if (!sets.has(setKey)) {
      sets.set(setKey, newId())
      await db.insertInto('holding_set').values({ id: sets.get(setKey)!, account_id: account.id, on_date: h.on, value_minor: 0, snapshot_id: null, document_id: null, statement_key: null, content_hash: `synthetic:${setKey}` }).execute()
    }
    const instrument = newId()
    const price = 'price' in h ? h.price : undefined
    await db.insertInto('instrument').values({ id: instrument, isin: h.isin, ticker: null, exchange: null, name: h.name, asset_class: oneOf(ASSET_CLASSES, h.assetClass, 'An asset class'), currency: 'INR', ...(price && { feed: 'nse' as const, named_from: 'nse' as const }) }).execute()
    await db.insertInto('holding').values({ id: newId(), set_id: sets.get(setKey)!, instrument_id: instrument, label: h.name, units: h.units, folio: null, value_minor: minorOf(h.value), invested_minor: null }).execute()
    if (price) await db.insertInto('price').values({ id: newId(), instrument_id: instrument, on_date: price[0]!, price: price[1]!, source: 'nse' }).execute()
  }
}

const fail = (message: string): never => {
  throw new SafeError(message)
}

const PAYEE_KINDS = ['person', 'business', 'unknown'] as const
const BILL_KINDS = ['payee', 'card', 'loan', 'interest'] as const
const CYCLE_STATUSES = ['open', 'paid', 'skipped'] as const
const ASSET_CLASSES = ['equity', 'mutual_fund', 'bond', 'other'] as const
/** A value the file gives that must be one of `known`: a file a person edited is checked, never trusted. */
const oneOf = <T extends string>(known: readonly T[], value: string, what: string): T => known.find((one) => one === value) ?? fail(`${what} must be one of ${known.join(', ')}, not "${value}".`)
