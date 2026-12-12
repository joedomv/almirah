import { newId } from '../../../core/db/id.ts'
import type { Scoped, Writer } from '../../../core/visibility/visibility.ts'
import type { IdentifierType, Tables } from '../schema/tables.ts'
import { exact } from '../prices/net-worth.ts'
import { valuer } from '../prices/valuation.ts'
import { assetClassOf, casReaders, readCas, type Cas, type CasHolding, type CasTransaction } from './cas.ts'
import { returnsFor } from '../investments.ts'
import { shifted } from '../parsers/alert.ts'
import { scaled } from '../returns.ts'
import { noted } from './reading.ts'
import { STATEMENT_CONFLICT, STATEMENT_HOLDER, STATEMENT_PRIVATE, STATEMENT_UNREAD, type Outcome, type StatementReader, type StatementSource, type StatementTables } from './statements.ts'
import { masked } from './statement.ts'

/** The Account all of a Person's mutual fund folios sit in (HLD-3). */
const MUTUAL_FUNDS = 'Mutual funds'

/** One statement set to write: an Account found, or the one to make, the day, the value, the Holdings. */
interface Planned {
  accountId: string | undefined
  name: string
  institution: string | null
  identifiers: [IdentifierType, string[]]
  onDate: string
  valueMinor: number
  holdings: CasHolding[]
  transactions: CasTransaction[]
  /** The statement's period's first day (review finding 4). */
  from: string
}

/** A depository CAS, as one kind of statement (HLD-5, HLD-8). */
export const casStatements: StatementReader = {
  name: 'depository CAS',
  recognises: ({ pages }) => casReaders().some((reader) => reader.recognises(pages)),
  read: ({ pages }) => {
    const reading = readCas(pages) ?? { unread: 'No depository\'s reader knows it.' }
    if ('unread' in reading) return reading
    return { record: (write, source) => recorded(write, reading.read, source) }
  },
}

/** Whether every word of a Person's name is among the holder's, in any case and spacing (HLD-9). */
const names = (holder: string | null, person: string | undefined) => {
  const words = (text: string) => text.toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean)
  const held = new Set(words(holder ?? ''))
  return person !== undefined && words(person).length > 0 && words(person).every((word) => held.has(word))
}

/**
 * A CAS's Holdings, each set in its Account (HLD-3, HLD-4), after every check and before any write:
 * - the same statement (the depository's statement id, or the same file) is never read twice, wherever its Accounts are now;
 * - a CAS uploaded by hand that names someone else waits for its uploader to say it is theirs;
 * - a statement goes on an existing Account only when everyone who sees the Account sees its Document (ADR 0003);
 * - another statement for a day an Account already has is not put over it unasked.
 * Each of the last three, once its Owner places the statement anyway, is in `source.allowed`.
 */
