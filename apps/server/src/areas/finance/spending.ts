import { sql, type ExpressionBuilder } from 'kysely'
import type { Scoped } from '../../core/visibility/visibility.ts'
import { categoryName } from './catalogue.ts'
import type { Tables } from './schema/tables.ts'

// The spending total (TXN-29 to TXN-31).

/**
 * TXN-18, final review privacy 6 and 7: whether a Transaction waits on "Is this a Transfer?", so it is no spending and no
 * Bill payment until a Member decides; dismissing the question counts it again. The one answer Spending, Bills, anomalies and
 * the card-cycle tool use. Waiting shows on the Transaction itself (`transfer_waiting`) to all who see it, whoever the
 * question is held for; where that would reveal a Private other side, only those who see the question or that side leave it out.
 * A refund of one still waiting waits with it; so does a debit that may be the other side of a credit waiting, in another Account.
 */
export function waitingOnTransfer(eb: ExpressionBuilder<Tables, 'transaction'>) {
  const asked = (transactionId: 'transaction.id' | 'transaction.refund_of') =>
    eb.or([
      eb.exists(eb.selectFrom('transaction as waiting').select('waiting.id').whereRef('waiting.id', '=', transactionId).where('waiting.transfer_waiting', '=', 1)),
      eb.exists(eb.selectFrom('review_item').innerJoin('transaction_capture', 'transaction_capture.capture_id', 'review_item.capture_id').select('review_item.id').whereRef('transaction_capture.transaction_id', '=', transactionId).where('review_item.kind', '=', 'finance.transfer')),
    ])
  return eb.or([
    asked('transaction.id'),
    asked('transaction.refund_of'),
    eb.and([
      eb('transaction.direction', '=', 'debit'),
      eb.exists(
        eb
          .selectFrom('transaction as other')
          .select('other.id')
          .where('other.direction', '=', 'credit')
          .whereRef('other.account_id', '!=', 'transaction.account_id')
          .whereRef('other.amount_minor', '=', 'transaction.amount_minor')
          .whereRef('other.currency', '=', 'transaction.currency')
          .where(sql<boolean>`${sql.ref('other.on_date')} between date(${sql.ref('transaction.on_date')}, '-3 days') and date(${sql.ref('transaction.on_date')}, '+3 days')`)
          .where((w) =>
            w.or([
              w('other.transfer_waiting', '=', 1),
              w.exists(w.selectFrom('transaction_capture as behind').innerJoin('review_item as asked', 'asked.capture_id', 'behind.capture_id').select('asked.id').whereRef('behind.transaction_id', '=', 'other.id').where('asked.kind', '=', 'finance.transfer')),
            ]),
          ),
      ),
    ]),
  ])
}

/**
 * Home-currency units for one unit of `currency` on `date`, as an exact decimal (`'83.5'`), or null when no rate is known for
 * that day. A decimal string, so a rate is never rounded by floating point on its way in.
 */
export type Rates = (currency: string, date: string) => string | null

// No rates at all: each foreign amount is listed as not converted. The route gives the stored rates (`ratesOf`, #57).
export const noRates: Rates = () => null

/** What a total can be grouped by (TXN-31). */
export const groupings = ['account', 'spender', 'category', 'payee'] as const
export type Grouping = (typeof groupings)[number]

/** One debit, or one refund (negative), that counts towards spending. */
export interface Spent {
  amountMinor: number
  currency: string
  date: string
  group: { id: string | null; name: string }
}

/**
 * TXN-30: spending in the Home currency, each foreign amount converted at its own date's rate, by group. An amount with no
 * rate for its date is listed by currency in `unconverted`, never guessed at.
 */
/**
 * An amount in minor units times a decimal rate, in whole minor units, exactly: halves round away from zero, so a purchase
 * and its full refund convert to amounts that cancel (TXN-30).
 */
export function converted(amountMinor: number, rate: string): number {
  const match = /^(\d+)(?:\.(\d+))?$/.exec(rate)
  if (!match) throw new Error(`Not a rate: ${rate}`)
  const decimals = match[2] ?? ''
  const scale = 10n ** BigInt(decimals.length)
  const product = BigInt(amountMinor) * BigInt(match[1]! + decimals)
  const magnitude = (2n * (product < 0n ? -product : product) + scale) / (2n * scale)
  return Number(product < 0n ? -magnitude : magnitude)
}

export function totalled(spent: readonly Spent[], home: string, rateOn: Rates) {
  const groups = new Map<string | null, { id: string | null; name: string; amountMinor: number }>()
  const unconverted = new Map<string, number>()
  for (const { amountMinor, currency, date, group } of spent) {
    // Minor units of INR and USD are both hundredths (TXN-29), so a rate between whole units converts minor units too.
    const rate = currency === home ? '1' : rateOn(currency, date)
    if (rate === null) {
      unconverted.set(currency, (unconverted.get(currency) ?? 0) + amountMinor)
      continue
    }
    const total = groups.get(group.id) ?? { ...group, amountMinor: 0 }
    total.amountMinor += converted(amountMinor, rate)
    groups.set(group.id, total)
  }
  const sorted = [...groups.values()].sort((a, b) => b.amountMinor - a.amountMinor || a.name.localeCompare(b.name))
  return {
    currency: home,
    totalMinor: sorted.reduce((sum, group) => sum + group.amountMinor, 0),
    groups: sorted,
    unconverted: [...unconverted].sort().map(([currency, amountMinor]) => ({ currency, amountMinor })),
  }
}

