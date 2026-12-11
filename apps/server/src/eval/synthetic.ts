import { randomBytes } from 'node:crypto'
import { newId } from '../core/db/id.ts'
import { SafeError } from '../core/safe-error.ts'
import type { Database, Db } from '../core/db/open.ts'
import { viewerOf } from '../core/people/viewer.ts'
import type { Visibility, Writer } from '../core/visibility/visibility.ts'
import { accountKinds, type Tables as FinanceTables } from '../areas/finance/schema/tables.ts'
import { setOf } from '../areas/finance/statements/holdings.ts'
import seedFile from './almirah.json' with { type: 'json' }

// The synthetic Almirah (ASK-26): an invented family, read from one plain data file (`almirah.json`), loaded into a fresh
// server for Ask's eval and for a demo. Members are made the way a family makes them, through setup and invites, each with
// a password made for this load alone (review finding 1); the Finance records are written through the first Member's
// Writer, as routes and imports write them, so every rule of visibility and every trigger holds (review finding 14).
// Every value in the file is made up.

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
 * Loads `data` into a server nobody has set up (its app, database and the app's Visibility): its first Person sets it up with `setupPassword`, the others join by invite.
 * Refuses a database that already has a Member. Returns each Person's session, id and password, by the file's key: the
 * passwords are made here, shown once by whoever loads it, and kept nowhere but as the sign-in's hashes.
 */
export async function loadSynthetic({ app, db, visibility }: { app: App; db: Db; visibility: Visibility }, setupPassword: string, data: Seed = seed) {
  if (await db.selectFrom('member').select('id').limit(1).executeTakeFirst()) throw new SafeError('This Almirah already has a Member: the synthetic Almirah loads only into a fresh one.')
  const [first, ...others] = data.people
  if (!first) throw new SafeError('The file names no people.')
  const passwords = Object.fromEntries(data.people.map((person) => [person.key, randomBytes(15).toString('base64url')]))
  const unlocked = await (await app.request('/setup', { method: 'POST', body: new URLSearchParams({ setupPassword }) })).text()
  const token = /name="token" value="([0-9a-f]{32})"/.exec(unlocked)?.[1]
  if (!token) throw new SafeError('Setup did not open: is the setup password right?')
  const sessions: Record<string, SignedIn> = {}
  sessions[first.key] = withCookie(
    await app.request('/setup', { method: 'POST', body: new URLSearchParams({ token, almirahName: data.almirah.name, homeCurrency: data.almirah.homeCurrency, name: first.name, email: first.email, password: passwords[first.key]! }) }),
  )
  const inviter = sessions[first.key]!
  for (const person of others) {
    const password = passwords[person.key]!
    const invite: { link?: string } = await (await app.request('/api/invites', inviter(json('POST', { server: 'https://almirah.example.test', role: person.role })))).json()
    if (!invite.link) throw new SafeError(`Inviting ${person.name} failed.`)
    await app.request('/api/invites/accept', json('POST', { token: new URL(invite.link).searchParams.get('token'), name: person.name, email: person.email, password }))
    const origin = 'http://almirah.example.test'
    sessions[person.key] = withCookie(await app.request(`${origin}/api/auth/sign-in/email`, { ...json('POST', { email: person.email, password }), headers: { 'content-type': 'application/json', origin } }))
  }
  const members = await db.selectFrom('member').select(['personId', 'email', 'role']).execute()
  const memberOf = (email: string) => members.find((member) => member.email === email) ?? fail(`${email} did not join.`)
  const personOf = Object.fromEntries(data.people.map((person) => [person.key, memberOf(person.email).personId]))
  const writer = visibility.scoped<Tables>(await viewerOf(db, memberOf(first.email)))
  await writer.transaction((write) => finance(write, data, personOf))
  return { sessions, persons: personOf, passwords }
}

type Tables = FinanceTables & Pick<Database, 'capture'>

/** Writes the file's Finance records, as captured and categorised, as the first Member. */
async function finance(write: Writer<Tables>, data: Seed, personOf: Record<string, string>) {
  const accounts = new Map<string, { id: string; owner: string | null; private: boolean }>()
  for (const account of data.accounts) {
    const id = newId()
    const owner = account.owner === null ? null : personOf[account.owner]!
    const isPrivate = 'private' in account && account.private === true
    accounts.set(account.key, { id, owner, private: isPrivate })
    await write.insert('account', { id, name: account.name, kind: oneOf(accountKinds, account.kind, 'An Account kind'), institution: null, currency: 'INR', owner_id: owner, private: isPrivate ? 1 : 0, in_totals: 1, proposed_for: null })
    if (account.balance) await write.insert('balance_snapshot', { id: newId(), account_id: id, on_date: account.balance[0]!, amount_minor: minorOf(account.balance[1]!), source: 'member' })
  }
  const accountOf = (key: string) => accounts.get(key) ?? fail(`No account ${key}.`)

  const categories = new Map((await write.selectFrom('category').select(['id', 'builtin']).execute()).map((row) => [row.builtin, row.id]))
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
      await write.insert('payee', { id, name, kind, category_id: null, suggested_id: null, named_by: 'code', held_for: null, owner_id: side, private: side ? 1 : 0 })
      payees.set(key, id)
    }
    return payees.get(key)!
  }
  const transaction = async (t: { date: string; account: string; amount: string; direction?: string; payee?: string; category?: string }) => {
    const account = accountOf(t.account)
    const id = newId()
    await write.insert(
      'transaction',
      {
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
      },
    )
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
    await write.insert('transfer', { id: newId(), debit_id: debit, credit_id: credit, to_account_id: accountOf(t.to).id, linked_by: 'member' })
  }
  // A statement is read from a Document's Capture: the Capture stands for the uploaded file, already read.
  for (const s of data.statements) {
    const account = accountOf(s.account)
    const capture = newId()
    await write.insert('capture', { id: capture, kind: 'document', person_id: account.owner, private: account.private ? 1 : 0, source: 'upload', raw_text: '', fields: null, produced_by: null, status: 'merged' })
    await write.insert('statement', { id: newId(), capture_id: capture, rule: 'synthetic', account_id: account.id, from_date: s.from, to_date: s.to, opening_minor: 0, closing_minor: minorOf(s.closing), gap_minor: 0 })
  }
  for (const bill of data.bills) {
    const id = newId()
    const cycles = bill.cycles.map(([due = '', expected = '', status = '']) => ({ due, expected, status: oneOf(CYCLE_STATUSES, status, 'A Cycle status') }))
    await write.insert(
      'bill',
      {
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
      },
    )
    for (const { due, expected, status } of cycles) {
      await write.insert('cycle', { id: newId(), bill_id: id, due_on: due, scheduled_on: due, expected_minor: minorOf(expected), status, transaction_id: null })
    }
  }
  // Each Account's Holdings on a day are one set, written as a statement's are: its value theirs, with a Balance snapshot of it.
  const sets = new Map<string, typeof data.holdings>()
  for (const h of data.holdings) sets.set(`${h.account}|${h.on}`, [...(sets.get(`${h.account}|${h.on}`) ?? []), h])
  for (const [key, held] of sets) {
    const holdings = held.map((h) => ({ isin: h.isin, name: h.name, assetClass: oneOf(ASSET_CLASSES, h.assetClass, 'An asset class'), units: h.units, valueMinor: minorOf(h.value) }))
    await setOf(write, accountOf(held[0]!.account).id, { onDate: held[0]!.on, valueMinor: holdings.reduce((sum, h) => sum + h.valueMinor, 0), holdings }, { documentId: null, hash: `synthetic:${key}` }, null)
  }
  // Each price as a feed would have kept it.
  for (const h of data.holdings) {
    const price = 'price' in h ? h.price : undefined
    if (!price) continue
    const instrument = await write.selectFrom('instrument').select('id').where('isin', '=', h.isin).executeTakeFirstOrThrow()
    await write.insert('price', { id: newId(), instrument_id: instrument.id, on_date: price[0]!, price: price[1]!, source: 'nse' })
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