async function recorded(write: Writer<StatementTables>, cas: Cas, source: StatementSource): Promise<Outcome> {
  const key = cas.casId ? `${cas.depository}:${cas.casId}:${cas.from}:${cas.to}` : null
  const before = [...(await write.linked('holding_set', ['content_hash'], source.hash)), ...(key ? await write.linked('holding_set', ['statement_key'], key) : [])]
  if (before.length) return 'ignored'
  if (source.origin === 'upload' && !source.allowed.includes('holder')) {
    const person = await write.selectFrom('person').select('name').where('id', '=', source.ownerId).executeTakeFirst()
    if (!names(cas.holder, person?.name)) return { review: STATEMENT_HOLDER }
  }

  const planned: Planned[] = []
  for (const account of cas.demat) {
    const accountId = await ownAccount(write, source.ownerId, 'demat', [account.boId])
    if (!accountId && !account.holdings.length && !account.transactions.length) continue
    planned.push({ accountId, name: `${account.dp} demat`, institution: account.dp, identifiers: ['demat', [account.boId]], onDate: account.asOf, valueMinor: account.valueMinor, holdings: account.holdings, transactions: account.transactions, from: cas.from })
  }
  const folios = [...new Set(cas.folios?.holdings.map((holding) => holding.folio!) ?? [])]
  // The Person's one mutual fund Account: the one with any of these folios, else the one with any folio at all.
  const funds = (folios.length ? await ownAccount(write, source.ownerId, 'folio', folios) : undefined) ?? (await ownAccount(write, source.ownerId, 'folio'))
  // A CAS lists every folio of its holder: one with none says that Account holds nothing that day (#56 review finding 8).
  // An Account is made only to hold something.
  if (funds || folios.length) {
    planned.push({ accountId: funds, name: MUTUAL_FUNDS, institution: null, identifiers: ['folio', folios], onDate: cas.folios?.asOf ?? cas.to, valueMinor: cas.folios?.valueMinor ?? 0, holdings: cas.folios?.holdings ?? [], transactions: cas.folios?.transactions ?? [], from: cas.from })
  }

  // Final review, privacy 4: placed only on the Accounts its Owner said to; any other others see asks again, naming them all.
  const widened: string[] = []
  for (const { accountId } of planned) {
    if (accountId && !source.placeOn.includes(accountId) && !(await write.alsoSeen('account', accountId, [{ table: 'document', id: source.documentId }]))) widened.push(accountId)
  }
  if (widened.length) {
    await noted(write, source, { accounts: widened })
    return { review: STATEMENT_PRIVATE }
  }
  // Review finding 6: a fund sold in full has no folio in this statement: the one folio that held it before, or its Owner is asked.
  for (const plan of planned) {
    for (const [i, transaction] of plan.transactions.entries()) {
      if (transaction.folio !== undefined || !transaction.isin.startsWith('INF') || plan.identifiers[0] !== 'folio') continue
      const before = plan.accountId ? await foliosHolding(write, plan.accountId, transaction.isin, plan.onDate) : []
      if (before.length !== 1) {
        await noted(write, source, { unread: 'A fund sold in full cannot be tied to one folio.' })
        return { review: STATEMENT_UNREAD }
      }
      plan.transactions[i] = { ...transaction, folio: before[0]! }
    }
  }
  // Review finding 4: each month's units follow from the month before and its own transactions, and the month after from it.
  for (const plan of planned) {
    if (plan.accountId && !(await follows(write, plan.accountId, plan))) {
      await noted(write, source, { unread: 'A holding\'s units do not follow from the month before and this month\'s transactions.' })
      return { review: STATEMENT_UNREAD }
    }
  }
  const replaced: { id: string; snapshot_id: string | null }[] = []
  for (const { accountId, onDate } of planned) {
    const earlier = accountId ? await write.selectFrom('holding_set').select(['id', 'snapshot_id']).where('account_id', '=', accountId).where('on_date', '=', onDate).execute() : []
    if (earlier.length && !source.allowed.includes('conflict')) return { review: STATEMENT_CONFLICT }
    replaced.push(...earlier)
  }

  for (const set of replaced) await dropped(write, set)
  for (const plan of planned) {
    const accountId = plan.accountId ?? (await created(write, source, plan.name, plan.institution))
    await identified(write, accountId, ...plan.identifiers)
    await setOf(write, accountId, plan, source, key)
  }
  return 'merged'
}

/** The folios that held a fund in an Account before a day. */
async function foliosHolding(write: Writer<Tables>, accountId: string, isin: string, before: string) {
  const rows = await write
    .selectFrom('holding')
    .innerJoin('holding_set', 'holding_set.id', 'holding.set_id')
    .innerJoin('instrument', 'instrument.id', 'holding.instrument_id')
    .select('holding.folio')
    .distinct()
    .where('holding_set.account_id', '=', accountId)
    .where('holding_set.on_date', '<', before)
    .where('instrument.isin', '=', isin)
    .execute()
  return rows.flatMap((row) => (row.folio ? [row.folio] : []))
}

