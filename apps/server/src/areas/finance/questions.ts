import { newId } from '../../core/db/id.ts'
import type { Writer } from '../../core/visibility/visibility.ts'
import { categoriesOf } from './catalogue.ts'
import type { Tables } from './schema/tables.ts'

// "What was this for?" (CAT-12 to CAT-15): a payment to a person is never guessed; its Spender is asked, in Notifications.
// A question is not stored: it is worked out from the payments still open, and its Review item is held for the Spender.

export const PAYEE_QUESTION = 'finance.payee-question'

/** CAT-15: a payment under ₹200 raises no question. Only rupee amounts are asked about, as CAT-10 counts only them. */
export const ASKED_FROM_MINOR = 200_00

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
 * The payments the Viewer, as their Spender, is still to be asked about: a debit in rupees of ₹200 or more, on a confirmed
 * Account, to a person (in "Uncategorised › People") or to a name that may be one (unknown, uncategorised), whose Payee has no
 * rule and whose Category no Member set; not a Transfer, a refund, nor the payment of a Cycle the Viewer sees. Oldest first.
 */
async function openPayments(write: Writer<Tables>): Promise<Open[]> {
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
    .where('transaction.id', 'not in', write.selectFrom('transfer').select('debit_id'))
    .where('transaction.id', 'not in', write.selectFrom('transfer').select('credit_id').where('credit_id', 'is not', null))
    .where('transaction.id', 'not in', write.selectFrom('cycle').select('transaction_id').where('transaction_id', 'is not', null))
    .orderBy('transaction.on_date')
    .orderBy('transaction.id')
    .execute()
  return rows.flatMap(({ payee_id, ...payment }) => (payee_id === null ? [] : [{ ...payment, payee_id }]))
}

/**
 * CAT-15: one question per person, however often they were paid while it is open, dated by its oldest open payment; the
 * questions of one day are one item, on the Capture of that day's first payment. Keyed by that Capture's id.
 */
export function grouped(open: readonly Open[]) {
  const byPayee = new Map<string, Open[]>()
  for (const payment of open) byPayee.set(payment.payee_id, [...(byPayee.get(payment.payee_id) ?? []), payment])
  const items = new Map<string, Open[][]>()
  const days = new Map<string, string>()
  for (const payments of byPayee.values()) {
    const first = payments[0]!
    const capture = days.get(first.on_date) ?? first.capture_id
    if (capture === null) continue
    days.set(first.on_date, capture)
    items.set(capture, [...(items.get(capture) ?? []), payments])
  }
  return items
}

/**
 * Makes the Viewer's own questions what their payments say (CAT-13 to CAT-15): an item for each day that has questions, and
 * none for a day that no longer has any. Runs as the Viewer after anything that may change their payments, and hourly for
 * what another Member changed. It reads and writes only the Viewer's own items: nobody else learns of them.
 */
export async function questioned(write: Writer<Tables>) {
  const wanted = grouped(await openPayments(write))
  const items = await write.selectFrom('review_item').select(['id', 'capture_id']).where('kind', '=', PAYEE_QUESTION).where('person_id', '=', write.viewer.personId).execute()
  for (const item of items) {
    if (wanted.delete(item.capture_id)) continue
    await write.delete('review_item', item.id)
  }
  // The Capture keeps its status: it is merged into its Transaction, which is what the question is about.
  for (const capture of wanted.keys()) await write.insert('review_item', { id: newId(), capture_id: capture, person_id: write.viewer.personId, kind: PAYEE_QUESTION })
}

/** The open payments to a person that an item of the Viewer's asks about (CAT-14); undefined when it asks nothing about them. */
export async function answeredFor(write: Writer<Tables>, captureId: string, payeeId: string) {
  const payments = grouped(await openPayments(write))
    .get(captureId)
    ?.find((asked) => asked[0]!.payee_id === payeeId)
  return payments?.map((payment) => payment.id)
}

/** The questions an item asks, each a person and their open payments, with the likeliest Categories first (CAT-13). Empty once answered. */
export async function questionsOf(write: Writer<Tables>, captureId: string) {
  const asked = grouped(await openPayments(write)).get(captureId) ?? []
  const categories = await categoriesOf(write)
  return Promise.all(
    asked.map(async (payments) => {
      const payeeId = payments[0]!.payee_id
      const payee = await write.selectFrom('payee').select(['id', 'name']).where('id', '=', payeeId).executeTakeFirstOrThrow()
      return {
        payee,
        payments: payments.map((p) => ({ id: p.id, date: p.on_date, amountMinor: p.amount_minor, currency: p.currency })),
        likeliest: (await likeliest(write, payeeId)).map((id) => categories.find((category) => category.id === id)).filter((category) => category !== undefined).map(({ id, name }) => ({ id, name })),
      }
    }),
  )
}

/**
 * CAT-13: the Categories a payment to this person most likely is: what Members said of earlier payments to them, then of
 * payments to people at all, then a few that payments to people often are. As the Viewer sees them.
 */
async function likeliest(write: Writer<Tables>, payeeId: string) {
  const said = (toThem: boolean) =>
    write
      .selectFrom('transaction')
      .innerJoin('payee', 'payee.id', 'transaction.payee_id')
      .select(['transaction.category_id', (eb) => eb.fn.countAll<number>().as('times')])
      .where('transaction.member_set', 'like', '%"category_id"%')
      .where('transaction.category_id', 'is not', null)
      .$if(toThem, (query) => query.where('transaction.payee_id', '=', payeeId))
      .$if(!toThem, (query) => query.where('payee.kind', 'in', ['person', 'unknown']))
      .groupBy('transaction.category_id')
      .orderBy('times', 'desc')
      .orderBy('transaction.category_id')
      .execute()
  const guesses = await write.selectFrom('category').select(['id', 'builtin']).where('builtin', 'in', FIRST_GUESSES).execute()
  const ids = [...(await said(true)), ...(await said(false))].map((row) => row.category_id!)
  ids.push(...FIRST_GUESSES.flatMap((key) => guesses.filter((guess) => guess.builtin === key).map((guess) => guess.id)))
  return [...new Set(ids)].slice(0, LIKELIEST)
}
