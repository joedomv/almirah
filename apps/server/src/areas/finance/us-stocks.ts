import { sql } from 'kysely'
import type { Capturing, NewCapture } from '../../core/core.ts'
import { newId } from '../../core/db/id.ts'
import type { Writer } from '../../core/visibility/visibility.ts'
import { FROM_TRANSACTIONS } from './investments.ts'
import { dated, shifted } from './parsers/alert.ts'
import type { UsStockFields } from './parsers/indmoney.ts'
import { usStockRules } from './parsers/index.ts'
import { TICKER, US_EXCHANGES } from './prices/tiingo.ts'
import { decimal, scaled } from './returns.ts'
import type { Tables } from './schema/tables.ts'

// HLD-7: US stocks from INDmoney's emails. Each becomes an investment Transaction on the inbox Member's own Private US stocks
// Account (made the first time, Private, like the email); never on an Account others see unless the Member places it there
// (review finding 1). That Account's Holdings are worked out from its Transactions. A company's name is tied to a ticker
// only by the Member's own answer; a ticker is never guessed from a name (review finding 2).

export const US_INSTITUTION = 'INDmoney'
export const US_ACCOUNT = 'INDmoney US stocks'

/** Review kinds: which ticker a company is; whether to place it on an Account others see (both answered); and items only to read. */
export const US_TICKER = 'finance.us-ticker'
export const US_SHARED = 'finance.us-shared'
export const US_ACCOUNTS = 'finance.us-account'
export const US_DEPOSIT = 'finance.us-deposit'
export const US_UNREADABLE = 'finance.us-unreadable'

/** A company's name as compared: capitals, one space. */
export const nameKey = (name: string) => name.toUpperCase().replace(/\s+/g, ' ').trim()

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** The day an email was sent, as its Date header writes it (INDmoney's is in India's time). */
export async function emailDayOf(write: Writer<Tables>, captureId: string) {
  const capture = await write.selectFrom('capture').select('raw_text').where('id', '=', captureId).executeTakeFirst()
  const header = /^Date: .*?(\d{1,2}) ([A-Z][a-z]{2}) (\d{4})/m.exec(capture?.raw_text ?? '')
  return header ? dated(header[1]!.padStart(2, '0'), String(MONTHS.indexOf(header[2]!) + 1).padStart(2, '0'), header[3]!) : null
}

/** The last day of the month named, the latest one on or before `day`. */
function monthEnd(month: string, day: string) {
  const index = MONTHS.indexOf(month.slice(0, 3))
  if (index < 0) return null
  const year = Number(day.slice(0, 4)) - (index + 1 > Number(day.slice(5, 7)) ? 1 : 0)
  return new Date(Date.UTC(year, index + 1, 0)).toISOString().slice(0, 10)
}

/** An email's Capture as placing needs it. */
export interface UsCapture {
  id: string
  personId: string
  kind: string
  fields: UsStockFields
}

const review = async (write: Writer<Tables>, capture: { id: string; personId: string }, kind: string) => {
  await write.insert('review_item', { id: newId(), capture_id: capture.id, person_id: capture.personId, kind })
  await write.update('capture', capture.id, { status: 'review' })
  return 'review' as const
}

/** The INDmoney US-dollar investment Accounts the Member sees as theirs to use: their own, and the Almirah's. */
const usAccounts = (write: Writer<Tables>, personId: string) =>
  write
    .selectFrom('account')
    .select(['id', 'owner_id', 'private'])
    .where('institution', '=', US_INSTITUTION)
    .where('currency', '=', 'USD')
    .where('kind', '=', 'investment')
    .where('proposed_for', 'is', null)
    .where((eb) => eb.or([eb('owner_id', '=', personId), eb('owner_id', 'is', null)]))
    .orderBy('id')
    .execute()

/**
 * Review finding 1: where a Member's emailed trade may go without asking: the one Account they own that is Private, made the
 * first time when they have no such Account and none others see. `shared` when only an Account others see could take it (the
 * Member is asked, as for a Private Document's statement, ADR 0003); `two` when it cannot be told which.
 */