/** Units by ISIN, exactly. */
const unitsByIsin = (rows: readonly { isin: string | null; units: string }[]) => {
  const units = new Map<string, bigint>()
  for (const row of rows) if (row.isin) units.set(row.isin, (units.get(row.isin) ?? 0n) + scaled(row.units))
  return units
}

/** What a month's transactions add to each ISIN. */
const netByIsin = (rows: readonly { isin: string | null; kind: string; units: string }[]) => {
  const net = new Map<string, bigint>()
  for (const row of rows) if (row.isin) net.set(row.isin, (net.get(row.isin) ?? 0n) + (row.kind === 'buy' || row.kind === 'in' ? 1n : row.kind === 'sell' || row.kind === 'out' ? -1n : 0n) * scaled(row.units))
  return net
}

/** Whether `after` holds exactly `before` plus what `moved` adds, for every ISIN in any of them. */
const agree = (before: Map<string, bigint>, moved: Map<string, bigint>, after: Map<string, bigint>) =>
  [...new Set([...before.keys(), ...moved.keys(), ...after.keys()])].every((isin) => (before.get(isin) ?? 0n) + (moved.get(isin) ?? 0n) === (after.get(isin) ?? 0n))

/** A stored set's Holdings and transactions by ISIN. */
async function setOn(write: Writer<Tables>, accountId: string, where: { on_date?: string; from_date?: string }) {
  const set = await write.selectFrom('holding_set').select('id').where('account_id', '=', accountId).$if(where.on_date !== undefined, (q) => q.where('on_date', '=', where.on_date!)).$if(where.from_date !== undefined, (q) => q.where('from_date', '=', where.from_date!)).executeTakeFirst()
  if (!set) return undefined
  const holdings = await write.selectFrom('holding').innerJoin('instrument', 'instrument.id', 'holding.instrument_id').select(['instrument.isin', 'holding.units']).where('holding.set_id', '=', set.id).execute()
  const moved = await write.selectFrom('investment_transaction').innerJoin('instrument', 'instrument.id', 'investment_transaction.instrument_id').select(['instrument.isin', 'investment_transaction.kind', 'investment_transaction.units']).where('investment_transaction.holding_set_id', '=', set.id).execute()
  return { units: unitsByIsin(holdings), moved: netByIsin(moved) }
}

/** Review finding 4: a statement agrees with the month before it, and with the month after, wherever either was read. */
async function follows(write: Writer<Tables>, accountId: string, plan: Planned) {
  const units = unitsByIsin(plan.holdings)
  const moved = netByIsin(plan.transactions)
  const before = await setOn(write, accountId, { on_date: shifted(plan.from, -1) })
  if (before && !agree(before.units, moved, units)) return false
  const after = await setOn(write, accountId, { from_date: shifted(plan.onDate, 1) })
  return !after || agree(units, after.moved, after.units)
}

/** The Owner's own confirmed Account with an identifier of `type`: one of `values`, or any when none are given. */
async function ownAccount(write: Writer<Tables>, ownerId: string, type: IdentifierType, values?: string[]) {
  const found = await write
    .selectFrom('account')
    .innerJoin('account_identifier', 'account_identifier.account_id', 'account.id')
    .select('account.id')
    .where('account.owner_id', '=', ownerId)
    .where('account.proposed_for', 'is', null)
    .where('account_identifier.type', '=', type)
    .$if(values !== undefined, (q) => q.where('account_identifier.value', 'in', values!))
    .orderBy('account.id')
    .executeTakeFirst()
  return found?.id
}

/** A new Account takes its Document's Owner and Private flag (CAP-30). */
async function created(write: Writer<Tables>, source: StatementSource, name: string, institution: string | null) {
  const id = newId()
  await write.insert('account', { id, name, kind: 'investment', institution, currency: 'INR', owner_id: source.ownerId, private: source.isPrivate ? 1 : 0, in_totals: 1, proposed_for: null })
  return id
}

