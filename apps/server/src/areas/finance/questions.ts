import { newId } from '../../core/db/id.ts'
import type { Writer } from '../../core/visibility/visibility.ts'
import { categoriesOf } from './catalogue.ts'
import { onSide, type Side } from './categorising.ts'
import { shifted } from './parsers/alert.ts'
import type { Tables } from './schema/tables.ts'

// "What was this for?" (CAT-12 to CAT-15): a payment to a person is never guessed; its Spender is asked, in Notifications.
// A question is not stored: it is worked out from the payments still open, and its Review item, one a date, is held for the
// Spender. Worked out once per write: at the end of each Finance write route, of each Gmail fetch batch, and of each hourly run.

export const PAYEE_QUESTION = 'finance.payee-question'

/** CAT-15: a payment under ₹200 raises no question. Only rupee amounts are asked about, as CAT-10 counts only them. */
export const ASKED_FROM_MINOR = 200_00

/** CAT-15: only payments of the last 90 days are asked about, so a first sync of a year of history raises no backlog. */
export const ASKED_DAYS = 90

/** Categories offered first when nobody has answered for people yet (CAT-13). */
const FIRST_GUESSES = ['home.help', 'home.gifts', 'bills.rent', 'education.tuition']
const LIKELIEST = 4

interface Open {
  id: string
  payee_id: string
  on_date: string
  amount_minor: number
  currency: string
  capture_id: string | null
}

/**
 * The payments the Viewer, as their Spender, is still to be asked about: a debit in rupees of ₹200 or more from the last 90
 * days, on a confirmed Account, to a person (in "Uncategorised › People") or to a name that may be one (unknown,
 * uncategorised), whose Payee has no rule and whose Category no Member set; not a refund, not a leg of any Transfer, seen or
 * not (no Category is ever written on one), nor the payment of a Cycle (whoever sees such a payment sees its Bill, ADR 0014).
 * Oldest first.
 */
async function openPayments(write: Writer<Tables>, today: string): Promise<Open[]> {
  const people = await write.selectFrom('category').select('id').where('builtin', '=', 'uncategorised.people').executeTakeFirst()
  const rows = await write
    .selectFrom('transaction')
    .innerJoin('payee', 'payee.id', 'transaction.payee_id')
    .innerJoin('account', 'account.id', 'transaction.account_id')
    .select((eb) => [
      'transaction.id',
      'transaction.payee_id as payee_id',
      'transaction.on_date',
      'transaction.amount_minor',
      'transaction.currency',
      eb.selectFrom('transaction_capture').select('capture_id').whereRef('transaction_capture.transaction_id', '=', 'transaction.id').orderBy('transaction_capture.id').limit(1).as('capture_id'),
    ])
    .where('transaction.spender_id', '=', write.viewer.personId)
    .where('transaction.direction', '=', 'debit')
    .where('transaction.currency', '=', 'INR')
    .where('transaction.amount_minor', '>=', ASKED_FROM_MINOR)
    .where('transaction.on_date', '>', shifted(today, -ASKED_DAYS))
    .where('transaction.refund_of', 'is', null)
    .where('transaction.member_set', 'not like', '%"category_id"%')
    .where('account.proposed_for', 'is', null)
    .where('payee.category_id', 'is', null)
    .where((eb) =>
      eb.or([
        eb.and([eb('payee.kind', '=', 'person'), eb('transaction.category_id', '=', people?.id ?? '')]),
        eb.and([eb('payee.kind', '=', 'unknown'), eb('transaction.category_id', 'is', null)]),
      ]),
    )
    .where('transaction.id', 'not in', write.selectFrom('cycle').select('transaction_id').where('transaction_id', 'is not', null))
    .orderBy('transaction.on_date')
    .orderBy('transaction.id')
    .execute()
  const open: Open[] = []
  for (const { payee_id, ...payment } of rows) {
    if (payee_id !== null && !(await write.linked('transfer', ['debit_id', 'credit_id'], payment.id)).length) open.push({ ...payment, payee_id })
  }
  return open
}

/** One date's questions: one per person, each their open payments, on the Capture of the date's first payment. */
interface Day {
  capture: string
  questions: Open[][]
}

/**
 * CAT-15: one question per person, however often they were paid while it is open, dated by its oldest open payment; the
 * questions of one date are one item. Keyed by date.
 */
export function grouped(open: readonly Open[]) {
  const byPayee = new Map<string, Open[]>()
  for (const payment of open) byPayee.set(payment.payee_id, [...(byPayee.get(payment.payee_id) ?? []), payment])
  const days = new Map<string, Day>()
  for (const payments of byPayee.values()) {
    const first = payments[0]!
    if (first.capture_id === null) continue
    const day = days.get(first.on_date) ?? { capture: first.capture_id, questions: [] }
    day.questions.push(payments)
    days.set(first.on_date, day)
  }
  return days
}

/** The Viewer's own question items, each with the date it is about: its Capture's payment's. */
const itemsOf = (write: Writer<Tables>) =>
  write
    .selectFrom('review_item')
    .select((eb) => [
      'review_item.id',
      'review_item.capture_id',
      eb
        .selectFrom('transaction_capture')
        .innerJoin('transaction', 'transaction.id', 'transaction_capture.transaction_id')
        .select('transaction.on_date')
        .whereRef('transaction_capture.capture_id', '=', 'review_item.capture_id')
        .limit(1)
        .as('day'),
    ])
    .where('review_item.kind', '=', PAYEE_QUESTION)
    .where('review_item.person_id', '=', write.viewer.personId)

