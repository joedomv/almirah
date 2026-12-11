import type { ExpressionBuilder } from 'kysely'
import { newId } from '../../core/db/id.ts'
import { Refused, type Writer } from '../../core/visibility/visibility.ts'
import { merchantOf } from './builtin-merchants.ts'
import type { Tables } from './schema/tables.ts'
import { transferOf } from './transfers.ts'

// Payees (CAT-1 to CAT-3) and Categories (CAT-6 to CAT-10), in the order ADR 0014 sets: what the Almirah has learned,
// then code, then the model (the Categorise job, `categorise-job.ts`).

/** A raw name as the alias table keys it (CAT-2): upper case, spaces collapsed. */
export const rawKey = (raw: string) => raw.replace(/\s+/g, ' ').trim().toUpperCase()

// What payment gateways and card networks put before the merchant's name.
const GATEWAY = /^(?:(?:PAYU|PYU|RAZORPAY|RZP|PAYTM|PTM|CCAVENUE|BILLDESK|CASHFREE|PHONEPE|GPAY|UPI|POS|ECOM|IMPS|NEFT|NACH|ACH|BILLPAY)\b\s*[*/:-]?\s*)+/
// City codes and company suffixes at the end of a name.
const TRAILING = new Set(['BANGALORE', 'BENGALURU', 'BLR', 'MUMBAI', 'BOM', 'DELHI', 'NEW', 'DEL', 'GURGAON', 'GURUGRAM', 'NOIDA', 'PUNE', 'HYDERABAD', 'HYD', 'CHENNAI', 'MAA', 'KOLKATA', 'CCU', 'AHMEDABAD', 'JAIPUR', 'KOCHI', 'IN', 'IND', 'INDIA', 'PVT', 'PRIVATE', 'LTD', 'LIMITED', 'LLP', 'INC', 'CO', 'CORP', 'CORPORATION'])

/**
 * CAT-2, step 2: a raw name without gateway prefixes, references and phone numbers (any word with four digits or more,
 * wherever it is), trailing digits, city codes and "PVT LTD", in title case. An initial stays: "AARAV N" is "Aarav N".
 */