/** Adds the identifiers the Account does not have yet. */
async function identified(write: Writer<Tables>, accountId: string, type: IdentifierType, values: string[]) {
  const had = new Set((await write.selectFrom('account_identifier').select('value').where('account_id', '=', accountId).where('type', '=', type).execute()).map((row) => row.value))
  for (const value of values) if (!had.has(value)) await write.insert('account_identifier', { id: newId(), account_id: accountId, type, value, holder_id: null })
}

/** A set another statement for its day replaces: its Holdings, itself, and the one Balance snapshot it wrote (#56 review finding 9). */
async function dropped(write: Writer<Tables>, set: { id: string; snapshot_id: string | null }) {
  for (const holding of await write.selectFrom('holding').select('id').where('set_id', '=', set.id).execute()) await write.delete('holding', holding.id)
  await write.delete('holding_set', set.id)
  if (set.snapshot_id) await write.delete('balance_snapshot', set.snapshot_id)
}

/** HLD-4: an Account's Holdings on a day, with the statement's value as a Balance snapshot of its own (TXN-23), and where they came from (the Synthetic Almirah's have no Document). */
export async function setOf(write: Writer<Tables>, accountId: string, plan: Pick<Planned, 'onDate' | 'valueMinor' | 'holdings'> & Partial<Pick<Planned, 'from' | 'transactions'>>, source: { documentId: string | null; hash: string }, key: string | null) {
  const snapshotId = newId()
  await write.insert('balance_snapshot', { id: snapshotId, account_id: accountId, on_date: plan.onDate, amount_minor: plan.valueMinor, source: 'statement' })
  const setId = newId()
  await write.insert('holding_set', { id: setId, account_id: accountId, on_date: plan.onDate, value_minor: plan.valueMinor, snapshot_id: snapshotId, document_id: source.documentId, statement_key: key, content_hash: source.hash, from_date: plan.from ?? null })
  for (const holding of plan.holdings) {
    await write.insert('holding', { id: newId(), set_id: setId, instrument_id: await instrumentOf(write, holding), label: masked(holding.name), units: holding.units, folio: holding.folio ?? null, value_minor: holding.valueMinor, invested_minor: holding.investedMinor ?? null })
  }
  // HLD-6: the statement's own transactions go with its set, and with it if another statement for its day replaces it.
  for (const transaction of plan.transactions ?? []) {
    const named = plan.holdings.find((holding) => holding.isin === transaction.isin) ?? { isin: transaction.isin, name: transaction.isin, assetClass: assetClassOf(transaction.isin), units: '0', valueMinor: 0 }
    await write.insert('investment_transaction', {
      id: newId(),
      account_id: accountId,
      instrument_id: await instrumentOf(write, named),
      on_date: transaction.day,
      kind: transaction.kind,
      units: transaction.units,
      amount_minor: transaction.amountMinor,
      currency: 'INR',
      folio: transaction.folio ?? null,
      description: masked(transaction.description),
      note: null,
      source: 'statement',
      holding_set_id: setId,
      capture_id: null,
      reference: null,
    })
  }
}

/**
 * The shape of a security's name: letters, digits, spaces and a few marks, at most 120 characters. The shared Instrument
 * takes the statement's label only when it has it, else its ISIN (#56 review finding 2); each Holding keeps its own
 * statement's label. #57 names Instruments from public data.
 */
