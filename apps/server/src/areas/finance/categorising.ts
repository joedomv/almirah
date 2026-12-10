import type { ExpressionBuilder } from 'kysely'
import { newId } from '../../core/db/id.ts'
import type { Writer } from '../../core/visibility/visibility.ts'
import { merchantOf } from './builtin-merchants.ts'
import type { Tables } from './schema/tables.ts'
import { transferOf } from './transfers.ts'

// Payees (CAT-1 to CAT-3) and Categories (CAT-6 to CAT-10), in the order ADR 0014 sets: what the Almirah has learned,
// then code, then the model (the Categorise job, `categorise-job.ts`).

/** A raw name as the alias table keys it (CAT-2): upper case, spaces collapsed. */
export const rawKey = (raw: string) => raw.replace(/\s+/g, ' ').trim().toUpperCase()

// What payment gateways and card networks put before the merchant's name.
const GATEWAY = /^(?:(?:PAYU|PYU|RAZORPAY|RZP|PAYTM|PTM|CCAVENUE|BILLDESK|CASHFREE|PHONEPE|GPAY|UPI|POS|ECOM|IMPS|NEFT|NACH|ACH|BILLPAY)\b\s*[*/:-]?\s*)+/
// City codes and company suffixes at the end of a name; a token holding a digit, or one letter cut off, is noise too.
const TRAILING = new Set(['BANGALORE', 'BENGALURU', 'BLR', 'MUMBAI', 'BOM', 'DELHI', 'NEW', 'DEL', 'GURGAON', 'GURUGRAM', 'NOIDA', 'PUNE', 'HYDERABAD', 'HYD', 'CHENNAI', 'MAA', 'KOLKATA', 'CCU', 'AHMEDABAD', 'JAIPUR', 'KOCHI', 'IN', 'IND', 'INDIA', 'PVT', 'PRIVATE', 'LTD', 'LIMITED', 'LLP', 'INC', 'CO', 'CORP', 'CORPORATION'])