export function cleaned(raw: string) {
  const words = rawKey(raw)
    .replace(GATEWAY, '')
    .replace(/[*_|#/\\]+/g, ' ')
    .replace(/[.,]+(?=\s|$)/g, '')
    .split(' ')
    .filter((word) => word && !/(?:\d\D*){4}/.test(word))
  while (words.length > 1 && (TRAILING.has(words.at(-1)!) || /\d/.test(words.at(-1)!))) words.pop()
  const name = words.join(' ') || rawKey(raw)
  return name.toLowerCase().replace(/(^|[\s'-])(\p{L})/gu, (_, before: string, letter: string) => before + letter.toUpperCase())
}

// Words that say a name is a business, not a person.
const BUSINESS = /\b(?:STORES?|MART|SHOP|ENTERPRISES?|TRADERS?|TRADING|SERVICES?|SOLUTIONS|TECH\w*|FOODS?|CAFE|RESTAURANT|HOTEL|MEDICALS?|PHARMA\w*|CHEMISTS?|CLINIC|HOSPITAL|AGENC\w+|CENT(?:RE|ER)|STATION|PETROL\w*|FUELS?|BAKERY|BAKERS|SWEETS|KIRANA|GENERAL|COMPANY|INDUSTRIES|PAY|PAYMENTS?|CARDS?|BANK|INSURANCE|MOTORS|AUTO\w*|ELECTRICALS?|ELECTRONICS|TEXTILES|GARMENTS|JEWELL?ERS?|HARDWARE|SUPER\w*|FRESH|DAIRY|MILK|TRAVELS?|TOURS|ASSOCIATES|INFRA\w*|SCHOOL|COLLEGE|ACADEMY|LTD|PVT|LLP|SUBSCRIPTIONS?)\b/
// A gateway's star, an ampersand, a handle or a web address: written by a merchant's systems, not a person's name.
const MERCHANT_MARKS = /[*&@]|\.(?:COM|IN|CO)\b|\bWWW\b/
// UPI handles a merchant's QR code or gateway issues; a person's is their name or number at their bank's app.
const MERCHANT_VPA = /^(?:paytmqr|bharatpe|q\d|mab\.|gpay-|pos\.)|\.rzp@|merchant|@okbiz|@yespay|@pthdfc|@ptybl\b/i

/** How a payment reached its other side, as the bank says: by UPI (with the handle it shows), to a merchant (a card, a mandate), or no telling. */
export type Channel = { channel: 'upi'; vpa?: string } | { channel: 'merchant' } | { channel: 'other' }

/** A name as an individual writes it: one to four words of letters in any script, initials included, and nothing else. */
const nameLike = (raw: string) => {
  const words = rawKey(cleaned(raw)).split(' ')
  return words.length <= 4 && words.every((word) => /^[\p{L}\p{M}][\p{L}\p{M}.'-]*$/u.test(word))
}

/**
 * CAT-3 and what may reach a model (review findings 2, 13). Business evidence in the name itself (a business word, a
 * merchant's marks) makes a business that may be sent. Otherwise the bank's marker decides the kind: a merchant's UPI handle,
 * a card or a mandate is a business; a UPI payment to a plain name, a person. A plain name with neither is unclear
 * (`unknown`). A name that could be a person, plain words with no evidence in them, is never sendable to a cloud model.
 */
export function judged(raw: string, how: Channel): { kind: Tables['payee']['kind']; sendable: boolean } {
  const key = rawKey(raw)
  if (BUSINESS.test(key) || MERCHANT_MARKS.test(key)) return { kind: 'business', sendable: true }
  const plain = nameLike(key)
  if ((how.channel === 'upi' && how.vpa !== undefined && MERCHANT_VPA.test(how.vpa)) || how.channel === 'merchant') return { kind: 'business', sendable: !plain }
  if (!plain) return { kind: 'business', sendable: true }
  return { kind: how.channel === 'upi' ? 'person' : 'unknown', sendable: false }
}

/**
 * The side a Transaction's Payees come from (spec open question 3): its Account's Owner's Private Payees when the Account is
 * Private; otherwise the Almirah's shared ones. Matching, aliases, rules, the model's answer and merging stay on one side.
 */
export interface Side {
  owner_id: string | null
  private: number
}

export async function sideOf(write: Pick<Writer<Tables>, 'selectFrom'>, accountId: string): Promise<Side> {
  const account = await write.selectFrom('account').select(['owner_id', 'private']).where('id', '=', accountId).executeTakeFirst()
  return account?.private ? { owner_id: account.owner_id, private: 1 } : { owner_id: null, private: 0 }
}

/** Whether a Payee is on a side. */
export const isOn = (payee: Side, side: Side) => payee.owner_id === side.owner_id && payee.private === side.private

/** Payees on one side, for a query that joins `payee`. */
export const onSide =
  (side: Side) =>
  (eb: ExpressionBuilder<Tables, 'payee'>) =>
    eb.and([side.owner_id === null ? eb('payee.owner_id', 'is', null) : eb('payee.owner_id', '=', side.owner_id), eb('payee.private', '=', side.private)])

/**
 * CAT-2: the Payee of a raw name, on a side. The alias table first; else code: the built-in merchant list, or the name
 * cleaned, and a Payee of that name if one exists, else a new one held for this Member until their Transaction names it. A
 * raw name code could not place waits for the Categorise job's model: any model, or only a local one for a business named in
 * plain words (`judged`). A person's, or a name that may be one, waits for none: its Spender is asked (CAT-12, CAT-13). Returns the Payee and the alias.
 */
export async function payeeFor(write: Writer<Tables>, description: string, how: Channel, side: Side) {
  const raw = rawKey(description)
  const known = await write.selectFrom('payee_alias').innerJoin('payee', 'payee.id', 'payee_alias.payee_id').select(['payee_alias.id', 'payee_alias.payee_id']).where('payee_alias.raw', '=', raw).where(onSide(side)).orderBy('payee_alias.id').executeTakeFirst()
  if (known) return { payeeId: known.payee_id, aliasId: known.id }
  const merchant = merchantOf(raw)
  const name = merchant?.name ?? cleaned(raw)
  const judgement = merchant ? { kind: 'business' as const, sendable: true } : judged(raw, how)
  const same = await write.selectFrom('payee').select('id').where('name', '=', name).where(onSide(side)).orderBy('id').executeTakeFirst()
  const payeeId = same?.id ?? newId()
  if (!same) await write.insert('payee', { id: payeeId, name, kind: judgement.kind, named_by: 'code', held_for: write.viewer.personId, ...side })
  const aliasId = newId()
  await write.insert('payee_alias', { id: aliasId, raw, payee_id: payeeId, decided_by: 'code', waiting: merchant || same || judgement.kind !== 'business' ? null : judgement.sendable ? 'any' : 'local' })
  return { payeeId, aliasId }
}

/**
 * TXN-14, CAT-1: a Transaction gets the Payee of the name its alert wrote, on its Account's side. One whose Payee is on the
 * other side (its Account was made Private, or shared, or it moved Account) is named again there; a Payee a Member set
 * goes with it by name.
 */
export async function named(write: Writer<Tables>, transactionId: string) {
  const t = await write.selectFrom('transaction').select(['account_id', 'payee_id', 'description', 'member_set']).where('id', '=', transactionId).executeTakeFirst()
  if (!t) return
  const side = await sideOf(write, t.account_id)
  const setByMember = JSON.parse(t.member_set).includes('payee_id')
  const current = t.payee_id ? await write.selectFrom('payee').select(['name', 'kind', 'owner_id', 'private']).where('id', '=', t.payee_id).executeTakeFirst() : undefined
  if (current && isOn(current, side)) return
  if (setByMember) {
    if (current) {
      await write.update('transaction', transactionId, { payee_id: await carried(write, current, side), alias_id: null })
      await leftBehind(write, t.payee_id!)
    }
    return
  }
  if (!t.description) return void (t.payee_id && (await write.update('transaction', transactionId, { payee_id: null, alias_id: null })))
  // How it was paid, as the first Capture behind it says (CAT-3).
  const first = await write
    .selectFrom('transaction_capture')
    .innerJoin('capture', 'capture.id', 'transaction_capture.capture_id')
    .select(['capture.fields', 'capture.kind'])
    .where('transaction_capture.transaction_id', '=', transactionId)
    .orderBy('transaction_capture.id')
    .executeTakeFirst()
  const { payeeId, aliasId } = await payeeFor(write, t.description, channelOf(first), side)
  await write.update('transaction', transactionId, { payee_id: payeeId, alias_id: aliasId })
  if (t.payee_id) await leftBehind(write, t.payee_id)
}

/** A Payee a Transaction left for the other side goes, with its aliases, when nothing else names it. */
async function leftBehind(write: Writer<Tables>, payeeId: string) {
  try {
    await write.delete('payee', payeeId)
  } catch (e) {
    if (!(e instanceof Refused)) throw e
  }
}

/** The bank's marker in a Capture: a UPI payment and its handle; a card, a mandate, a standing instruction or a toll, to a merchant. */
function channelOf(capture: { fields: string | null; kind: string } | undefined): Channel {
  const fields: { upi?: true; vpa?: string } = capture?.fields ? JSON.parse(capture.fields) : {}
  if (fields.upi) return { channel: 'upi', ...(fields.vpa !== undefined && { vpa: fields.vpa }) }
  return capture && /card-debit|card-no-otp|emandate|nach|si-paid|fastag/.test(capture.kind) ? { channel: 'merchant' } : { channel: 'other' }
}

/** A Member's Payee, carried to another side by its name (TXN-14): the Payee of that name there, or a new one. */
export async function carried(write: Writer<Tables>, payee: { name: string; kind: Tables['payee']['kind'] }, side: Side) {
  const same = await write.selectFrom('payee').select('id').where('name', '=', payee.name).where(onSide(side)).orderBy('id').executeTakeFirst()
  if (same) return same.id
  const id = newId()
  await write.insert('payee', { id, name: payee.name, kind: payee.kind, named_by: 'member', held_for: write.viewer.personId, ...side })
  return id
}

/** CAT-7 step 3, signals in code: what the alert's own words say. */
function signal({ direction, description }: { direction: 'debit' | 'credit'; description: string | null }) {
  const words = rawKey(description ?? '')
  if (direction === 'credit' && /\bSAL(?:ARY)?\b/.test(words)) return 'income.salary'
  if (direction === 'credit' && /\bINT(?:EREST)?\.? ?(?:PD|PAID|CR|CREDIT)\b|\bINTEREST\b/.test(words)) return 'income.interest'
  if (direction === 'debit' && /\bATM\b|\bCASH ?WDL\b|\bNWD\b/.test(words)) return 'money.cash'
  // TXN-35: a loan's interest collected (ICICI's Overdraft loan charges it as `<account>:Transfer Int.Coll:<period>`).
  if (direction === 'debit' && /\bINT\.? ?COLL\b/.test(words)) return 'money.emi'
  return undefined
}

/** A shipped Category by its key, unless a Member deleted it. */
const builtIn = async (write: Writer<Tables>, key: string) => (await write.selectFrom('category').select('id').where('builtin', '=', key).executeTakeFirst())?.id

type Chosen = { category_id: string | null; category_suggested: 0 | 1 }

/**
 * CAT-7: a Transaction's Category. A refund takes its purchase's (TXN-22). Otherwise, in order: its Payee's rule; for a
 * person with no rule, "Uncategorised › People" (CAT-12), whatever the merchant list says of the name (review finding 6); the
 * built-in merchant list, except for a name that may be a person's; signals in code; the model's suggestion for a business,
 * marked suggested (CAT-8); else none.
 */
async function chosen(write: Writer<Tables>, t: { payee_id: string | null; refund_of: string | null; direction: 'debit' | 'credit'; description: string | null }): Promise<Chosen> {
  if (t.refund_of) {
    // Its purchase's, as it stands, and never a suggestion of its own: the purchase's is what is reviewed (review finding 6).
    const purchase = await write.selectFrom('transaction').select('category_id').where('id', '=', t.refund_of).executeTakeFirst()
    if (purchase) return { category_id: purchase.category_id, category_suggested: 0 }
  }
  const payee = t.payee_id ? await write.selectFrom('payee').select(['kind', 'category_id', 'suggested_id']).where('id', '=', t.payee_id).executeTakeFirst() : undefined
  if (payee?.category_id) return { category_id: payee.category_id, category_suggested: 0 }
  const merchant = payee?.kind === 'person' || payee?.kind === 'unknown' ? undefined : merchantOf(rawKey(t.description ?? ''))?.category
  const key = payee?.kind === 'person' ? 'uncategorised.people' : (merchant ?? signal(t))
  const id = key && (await builtIn(write, key))
  if (id) return { category_id: id, category_suggested: 0 }
  if (payee?.kind === 'business' && payee.suggested_id) return { category_id: payee.suggested_id, category_suggested: 1 }
  return { category_id: null, category_suggested: 0 }
}

/** CAT-10: a suggested Category above ₹10,000 is for a Member to look at. */
export const LARGE_MINOR = 10_000_00

/**
 * CAT-6 to CAT-10, after anything that may change a Transaction's Category: a Transfer has none; one a Member set stays
 * (TXN-14); any other is chosen again. True when it now carries a suggestion large enough for Review (CAT-10).
 */
export async function categorise(write: Writer<Tables>, transactionId: string): Promise<boolean> {
  const t = await write
    .selectFrom('transaction')
    .select(['id', 'payee_id', 'refund_of', 'direction', 'description', 'amount_minor', 'currency', 'category_id', 'category_suggested', 'member_set'])
    .where('id', '=', transactionId)
    .executeTakeFirst()
  if (!t) return false
  const next: Chosen = (await transferOf(write, t.id)) ? { category_id: null, category_suggested: 0 } : JSON.parse(t.member_set).includes('category_id') ? { category_id: t.category_id, category_suggested: 0 } : await chosen(write, t)
  if (next.category_id !== t.category_id || next.category_suggested !== t.category_suggested) {
    await write.update('transaction', t.id, next)
    // Its refunds follow it (TXN-22).
    for (const refund of await write.selectFrom('transaction').select('id').where('refund_of', '=', t.id).execute()) await categorise(write, refund.id)
  }
  return next.category_suggested === 1 && t.currency === 'INR' && t.amount_minor > LARGE_MINOR
}