export async function placement(write: Writer<Tables>, personId: string): Promise<{ accountId: string } | { shared: string } | 'two'> {
  const found = await usAccounts(write, personId)
  const own = found.filter((account) => account.owner_id === personId && account.private === 1)
  if (own.length > 1) return 'two'
  if (own[0]) return { accountId: own[0].id }
  if (found.length > 1) return 'two'
  if (found[0]) return { shared: found[0].id }
  const id = newId()
  await write.insert('account', { id, name: US_ACCOUNT, kind: 'investment', institution: US_INSTITUTION, currency: 'USD', owner_id: personId, private: 1, in_totals: 1, proposed_for: null })
  return { accountId: id }
}

/** HLD-1: the US Instrument with this ticker, added the first time anything names it. */
export async function usInstrument(write: Writer<Tables>, ticker: string) {
  const known = await write.selectFrom('instrument').select('id').where('ticker', '=', ticker).where('exchange', 'in', [...US_EXCHANGES]).executeTakeFirst()
  if (known) return known.id
  const id = newId()
  await write.insert('instrument', { id, isin: null, ticker, exchange: 'US', name: ticker, asset_class: 'equity', currency: 'USD' })
  return id
}

/** The one Instrument the Member said a company's name is; none when they have not said, or said two (ambiguous: asked again). */
async function named(write: Writer<Tables>, personId: string, company: string) {
  const answers = await write.selectFrom('instrument_alias').select('instrument_id').distinct().where('person_id', '=', personId).where('name', '=', nameKey(company)).execute()
  return answers.length === 1 ? answers[0]!.instrument_id : undefined
}

/** Keeps a Member's answer for a company's name, for their own later emails. */
export async function remember(write: Writer<Tables>, personId: string, company: string, instrumentId: string) {
  const known = await write.selectFrom('instrument_alias').select('id').where('person_id', '=', personId).where('name', '=', nameKey(company)).where('instrument_id', '=', instrumentId).executeTakeFirst()
  if (!known) await write.insert('instrument_alias', { id: newId(), person_id: personId, instrument_id: instrumentId, name: nameKey(company) })
}

type Trade = { accountId: string; instrumentId: string | null; day: string; kind: 'buy' | 'dividend'; units: string; amountMinor: number; currency: string; description: string; note: string | null; reference: string | null; captureId: string }

/** Records a Transaction once: an email with the same order id on the Account is the one already read. */
async function recorded(write: Writer<Tables>, trade: Trade) {
  if (trade.reference && (await write.selectFrom('investment_transaction').select('id').where('account_id', '=', trade.accountId).where('reference', '=', trade.reference).executeTakeFirst())) return
  await write.insert('investment_transaction', {
    id: newId(),
    account_id: trade.accountId,
    instrument_id: trade.instrumentId,
    on_date: trade.day,
    kind: trade.kind,
    units: trade.units,
    amount_minor: trade.amountMinor,
    currency: trade.currency,
    folio: null,
    description: trade.description,
    note: trade.note,
    source: 'email',
    holding_set_id: null,
    capture_id: trade.captureId,
    reference: trade.reference,
  })
}

/**
 * An Account whose Holdings come from its Transactions (no statement sets them): one Holding set per day anything moved,
 * each holding what every Transaction up to that day adds up to. Worked out whole after every change, so a Transaction dated
 * earlier moves every later day; sets and Holdings that stay keep their ids, so a screen's Holding is still that Holding.
 */
