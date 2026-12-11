import type { Capturing, NewCapture } from '../../core/core.ts'
import { newId } from '../../core/db/id.ts'
import type { Writer } from '../../core/visibility/visibility.ts'
import { dated, shifted } from './parsers/alert.ts'
import type { UsStockFields } from './parsers/indmoney.ts'
import { usStockRules } from './parsers/index.ts'
import { TICKER, US_EXCHANGES } from './prices/tiingo.ts'
import { decimal, scaled } from './returns.ts'
import type { Tables } from './schema/tables.ts'

// HLD-7: US stocks from INDmoney's emails. Each becomes an investment Transaction on the inbox Member's own US stocks
// Account (made the first time, Private, like the email), and that Account's Holdings are worked out from its Transactions.
// A company's name is tied to a ticker only by a Member's answer; a ticker is never guessed from a name.

export const US_INSTITUTION = 'INDmoney'
export const US_ACCOUNT = 'INDmoney US stocks'
/** The `content_hash` of a Holding set worked out from an Account's investment Transactions rather than read from a statement. */
export const FROM_TRANSACTIONS = 'from investment Transactions'

/** Review kinds: which ticker a company is (answered), and items only to read: two US stocks Accounts, a deposit with no savings debit, an email that could not be read. */
export const US_TICKER = 'finance.us-ticker'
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

const review = async (write: Writer<Tables>, capture: { id: string; personId: string }, kind: string) => {
  await write.insert('review_item', { id: newId(), capture_id: capture.id, person_id: capture.personId, kind })
  await write.update('capture', capture.id, { status: 'review' })
  return 'review' as const
}

/** The Member's own (or the Almirah's) US stocks Accounts. */
const usAccounts = (write: Writer<Tables>, personId: string) =>
  write
    .selectFrom('account')
    .select(['id', 'owner_id'])
    .where('institution', '=', US_INSTITUTION)
    .where('currency', '=', 'USD')
    .where('kind', '=', 'investment')
    .where('proposed_for', 'is', null)
    .where((eb) => eb.or([eb('owner_id', '=', personId), eb('owner_id', 'is', null)]))
    .execute()

/** The one US stocks Account, made Private for the Member the first time; undefined when there are two. */
async function usAccount(write: Writer<Tables>, personId: string) {
  const found = await usAccounts(write, personId)
  if (found.length > 1) return undefined
  if (found[0]) return found[0].id
  const id = newId()
  await write.insert('account', { id, name: US_ACCOUNT, kind: 'investment', institution: US_INSTITUTION, currency: 'USD', owner_id: personId, private: 1, in_totals: 1, proposed_for: null })
  return id
}

/** HLD-1: the US Instrument with this ticker, added the first time anything names it. */
export async function usInstrument(write: Writer<Tables>, ticker: string) {
  const known = await write.selectFrom('instrument').select('id').where('ticker', '=', ticker).where('exchange', 'in', [...US_EXCHANGES]).executeTakeFirst()
  if (known) return known.id
  const id = newId()
  await write.insert('instrument', { id, isin: null, ticker, exchange: 'US', name: ticker, asset_class: 'equity', currency: 'USD' })
  return id
}

/** The Instrument a Member said a company's name is, if they have. */
const named = async (write: Writer<Tables>, company: string) => (await write.selectFrom('instrument_alias').select('instrument_id').where('name', '=', nameKey(company)).executeTakeFirst())?.instrument_id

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
 * earlier moves every later day.
 */
