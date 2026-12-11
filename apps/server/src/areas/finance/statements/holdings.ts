import type { Core, DocumentTables, TextItem } from '../../../core/core.ts'
import { newId } from '../../../core/db/id.ts'
import type { Scoped, Writer } from '../../../core/visibility/visibility.ts'
import type { IdentifierType, Tables } from '../schema/tables.ts'
import { readCas, type Cas, type CasHolding } from './cas.ts'

/** How often new Documents are read: soon after an upload or a fetch, without a hook into either. */
export const STATEMENTS_EVERY_MS = 5 * 60_000
/** HLD-10: the Review item for a statement no reader could read. Only said, and dismissed: its Document is kept. */
export const STATEMENT_UNREAD = 'finance.statement-unread'
/** The Account all of a Person's mutual fund folios sit in (HLD-3). */
const MUTUAL_FUNDS = 'Mutual funds'

/** The Owner and Private flag a statement's new Accounts take: its Document's (CAP-30). */
interface From {
  ownerId: string
  isPrivate: boolean
}

/**
 * Finance's statements job, run for each Member as them (`core.memberJob`): each PDF Document of theirs that is open and
 * not yet read is read once (HLD-8). A CAS gives its Holdings; anything else no reader can read raises a Review item and
 * stays a Document (HLD-10). The file is read in its child process before any write, and the write checks the Capture is
 * still waiting, so a run that overlaps another writes once.
 */
export const readStatements = (core: Core) => async (scoped: Scoped<Tables & DocumentTables>) => {
  const waiting = await scoped
    .selectFrom('capture')
    .innerJoin('document', 'document.id', 'capture.document_id')
    .select(['capture.id', 'capture.document_id', 'document.private'])
    .where('capture.kind', '=', 'document')
    .where('capture.status', '=', 'new')
    .where('capture.person_id', '=', scoped.viewer.personId)
    .where('document.type', '=', 'application/pdf')
    .orderBy('capture.id')
    .execute()
  for (const capture of waiting) {
    const file = await core.document(scoped, capture.document_id!)
    const reading = file?.state === 'open' && file.pages ? safely(file.pages) : undefined
    await scoped.transaction(async (write) => {
      const still = await write.selectFrom('capture').select('status').where('id', '=', capture.id).executeTakeFirst()
      if (still?.status !== 'new') return
      if (reading && 'read' in reading) {
        await recorded(write, reading.read, { ownerId: scoped.viewer.personId, isPrivate: capture.private === 1 })
        await write.update('capture', capture.id, { status: 'merged' })
        return
      }
      await write.insert('review_item', { id: newId(), capture_id: capture.id, person_id: scoped.viewer.personId, kind: STATEMENT_UNREAD })
      await write.update('capture', capture.id, { status: 'review' })
    })
  }
}

/** A statement is untrusted: should a reader fail on one in a way it did not foresee, that one goes to Review, and the job goes on. */
function safely(pages: TextItem[][]) {
  try {
    return readCas(pages)
  } catch {
    return undefined
  }
}