export async function rebuilt(write: Writer<Tables>, accountId: string) {
  const sets = await write.selectFrom('holding_set').select(['id', 'content_hash', 'on_date']).where('account_id', '=', accountId).execute()
  if (sets.some((set) => set.content_hash !== FROM_TRANSACTIONS)) return
  const moves = await write
    .selectFrom('investment_transaction')
    .innerJoin('instrument', 'instrument.id', 'investment_transaction.instrument_id')
    .select(['investment_transaction.on_date', 'investment_transaction.kind', 'investment_transaction.units', 'investment_transaction.instrument_id', 'instrument.name'])
    .where('investment_transaction.account_id', '=', accountId)
    .orderBy('investment_transaction.on_date')
    .execute()
  // What each day should hold: units by Instrument, after every move up to it.
  const wanted = new Map<string, Map<string, { units: bigint; name: string }>>()
  const held = new Map<string, { units: bigint; name: string }>()
  for (const [i, move] of moves.entries()) {
    const sign = move.kind === 'sell' || move.kind === 'out' ? -1n : move.kind === 'dividend' ? 0n : 1n
    const before = held.get(move.instrument_id!) ?? { units: 0n, name: move.name }
    held.set(move.instrument_id!, { ...before, units: before.units + sign * scaled(move.units) })
    if (moves[i + 1]?.on_date !== move.on_date) wanted.set(move.on_date, new Map([...held].filter(([, one]) => one.units > 0n)))
  }
  for (const set of sets) {
    const want = wanted.get(set.on_date)
    const holdings = await write.selectFrom('holding').select(['id', 'instrument_id', 'units']).where('set_id', '=', set.id).execute()
    for (const holding of holdings) {
      const units = want?.get(holding.instrument_id)?.units
      if (units === undefined) await write.delete('holding', holding.id)
      else if (scaled(holding.units) !== units) await write.update('holding', holding.id, { units: decimal(units) })
    }
    if (!want) {
      await write.delete('holding_set', set.id)
      continue
    }
    for (const [instrumentId, { units, name }] of want) {
      if (!holdings.some((holding) => holding.instrument_id === instrumentId)) await write.insert('holding', { id: newId(), set_id: set.id, instrument_id: instrumentId, label: name, units: decimal(units), folio: null, value_minor: null, invested_minor: null })
    }
    wanted.delete(set.on_date)
  }
  for (const [day, want] of wanted) {
    const setId = newId()
    await write.insert('holding_set', { id: setId, account_id: accountId, on_date: day, value_minor: 0, snapshot_id: null, document_id: null, statement_key: null, content_hash: FROM_TRANSACTIONS })
    for (const [instrumentId, { units, name }] of want) await write.insert('holding', { id: newId(), set_id: setId, instrument_id: instrumentId, label: name, units: decimal(units), folio: null, value_minor: null, invested_minor: null })
  }
}

/** A buy, placed once its company's Instrument is known: from the Member's answer, now or earlier. */
export async function bought(write: Writer<Tables>, capture: { id: string; fields: UsStockFields }, accountId: string, instrumentId: string, day: string) {
  const { fields } = capture
  await recorded(write, { accountId, instrumentId, day, kind: 'buy', units: fields.units!, amountMinor: fields.amountMinor!, currency: 'USD', description: `Bought ${fields.company} at $${fields.price}`, note: null, reference: null, captureId: capture.id })
  await rebuilt(write, accountId)
}

/** TXN-18: the savings debit a deposit names, by the last digits of its account, the rupees and the day, in no Transfer yet. */
const savingsDebits = (write: Writer<Tables>, personId: string, fields: UsStockFields, day: string) =>
  write
    .selectFrom('transaction')
    .innerJoin('account', 'account.id', 'transaction.account_id')
    .innerJoin('account_identifier', 'account_identifier.account_id', 'account.id')
    .select('transaction.id')
    .distinct()
    .where('account.proposed_for', 'is', null)
    // Review finding 9: a remittance leaves a savings account, nothing else.
    .where('account.kind', '=', 'savings')
    .where((eb) => eb.or([eb('account.owner_id', '=', personId), eb('account.owner_id', 'is', null)]))
    .where('account_identifier.type', '=', 'account')
    .where('account_identifier.value', 'like', `%${fields.savings}`)
    .where('transaction.direction', '=', 'debit')
    .where('transaction.currency', '=', 'INR')
    .where('transaction.amount_minor', '=', fields.amountMinor!)
    .where('transaction.on_date', '>=', shifted(day, -3))
    .where('transaction.on_date', '<=', shifted(day, 3))
    .where('transaction.id', 'not in', write.selectFrom('transfer').select('debit_id'))
    .execute()