/** CAT-2, step 2: a raw name without gateway prefixes, city codes, trailing digits and "PVT LTD", in title case. */
export function cleaned(raw: string) {
  const words = rawKey(raw).replace(GATEWAY, '').replace(/[*_|#]+/g, ' ').replace(/[.,]+(?=\s|$)/g, '').split(' ').filter(Boolean)
  while (words.length > 1 && (TRAILING.has(words.at(-1)!) || /\d/.test(words.at(-1)!) || words.at(-1)!.length === 1)) words.pop()
  const name = words.join(' ') || rawKey(raw)
  return name.toLowerCase().replace(/(^|[\s'-])(\p{L})/gu, (_, before: string, letter: string) => before + letter.toUpperCase())
}

// Words that say a name is a business, not a person.
const BUSINESS = /\b(?:STORES?|MART|SHOP|ENTERPRISES?|TRADERS?|TRADING|SERVICES?|SOLUTIONS|TECH\w*|FOODS?|CAFE|RESTAURANT|HOTEL|MEDICALS?|PHARMA\w*|CHEMISTS?|CLINIC|HOSPITAL|AGENC\w+|CENT(?:RE|ER)|STATION|PETROL\w*|FUELS?|BAKERY|BAKERS|SWEETS|KIRANA|GENERAL|COMPANY|INDUSTRIES|PAY|PAYMENTS?|CARDS?|BANK|INSURANCE|MOTORS|AUTO\w*|ELECTRICALS?|ELECTRONICS|TEXTILES|GARMENTS|JEWELL?ERS?|HARDWARE|SUPER\w*|FRESH|DAIRY|MILK|TRAVELS?|TOURS|ASSOCIATES|INFRA\w*|SCHOOL|COLLEGE|ACADEMY|LTD|PVT|LLP)\b/

/** CAT-3: a raw name an individual goes by: cleaned, two to four words of letters; and no word in it names a business. */
export const looksLikePerson = (raw: string) => {
  const words = rawKey(cleaned(raw)).split(' ')
  return words.length >= 2 && words.length <= 4 && words.every((word) => /^\p{Lu}[\p{Lu}.']*$/u.test(word)) && !BUSINESS.test(rawKey(raw))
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
 * raw name code could not place is left for the Categorise job's model (`asked` 0). Returns the Payee and the alias.
 */
export async function payeeFor(write: Writer<Tables>, description: string, upi: boolean, side: Side) {
  const raw = rawKey(description)
  const known = await write.selectFrom('payee_alias').innerJoin('payee', 'payee.id', 'payee_alias.payee_id').select(['payee_alias.id', 'payee_alias.payee_id']).where('payee_alias.raw', '=', raw).where(onSide(side)).orderBy('payee_alias.id').executeTakeFirst()
  if (known) return { payeeId: known.payee_id, aliasId: known.id }
  const merchant = merchantOf(raw)
  const name = merchant?.name ?? cleaned(raw)
  const kind = !merchant && upi && looksLikePerson(raw) ? 'person' : 'business'
  const same = await write.selectFrom('payee').select('id').where('name', '=', name).where(onSide(side)).orderBy('id').executeTakeFirst()
  const payeeId = same?.id ?? newId()
  if (!same) await write.insert('payee', { id: payeeId, name, kind, named_by: 'code', held_for: write.viewer.personId, ...side })
  const aliasId = newId()
  await write.insert('payee_alias', { id: aliasId, raw, payee_id: payeeId, decided_by: 'code', asked: merchant || same || kind === 'person' ? 1 : 0 })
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
    if (current) await write.update('transaction', transactionId, { payee_id: await carried(write, current, side), alias_id: null })
    return
  }
  if (!t.description) return void (t.payee_id && (await write.update('transaction', transactionId, { payee_id: null, alias_id: null })))
  // Whether it was paid by UPI, as the first Capture behind it says (CAT-3).
  const first = await write
    .selectFrom('transaction_capture')
    .innerJoin('capture', 'capture.id', 'transaction_capture.capture_id')
    .select('capture.fields')
    .where('transaction_capture.transaction_id', '=', transactionId)
    .orderBy('transaction_capture.id')
    .executeTakeFirst()
  const upi = first?.fields ? JSON.parse(first.fields).upi === true : false
  const { payeeId, aliasId } = await payeeFor(write, t.description, upi, side)
  await write.update('transaction', transactionId, { payee_id: payeeId, alias_id: aliasId })
}

/** A Member's Payee, carried to another side by its name (TXN-14): the Payee of that name there, or a new one. */
async function carried(write: Writer<Tables>, payee: { name: string; kind: Tables['payee']['kind'] }, side: Side) {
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
  return undefined
}

/** A shipped Category by its key, unless a Member deleted it. */
const builtIn = async (write: Writer<Tables>, key: string) => (await write.selectFrom('category').select('id').where('builtin', '=', key).executeTakeFirst())?.id

type Chosen = { category_id: string | null; category_suggested: 0 | 1 }

/**
 * CAT-7: a Transaction's Category. A refund takes its purchase's (TXN-22). Otherwise, in order: its Payee's rule; the
 * built-in merchant list; signals in code; for a person with no rule, "Uncategorised › People" (CAT-12); the model's
 * suggestion for the Payee, marked suggested (CAT-8); else none.
 */
async function chosen(write: Writer<Tables>, t: { payee_id: string | null; refund_of: string | null; direction: 'debit' | 'credit'; description: string | null }): Promise<Chosen> {
  if (t.refund_of) {
    const purchase = await write.selectFrom('transaction').select(['category_id', 'category_suggested']).where('id', '=', t.refund_of).executeTakeFirst()
    if (purchase) return { category_id: purchase.category_id, category_suggested: purchase.category_suggested ? 1 : 0 }
  }
  const payee = t.payee_id ? await write.selectFrom('payee').select(['kind', 'category_id', 'suggested_id']).where('id', '=', t.payee_id).executeTakeFirst() : undefined
  if (payee?.category_id) return { category_id: payee.category_id, category_suggested: 0 }
  const key = merchantOf(rawKey(t.description ?? ''))?.category ?? signal(t) ?? (payee?.kind === 'person' ? 'uncategorised.people' : undefined)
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
  if (next.category_id !== t.category_id || next.category_suggested !== t.category_suggested) await write.update('transaction', t.id, next)
  return next.category_suggested === 1 && t.currency === 'INR' && t.amount_minor > LARGE_MINOR
}