/** The date one of the Viewer's question items is about; undefined when it is none of theirs. */
export const dayOf = async (write: Writer<Tables>, itemId: string) => (await itemsOf(write).where('review_item.id', '=', itemId).executeTakeFirst())?.day ?? undefined

/**
 * Makes the Viewer's own questions what their payments say (CAT-13 to CAT-15): an item for each date that has questions, and
 * none for a date that no longer has any. An item keeps its id while its date has questions, moving to the date's first
 * payment when that changes (review finding 11). It reads and writes only the Viewer's own items: nobody else learns of them.
 */
export async function questioned(write: Writer<Tables>, today: string) {
  const days = grouped(await openPayments(write, today))
  for (const item of await itemsOf(write).orderBy('review_item.id').execute()) {
    const day = item.day === null ? undefined : days.get(item.day)
    if (!day) {
      await write.delete('review_item', item.id)
      continue
    }
    if (day.capture !== item.capture_id) await write.update('review_item', item.id, { capture_id: day.capture })
    days.delete(item.day!)
  }
  // The Capture keeps its status: it is merged into its Transaction, which is what the question is about.
  for (const day of days.values()) await write.insert('review_item', { id: newId(), capture_id: day.capture, person_id: write.viewer.personId, kind: PAYEE_QUESTION })
}

/** What Notifications shows of a date's item before it is opened (review finding 10): the date, and how many payments it asks about. */
export async function summaryOf(write: Writer<Tables>, today: string, day: string) {
  const questions = grouped(await openPayments(write, today)).get(day)?.questions ?? []
  return { date: day, count: questions.reduce((count, payments) => count + payments.length, 0) }
}

/** The payments a question about this Payee on this date covers (CAT-14); undefined when it asks nothing about them. */
export async function askedAbout(write: Writer<Tables>, today: string, day: string, payeeId: string) {
  const payments = grouped(await openPayments(write, today))
    .get(day)
    ?.questions.find((asked) => asked[0]!.payee_id === payeeId)
  return payments?.map((payment) => payment.id)
}

/** The questions an item asks, each a person and their open payments, with the likeliest Categories first (CAT-13). Empty once answered. */
export async function questionsOf(write: Writer<Tables>, today: string, day: string) {
  const asked = grouped(await openPayments(write, today)).get(day)?.questions ?? []
  const categories = await categoriesOf(write)
  const guesses = await write.selectFrom('category').select(['id', 'builtin']).where('builtin', 'in', FIRST_GUESSES).execute()
  const firstGuesses = FIRST_GUESSES.flatMap((key) => guesses.filter((guess) => guess.builtin === key).map((guess) => guess.id))
  // What was said of people at all, read once for each side the date's Payees are on.
  const bySide = new Map<string, string[]>()
  const questions = []
  for (const payments of asked) {
    const payee = await write.selectFrom('payee').select(['id', 'name', 'owner_id', 'private']).where('id', '=', payments[0]!.payee_id).executeTakeFirstOrThrow()
    const side = `${payee.owner_id}:${payee.private}`
    if (!bySide.has(side)) bySide.set(side, await said(write, payee))
    const ids = [...new Set([...(await said(write, payee, payee.id)), ...bySide.get(side)!, ...firstGuesses])]
    questions.push({
      payee: { id: payee.id, name: payee.name },
      payments: payments.map((p) => ({ id: p.id, date: p.on_date, amountMinor: p.amount_minor, currency: p.currency })),
      likeliest: ids
        .map((id) => categories.find((category) => category.id === id))
        .filter((category) => category !== undefined)
        .slice(0, LIKELIEST)
        .map(({ id, name }) => ({ id, name })),
    })
  }
  return questions
}

/**
 * CAT-13: the Categories Members gave payments, most often first: to this Payee; or, without one, to people at all on the
 * Payee's side, so a Private answer never ranks a shared question's (review finding 1). As the Viewer sees them.
 */
async function said(write: Writer<Tables>, side: Side, payeeId?: string) {
  const rows = await write
    .selectFrom('transaction')
    .innerJoin('payee', 'payee.id', 'transaction.payee_id')
    .select(['transaction.category_id', (eb) => eb.fn.countAll<number>().as('times')])
    .where('transaction.member_set', 'like', '%"category_id"%')
    .where('transaction.category_id', 'is not', null)
    .$if(payeeId !== undefined, (query) => query.where('transaction.payee_id', '=', payeeId!))
    .$if(payeeId === undefined, (query) => query.where('payee.kind', 'in', ['person', 'unknown']).where(onSide(side)))
    .groupBy('transaction.category_id')
    .orderBy('times', 'desc')
    .orderBy('transaction.category_id')
    .execute()
  return rows.flatMap((row) => (row.category_id === null ? [] : [row.category_id]))
}

/** A Finance write, then the writer's own questions made to match what it changed, once (CAT-13). */
export const thenQuestioned =
  <T>(today: string, work: (write: Writer<Tables>) => Promise<T>) =>
  async (write: Writer<Tables>) => {
    const done = await work(write)
    await questioned(write, today)
    return done
  }