export async function rebuilt(write: Writer<Tables>, accountId: string) {
  const sets = await write.selectFrom('holding_set').select(['id', 'content_hash']).where('account_id', '=', accountId).execute()
  if (sets.some((set) => set.content_hash !== FROM_TRANSACTIONS)) return
  for (const set of sets) {
    for (const holding of await write.selectFrom('holding').select('id').where('set_id', '=', set.id).execute()) await write.delete('holding', holding.id)
    await write.delete('holding_set', set.id)
  }
  const moves = await write
    .selectFrom('investment_transaction')
    .innerJoin('instrument', 'instrument.id', 'investment_transaction.instrument_id')
    .select(['investment_transaction.on_date', 'investment_transaction.kind', 'investment_transaction.units', 'investment_transaction.instrument_id', 'instrument.name'])
    .where('investment_transaction.account_id', '=', accountId)
    .orderBy('investment_transaction.on_date')
    .execute()
  const held = new Map<string, { units: bigint; name: string }>()
  for (const [i, move] of moves.entries()) {
    const sign = move.kind === 'sell' || move.kind === 'out' ? -1n : move.kind === 'dividend' ? 0n : 1n
    const before = held.get(move.instrument_id!) ?? { units: 0n, name: move.name }
    held.set(move.instrument_id!, { ...before, units: before.units + sign * scaled(move.units) })
    if (moves[i + 1]?.on_date === move.on_date) continue
    const setId = newId()
    await write.insert('holding_set', { id: setId, account_id: accountId, on_date: move.on_date, value_minor: 0, snapshot_id: null, document_id: null, statement_key: null, content_hash: FROM_TRANSACTIONS })
    for (const [instrumentId, { units, name }] of held) {
      if (units > 0n) await write.insert('holding', { id: newId(), set_id: setId, instrument_id: instrumentId, label: name, units: decimal(units), folio: null, value_minor: null, invested_minor: null })
    }
  }
}

/** A buy, placed once its company's Instrument is known: from a Member's answer, now or earlier. */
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

async function route(capture: NewCapture<UsStockFields>, write: Writer<Tables>): Promise<'merged' | 'review'> {
  const { fields, personId } = capture
  const day = fields.what === 'sip' ? fields.date : await emailDayOf(write, capture.id)
  if (fields.amountMinor === null || !day || (fields.what === 'deposit' && !fields.dollarsMinor)) return review(write, capture, US_UNREADABLE)
  const accountId = await usAccount(write, personId)
  if (!accountId) return review(write, capture, US_ACCOUNTS)
  if (fields.what === 'sip') {
    const instrumentId = await usInstrument(write, fields.ticker!)
    const note = 'The email states the rupees paid and no dollar price: the dollar cost is worked out at the day\'s USD rate.'
    await recorded(write, { accountId, instrumentId, day, kind: 'buy', units: fields.units!, amountMinor: fields.amountMinor, currency: 'INR', description: `SIP instalment in ${fields.ticker}`, note, reference: fields.reference!, captureId: capture.id })
    await rebuilt(write, accountId)
    return 'merged'
  }
  if (fields.what === 'buy') {
    const instrumentId = await named(write, fields.company!)
    if (!instrumentId) return review(write, capture, US_TICKER)
    await bought(write, capture, accountId, instrumentId, day)
    return 'merged'
  }
  if (fields.what === 'dividends') {
    const end = monthEnd(fields.month!, day)
    if (!end) return review(write, capture, US_UNREADABLE)
    await recorded(write, { accountId, instrumentId: null, day: end, kind: 'dividend', units: '0', amountMinor: fields.amountMinor, currency: 'USD', description: `Dividends from US stocks in ${fields.month}`, note: null, reference: `dividends:${end}`, captureId: capture.id })
    return 'merged'
  }
  // A deposit: a Transfer from the savings debit into the US stocks Account, one-sided, as into any investment Account (TXN-19).
  const debits = await savingsDebits(write, personId, fields, day)
  if (debits.length !== 1) return review(write, capture, US_DEPOSIT)
  await write.insert('transfer', { id: newId(), debit_id: debits[0]!.id, credit_id: null, to_account_id: accountId, linked_by: 'rule' })
  return 'merged'
}

/** Finance's second set of rules, routed here rather than to an Account's Transactions (ADR 0013). */
export const investing: Capturing<UsStockFields, Tables> = { area: 'finance', rules: usStockRules, route }

/** A ticker as a Member gives it. */
export const isTicker = (text: unknown): text is string => typeof text === 'string' && TICKER.test(text)
