import type { Writer } from '../../core/visibility/visibility.ts'
import type { Tables } from './schema/tables.ts'

// Overdraft loans (TXN-32 to TXN-38): what is owed, the limit the lender lowers over time, and what is available to withdraw.

type Read = Pick<Writer<Tables>, 'selectFrom'>

/**
 * What is owed on a loan at the end of a day (today when left out): its newest Balance snapshot on or before it, plus what was
 * drawn and less what was paid in after it, up to that day (CAT-29, HLD-18). Below zero when more is parked than is owed.
 */
export async function owedOn(read: Read, accountId: string, on?: string) {
  const snapshot = await read
    .selectFrom('balance_snapshot')
    .select(['on_date', 'amount_minor'])
    .where('account_id', '=', accountId)
    .$if(on !== undefined, (query) => query.where('on_date', '<=', on!))
    .orderBy('on_date', 'desc')
    .orderBy('id', 'desc')
    .executeTakeFirst()
  const since = await read
    .selectFrom('transaction')
    .select(['direction', 'amount_minor'])
    .where('account_id', '=', accountId)
    .$if(snapshot !== undefined, (query) => query.where('on_date', '>', snapshot!.on_date))
    .$if(on !== undefined, (query) => query.where('on_date', '<=', on!))
    .execute()
  return since.reduce((sum, t) => sum + (t.direction === 'debit' ? t.amount_minor : -t.amount_minor), snapshot?.amount_minor ?? 0)
}

/** The newest limit of an Overdraft loan on or before a day, with what its statement said beside it. */
export const limitOn = (read: Read, accountId: string, on: string) =>
  read
    .selectFrom('account_limit')
    .select(['on_date', 'limit_minor', 'rate_bp', 'interest_minor', 'interest_saved_minor'])
    .where('account_id', '=', accountId)
    .where('on_date', '<=', on)
    .orderBy('on_date', 'desc')
    .orderBy('id', 'desc')
    .executeTakeFirst()

/**
 * TXN-33, TXN-38: an Overdraft loan on a day: its limit and the day it was stated, what is owed, "available to withdraw" (the
 * limit less what is owed; never counted in net worth), and the rate, interest and interest saved its statement gave. Null
 * until a limit is known.
 */
export async function overdraftOn(read: Read, accountId: string, on: string) {
  const limit = await limitOn(read, accountId, on)
  if (!limit) return null
  const owedMinor = await owedOn(read, accountId, on)
  return {
    limitMinor: limit.limit_minor,
    limitOn: limit.on_date,
    owedMinor,
    availableMinor: limit.limit_minor - owedMinor,
    rateBp: limit.rate_bp,
    interestMinor: limit.interest_minor,
    interestSavedMinor: limit.interest_saved_minor,
  }
}