export interface Period {
  /** The month, `YYYY-MM`, and its first and last days. */
  month: string
  from: string
  to: string
  by: Grouping
  /** A scope of Persons, their ids joined by commas: only what they spent (TXN-31). Left out: the whole Almirah, as visible to the Viewer. */
  persons?: string
}

/**
 * TXN-31: the debits, and refunds of them (negative), in a period on the Accounts the Viewer sees and counts in totals, leaving
 * out every Transfer they see both sides of (TXN-18). A Transfer whose other side they cannot see is, to them, spending, so
 * nothing about that side shows. With `persons`, only what they spent. Each with the Transaction, Account, Spender, Payee and
 * Category it counts under, for Spending's groups and Ask's rows (ASK-9).
 */
export async function spentIn(scoped: Pick<Scoped<Tables>, 'selectFrom'>, { from, to, persons }: Pick<Period, 'from' | 'to' | 'persons'>) {
  // An empty scope is nobody's spending; '' matches no Person.
  const scope = persons?.split(',').filter(Boolean) ?? []
  const rows = await scoped
    .selectFrom('transaction')
    .innerJoin('account', 'account.id', 'transaction.account_id')
    // A refund is of a purchase on its own Account, so the purchase is seen when the refund is.
    .leftJoin('transaction as purchase', 'purchase.id', 'transaction.refund_of')
    // A refund counts against its purchase's Category and Payee as they are now (TXN-22, review finding 6).
    .leftJoin('payee', (join) => join.on((eb) => eb('payee.id', '=', eb.fn.coalesce('purchase.payee_id', 'transaction.payee_id'))))
    .leftJoin('category', (join) => join.on((eb) => eb('category.id', '=', eb.fn.coalesce('purchase.category_id', 'transaction.category_id'))))
    .leftJoin('category as grp', 'grp.id', 'category.parent_id')
    .select(['transaction.id', 'transaction.amount_minor', 'transaction.currency', 'transaction.direction', 'transaction.on_date', 'account.id as account_id', 'account.name as account_name', 'transaction.spender_id', 'purchase.spender_id as purchase_spender_id', 'payee.id as payee_id', 'payee.name as payee_name', 'payee.kind as payee_kind', 'category.id as category_id', 'category.name as category_name', 'grp.name as group_name'])
    .where('account.proposed_for', 'is', null)
    .where('account.in_totals', '=', 1)
    // Debits, and refunds of them (TXN-22).
    .where((eb) => eb.or([eb('transaction.direction', '=', 'debit'), eb('transaction.refund_of', 'is not', null)]))
    .where('transaction.on_date', '>=', from)
    .where('transaction.on_date', '<=', to)
    .where('transaction.id', 'not in', scoped.selectFrom('transfer').select('debit_id'))
    .where('transaction.id', 'not in', scoped.selectFrom('transfer').select('credit_id').where('credit_id', 'is not', null))
    // TXN-18: one still waiting on "Is this a Transfer?" is not counted until a Member decides; dismissing it counts it again.
    .where((eb) => eb.not(waitingOnTransfer(eb)))
    .orderBy('transaction.on_date')
    .orderBy('transaction.id')
    .execute()
  return (
    rows
      // A refund counts against whoever spent what it gives back, in its own period (TXN-22, TXN-31).
      .map((row) => ({ ...row, spender_id: row.direction === 'credit' ? row.purchase_spender_id : row.spender_id, amount_minor: row.direction === 'debit' ? row.amount_minor : -row.amount_minor }))
      .filter((row) => persons === undefined || scope.includes(row.spender_id ?? ''))
  )
}
export type SpentRow = Awaited<ReturnType<typeof spentIn>>[number]

/** How a Transaction counts under each grouping (TXN-31); `names` are the Persons' names by id, for Spender. */
export const groupOf = (by: Grouping, row: SpentRow, names: ReadonlyMap<string, string>): Spent['group'] => {
  switch (by) {
    case 'account':
      return { id: row.account_id, name: row.account_name }
    case 'spender':
      return { id: row.spender_id, name: (row.spender_id && names.get(row.spender_id)) ?? 'No Spender' }
    case 'category':
      // No Category is Uncategorised.
      return row.category_id && row.category_name ? { id: row.category_id, name: categoryName(row.group_name, row.category_name) } : { id: null, name: 'Uncategorised' }
    case 'payee':
      return row.payee_id && row.payee_name ? { id: row.payee_id, name: row.payee_name } : { id: null, name: 'No Payee' }
  }
}

/** TXN-31: the period's spending (`spentIn`), totalled by `by`, and whether the Viewer cannot see every Account. */
export async function spendingOf(scoped: Scoped<Tables>, { from, to, by, persons }: Period, home: string, rateOn: Rates = noRates) {
  const rows = await spentIn(scoped, { from, to, persons })
  const names = new Map((await scoped.selectFrom('person').select(['id', 'name']).execute()).map((person) => [person.id, person.name]))
  const spent = rows.map((row) => ({ amountMinor: row.amount_minor, currency: row.currency, date: row.on_date, group: groupOf(by, row, names) }))
  return { ...totalled(spent, home, rateOn), asVisibleToYou: await scoped.hidesAny('account') }
}