/** A CAS's Holdings, each set in its Account (HLD-3, HLD-4). A demat account that holds nothing and has no Account yet gets none. */
async function recorded(write: Writer<Tables>, cas: Cas, from: From) {
  for (const account of cas.demat) {
    const found = await ownAccount(write, from.ownerId, 'demat', [account.boId])
    if (!found && !account.holdings.length) continue
    const id = found ?? (await created(write, from, `${account.dp} demat`, account.dp))
    await identified(write, id, 'demat', [account.boId])
    await setOf(write, id, account.asOf, account.valueMinor, account.holdings)
  }
  if (cas.folios) {
    const folios = [...new Set(cas.folios.holdings.map((holding) => holding.folio!))]
    // The Person's one mutual fund Account: the one with any of these folios, else the one with any folio at all.
    const id = (await ownAccount(write, from.ownerId, 'folio', folios)) ?? (await ownAccount(write, from.ownerId, 'folio')) ?? (await created(write, from, MUTUAL_FUNDS, null))
    await identified(write, id, 'folio', folios)
    await setOf(write, id, cas.folios.asOf, cas.folios.valueMinor, cas.folios.holdings)
  }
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

async function created(write: Writer<Tables>, from: From, name: string, institution: string | null) {
  const id = newId()
  await write.insert('account', { id, name, kind: 'investment', institution, currency: 'INR', owner_id: from.ownerId, private: from.isPrivate ? 1 : 0, in_totals: 1, proposed_for: null })
  return id
}

/** Adds the identifiers the Account does not have yet. */
async function identified(write: Writer<Tables>, accountId: string, type: IdentifierType, values: string[]) {
  const had = new Set((await write.selectFrom('account_identifier').select('value').where('account_id', '=', accountId).where('type', '=', type).execute()).map((row) => row.value))
  for (const value of values) if (!had.has(value)) await write.insert('account_identifier', { id: newId(), account_id: accountId, type, value, holder_id: null })
}

/**
 * HLD-4: an Account's Holdings on a date, with the statement's value as its Balance snapshot (TXN-23). A statement for a
 * date already read replaces that date's set; other dates' sets are kept.
 */
async function setOf(write: Writer<Tables>, accountId: string, onDate: string, valueMinor: number, holdings: CasHolding[]) {
  for (const old of await write.selectFrom('holding').select('id').where('account_id', '=', accountId).where('on_date', '=', onDate).execute()) await write.delete('holding', old.id)
  for (const old of await write.selectFrom('balance_snapshot').select('id').where('account_id', '=', accountId).where('on_date', '=', onDate).where('source', '=', 'statement').execute()) await write.delete('balance_snapshot', old.id)
  await write.insert('balance_snapshot', { id: newId(), account_id: accountId, on_date: onDate, amount_minor: valueMinor, source: 'statement' })
  for (const holding of holdings) {
    await write.insert('holding', { id: newId(), account_id: accountId, instrument_id: await instrumentOf(write, holding), on_date: onDate, units: holding.units, folio: holding.folio ?? null, value_minor: holding.valueMinor, invested_minor: holding.investedMinor ?? null })
  }
}

/** HLD-1: the Instrument with the Holding's ISIN, added the first time any statement names it. */
async function instrumentOf(write: Writer<Tables>, holding: CasHolding) {
  const known = await write.selectFrom('instrument').select('id').where('isin', '=', holding.isin).executeTakeFirst()
  if (known) return known.id
  const id = newId()
  await write.insert('instrument', { id, isin: holding.isin, ticker: null, exchange: null, name: holding.name, asset_class: holding.assetClass, currency: 'INR' })
  return id
}

/** The order asset classes are shown in. */
const CLASSES = ['equity', 'mutual_fund', 'bond', 'other'] as const

/**
 * HLD-2, HLD-4, spec API: each Account's latest set of Holdings, on or before `on` when given, by asset class,
 * each with the value its statement states (HLD-30; prices are #57's). `persons` counts only their Accounts (APP-8).
 */
export async function holdingsOf(scoped: Scoped<Tables>, { on, persons }: { on?: string | undefined; persons?: string[] | undefined }) {
  const sets = await scoped
    .selectFrom('balance_snapshot')
    .innerJoin('account', 'account.id', 'balance_snapshot.account_id')
    .select((eb) => ['balance_snapshot.account_id', eb.fn.max('balance_snapshot.on_date').as('on_date')])
    .where('balance_snapshot.source', '=', 'statement')
    .where('account.proposed_for', 'is', null)
    .$if(on !== undefined, (q) => q.where('balance_snapshot.on_date', '<=', on!))
    .$if(persons !== undefined, (q) => q.where('account.owner_id', 'in', persons!.length ? persons! : ['']))
    .groupBy('balance_snapshot.account_id')
    .execute()
  const rows = sets.length
    ? await scoped
        .selectFrom('holding')
        .innerJoin('account', 'account.id', 'holding.account_id')
        .innerJoin('instrument', 'instrument.id', 'holding.instrument_id')
        .select(['holding.id', 'instrument.name', 'instrument.isin', 'instrument.asset_class', 'holding.units', 'holding.folio', 'account.name as account', 'holding.on_date', 'holding.value_minor', 'holding.invested_minor', 'instrument.currency'])
        .where((eb) => eb.or(sets.map((set) => eb.and([eb('holding.account_id', '=', set.account_id), eb('holding.on_date', '=', String(set.on_date))]))))
        .execute()
    : []
  const groups = CLASSES.map((assetClass) => {
    const holdings = rows
      .filter((row) => row.asset_class === assetClass)
      .sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }) || a.account.localeCompare(b.account) || (a.folio ?? '').localeCompare(b.folio ?? ''))
      .map((row) => ({ id: row.id, name: row.name, isin: row.isin, units: row.units, folio: row.folio, account: row.account, onDate: row.on_date, valueMinor: row.value_minor, investedMinor: row.invested_minor, currency: row.currency }))
    return { assetClass, valueMinor: holdings.reduce((sum, holding) => sum + (holding.valueMinor ?? 0), 0), holdings }
  }).filter((group) => group.holdings.length > 0)
  return { onDate: on ?? null, groups, asVisibleToYou: await scoped.hidesAny('account') }
}