export const SECURITY_NAME = /^[A-Za-z0-9][A-Za-z0-9 .,&()'/+%-]{0,119}$/

/** HLD-1: the Instrument with the Holding's ISIN, added the first time any statement names it. */
async function instrumentOf(write: Writer<Tables>, holding: CasHolding) {
  const known = await write.selectFrom('instrument').select('id').where('isin', '=', holding.isin).executeTakeFirst()
  if (known) return known.id
  const id = newId()
  await write.insert('instrument', { id, isin: holding.isin, ticker: null, exchange: null, name: SECURITY_NAME.test(holding.name) ? holding.name : holding.isin, asset_class: holding.assetClass, currency: 'INR' })
  return id
}

/** The order asset classes are shown in. */
const CLASSES = ['equity', 'mutual_fund', 'bond', 'other'] as const

/**
 * HLD-2, HLD-4, spec API: each Account's newest set of Holdings, on or before `on` when given, by asset class. Each Holding is
 * valued on that day (or today) at its feed's price and that day's rate, in the Home currency (HLD-16), tagged when its price
 * is not current, when it is valued from its statement, or not at all (HLD-13, HLD-30); named as its feed names it, else
 * by its statement's label. `persons` counts only their Accounts (APP-8).
 */
export async function holdingsOf(scoped: Pick<Scoped<Tables>, 'selectFrom' | 'hidesAny'>, { on, persons }: { on?: string | undefined; persons?: string[] | undefined }, today: string, home: string) {
  const sets = await scoped
    .selectFrom('holding_set')
    .innerJoin('account', 'account.id', 'holding_set.account_id')
    .select(['holding_set.id', 'holding_set.account_id', 'holding_set.on_date'])
    .where('account.proposed_for', 'is', null)
    .$if(on !== undefined, (q) => q.where('holding_set.on_date', '<=', on!))
    .$if(persons !== undefined, (q) => q.where('account.owner_id', 'in', persons!.length ? persons! : ['']))
    .orderBy('holding_set.on_date')
    .orderBy('holding_set.id')
    .execute()
  // Each Account's newest set: the last of its, oldest first.
  const newest = [...new Map(sets.map((set) => [set.account_id, set])).values()]
  const day = on ?? today
  const value = await valuer(scoped, newest.map((set) => set.account_id), day, today, home)
  const values = new Map(newest.flatMap((set) => [...value.holdings(set.id, set.on_date, day)]))
  const rows = newest.length
    ? await scoped
        .selectFrom('holding')
        .innerJoin('holding_set', 'holding_set.id', 'holding.set_id')
        .innerJoin('account', 'account.id', 'holding_set.account_id')
        .innerJoin('instrument', 'instrument.id', 'holding.instrument_id')
        .select(['holding.id', 'holding_set.account_id', 'holding_set.content_hash', 'holding.instrument_id', 'holding.label', 'instrument.name as public_name', 'instrument.named_from', 'instrument.isin', 'instrument.asset_class', 'instrument.currency', 'holding.units', 'holding.folio', 'account.name as account', 'holding_set.on_date', 'holding.value_minor', 'holding.invested_minor'])
        .where('holding.set_id', 'in', newest.map((set) => set.id))
        .execute()
    : []
  const returns = await returnsFor(scoped, rows, values, day, home)
  const groups = CLASSES.map((assetClass) => {
    const holdings = rows
      .filter((row) => row.asset_class === assetClass)
      .map((row) => ({ row, name: row.named_from ? row.public_name : row.label, ...values.get(row.id)! }))
      .sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }) || a.row.account.localeCompare(b.row.account) || (a.row.folio ?? '').localeCompare(b.row.folio ?? ''))
      .map(({ row, name, valueMinor, valuedOn, tag }) => ({ id: row.id, name, isin: row.isin, units: row.units, folio: row.folio, account: row.account, onDate: row.on_date, valueMinor, valuedOn, tag, statementValueMinor: row.value_minor, investedMinor: row.invested_minor, currency: row.currency, returns: returns.get(row.id)! }))
    return { assetClass, valueMinor: exact(holdings.reduce((sum, holding) => sum + BigInt(holding.valueMinor ?? 0), 0n)), holdings }
  }).filter((group) => group.holdings.length > 0)
  const tagged = (tag: string) => groups.reduce((sum, group) => sum + group.holdings.filter((holding) => holding.tag === tag).length, 0)
  // Review finding 3: how many of these are worked out from emails no one has checked, said beside every total.
  const unchecked = groups.reduce((sum, group) => sum + group.holdings.filter((holding) => holding.returns.units === 'unchecked').length, 0)
  return { onDate: on ?? null, currency: home, groups, stale: tagged('no-current-price'), unvalued: tagged('not-valued'), unchecked, asVisibleToYou: await scoped.hidesAny('account') }
}
