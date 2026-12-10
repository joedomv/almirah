import type { Capturing, NewCapture } from '../../core/core.ts'
import { newId } from '../../core/db/id.ts'
import type { Writer } from '../../core/visibility/visibility.ts'
import { place, raise, respend, type Placed } from './merging.ts'
import type { AlertFields, Identifier } from './parsers/alert.ts'
import { rules } from './parsers/index.ts'
import type { Tables } from './schema/tables.ts'

/**
 * TXN-6, TXN-7: a new Account for an institution and identifier the Member's Accounts do not have, held for that Member alone:
 * they own it, and it is Private, until they confirm it.
 */
async function propose(capture: NewCapture<AlertFields & { identifier: Identifier }>, write: Writer<Tables>): Promise<Placed> {
  const { institution, identifier, accountKind, currency } = capture.fields
  const id = newId()
  await write.insert('account', { id, name: `${institution} ending ${identifier.value}`, kind: accountKind, institution, currency, owner_id: capture.personId, private: 1, in_totals: 1, proposed_for: capture.personId })
  await write.insert('account_identifier', { id: newId(), account_id: id, type: identifier.type, value: identifier.value })
  return { id, owner_id: capture.personId }
}

/**
 * Finance's Captures (ADR 0009): each goes to the one Account its institution and identifier name, among the inbox's
 * Member's own and the Almirah's: another Member's Account is never a match, however visible (TXN-8). Two matches go to
 * Review; none proposes an Account (TXN-6). On its Account it joins the Transaction it matches, or makes one (TXN-10).
 */
export const capturing: Capturing<AlertFields, Tables> = {
  area: 'finance',
  rules,
  async route(capture, write) {
    const { fields } = capture
    const { identifier, amountMinor, date } = fields
    // CAP-16: an alert whose amount or date could not be read waits for a Member to look at it, an upcoming one too.
    if (amountMinor === null || date === null) return raise(write, capture, 'finance.unreadable')
    // CAP-19: an upcoming payment never makes a Transaction; it waits for its Bill (#52).
    if (capture.kind.startsWith('finance.upcoming.')) return 'new'
    // TXN-9: an alert that names no account waits for a Member to pick one.
    if (!identifier) return raise(write, capture, 'finance.no-account')
    const matches = await write
      .selectFrom('account_identifier')
      .innerJoin('account', 'account.id', 'account_identifier.account_id')
      .select(['account.id', 'account.owner_id'])
      .distinct()
      .where('account.institution', '=', fields.institution)
      .where('account_identifier.type', '=', identifier.type)
      .where('account_identifier.value', '=', identifier.value)
      .where((eb) => eb.or([eb('account.owner_id', '=', capture.personId), eb('account.owner_id', 'is', null)]))
      .execute()
    if (matches.length > 1) return raise(write, capture, 'finance.two-accounts')
    const account = matches[0] ?? (await propose({ ...capture, fields: { ...fields, identifier } }, write))
    return place(write, { ...capture, fields: { ...fields, amountMinor, date } }, account)
  },
}

/** A proposed Account the Viewer may confirm: one held for them, as no other can be seen (TXN-7, TXN-8). */
export const proposal = (write: Writer<Tables>, id: string) => write.selectFrom('account').select(['id', 'institution']).where('id', '=', id).where('proposed_for', 'is not', null).executeTakeFirst()

/**
 * Once a proposed Account is confirmed: each Transaction's Spender follows its new Owner (TXN-17), unless a Member set it
 * (TXN-14). The Captures behind them follow the Account by its declaration.
 */
export async function settle(write: Writer<Tables>, account: Placed) {
  for (const { id } of await write.selectFrom('transaction').select('id').where('account_id', '=', account.id).execute()) await respend(write, id, account)
}