/** Review finding 9: the same remittance, from another copy of the email already placed. */
const remitted = async (write: Writer<Tables>, capture: UsCapture) =>
  (await write
    .selectFrom('capture')
    .select('id')
    .where('kind', '=', capture.kind)
    .where('status', '=', 'merged')
    .where('id', '!=', capture.id)
    .where(sql<string>`json_extract(fields, '$.reference')`, '=', capture.fields.reference ?? '')
    .executeTakeFirst()) !== undefined

/** Places an email's trade on an Account the Member may use for it (their own Private one, or one they placed it on). */
export async function placeOn(write: Writer<Tables>, capture: UsCapture, accountId: string, day: string): Promise<'merged' | 'review'> {
  const { fields } = capture
  if (fields.what === 'sip') {
    const instrumentId = await usInstrument(write, fields.ticker!)
    const note = 'The email states the rupees paid and no dollar price: the dollar cost is worked out at the day\'s USD rate.'
    await recorded(write, { accountId, instrumentId, day, kind: 'buy', units: fields.units!, amountMinor: fields.amountMinor!, currency: 'INR', description: `SIP instalment in ${fields.ticker}`, note, reference: fields.reference!, captureId: capture.id })
    await rebuilt(write, accountId)
    return 'merged'
  }
  if (fields.what === 'buy') {
    const instrumentId = await named(write, capture.personId, fields.company!)
    if (!instrumentId) return review(write, capture, US_TICKER)
    await bought(write, capture, accountId, instrumentId, day)
    return 'merged'
  }
  if (fields.what === 'dividends') {
    const end = monthEnd(fields.month!, day)
    if (!end) return review(write, capture, US_UNREADABLE)
    await recorded(write, { accountId, instrumentId: null, day: end, kind: 'dividend', units: '0', amountMinor: fields.amountMinor!, currency: 'USD', description: `Dividends from US stocks in ${fields.month}`, note: null, reference: `dividends:${end}`, captureId: capture.id })
    return 'merged'
  }
  // A deposit: a Transfer from the savings debit into the US stocks Account, one-sided, as into any investment Account
  // (TXN-19); each remittance once, in the same transaction as its Transfer (review finding 9).
  if (await remitted(write, capture)) return 'merged'
  const debits = await savingsDebits(write, capture.personId, fields, day)
  if (debits.length !== 1) return review(write, capture, US_DEPOSIT)
  await write.insert('transfer', { id: newId(), debit_id: debits[0]!.id, credit_id: null, to_account_id: accountId, linked_by: 'rule' })
  return 'merged'
}

/** The day an email's trade is dated: an SIP states its own; the others are the email's. */
export const tradeDay = async (write: Writer<Tables>, capture: UsCapture) => (capture.fields.what === 'sip' ? (capture.fields.date ?? null) : await emailDayOf(write, capture.id))

async function route(capture: NewCapture<UsStockFields>, write: Writer<Tables>): Promise<'merged' | 'review'> {
  const { fields } = capture
  const day = await tradeDay(write, capture)
  if (fields.amountMinor === null || !day || (fields.what === 'deposit' && !fields.dollarsMinor)) return review(write, capture, US_UNREADABLE)
  const where = await placement(write, capture.personId)
  if (where === 'two') return review(write, capture, US_ACCOUNTS)
  if ('shared' in where) {
    // Kept on the Capture, for the Member's answer: the Account others see that it would go on.
    await write.update('capture', capture.id, { fields: JSON.stringify({ ...fields, account: where.shared }) })
    return review(write, capture, US_SHARED)
  }
  return placeOn(write, capture, where.accountId, day)
}

/** Finance's second set of rules, routed here rather than to an Account's Transactions (ADR 0013). */
export const investing: Capturing<UsStockFields, Tables> = { area: 'finance', rules: usStockRules, route }

/** A ticker as a Member gives it. */
export const isTicker = (text: unknown): text is string => typeof text === 'string' && TICKER.test(text)
