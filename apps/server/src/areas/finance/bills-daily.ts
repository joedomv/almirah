import type { Scoped } from '../../core/visibility/visibility.ts'
import { rechecked, rolledOver, suggestOwn, suggestRepeated } from './bills.ts'
import type { AlertFields } from './parsers/alert.ts'
import { billed } from './proposed.ts'
import type { Tables } from './schema/tables.ts'

/** Once a day (CAT-25 needs no more: a Cycle's status is worked out from today when it is read). */
export const BILLS_EVERY_MS = 24 * 60 * 60_000

/**
 * Finance's daily Bills job, run for each Member as them (`core.memberJob`): the upcoming notices still waiting for their
 * Account are tried again (CAP-19); Payees paid steadily, and cards and loans, get a suggested Bill (CAT-18, CAT-20, CAT-29); and each Bill's
 * next Cycle is started once its last is due (CAT-22).
 */
export const billsDaily = (today: () => string) => (scoped: Scoped<Tables>) =>
  scoped.transaction(async (write) => {
    const waiting = await write.selectFrom('capture').select(['id', 'person_id', 'fields']).where('kind', 'like', 'finance.upcoming.%').where('status', '=', 'new').orderBy('id').execute()
    for (const capture of waiting) {
      const fields: AlertFields | null = capture.fields ? JSON.parse(capture.fields) : null
      if (!fields || fields.amountMinor === null || fields.date === null) continue
      const status = await billed(write, { id: capture.id, personId: capture.person_id, fields: { ...fields, amountMinor: fields.amountMinor, date: fields.date } })
      if (status !== 'new') await write.update('capture', capture.id, { status })
    }
    await suggestRepeated(write, today())
    await suggestOwn(write)
    await rolledOver(write, today())
    // ADR 0014: and what a change of Owner or Private made unfit to show paid, among the Bills the Member who made it could not see.
    await rechecked(write)
  })
