import type { Capturing, NewCapture } from '../../core/core.ts'
import { newId } from '../../core/db/id.ts'
import type { Writer } from '../../core/visibility/visibility.ts'
import type { AlertFields, Identifier } from './parsers/alert.ts'
import { rules } from './parsers/index.ts'
import type { FinanceTables } from './schema/tables.ts'

// Finance's tables, and the People it names.
export type Tables = FinanceTables & { person: { id: string } }

/** TXN-17: the card's holder when one is named; else the Account's Owner when that is a Person; else the Member whose inbox it came from. */
export const spenderOf = (holderId: string | null, ownerId: string | null, inboxPersonId: string) => holderId ?? ownerId ?? inboxPersonId

/**
 * TXN-6, TXN-7: a new Account for an institution and identifier the Member's Accounts do not have, held for that Member alone:
 * they own it, and it is Private, until they confirm it.
 */
async function propose(capture: NewCapture<AlertFields & { identifier: Identifier }>, write: Writer<Tables>) {
  const { institution, identifier, accountKind, currency } = capture.fields
  const id = newId()
  await write.insert('account', { id, name: `${institution} ending ${identifier.value}`, kind: accountKind, institution, currency, owner_id: capture.personId, private: 1, in_totals: 1, proposed_for: capture.personId })
  await write.insert('account_identifier', { id: newId(), account_id: id, type: identifier.type, value: identifier.value })
  return { id, owner_id: capture.personId, holder_id: null }
}

/**
 * Finance's Captures (ADR 0009): each becomes a provisional Transaction on the one Account its institution and identifier name,
 * among the inbox's Member's own and the Almirah's: another Member's Account is never a match, however visible (TXN-8).
 * Two matches go to Review; none proposes an Account (TXN-6). Merging into an earlier Transaction is #43's.
 */
export const capturing: Capturing<AlertFields, Tables> = {
  area: 'finance',
  rules,
  async route(capture, write) {
    const { fields } = capture
    const { identifier } = fields
    // TXN-9: an alert that names no account waits for a Member to pick one; so does one whose amount or date could not be read.
    const { amountMinor, date } = fields
    if (!identifier || amountMinor === null || date === null) return 'review'
    const matches = await write
      .selectFrom('account_identifier')
      .innerJoin('account', 'account.id', 'account_identifier.account_id')
      .select(['account.id', 'account.owner_id', 'account_identifier.holder_id'])
      .distinct()
      .where('account.institution', '=', fields.institution)
      .where('account_identifier.type', '=', identifier.type)
      .where('account_identifier.value', '=', identifier.value)
      .where((eb) => eb.or([eb('account.owner_id', '=', capture.personId), eb('account.owner_id', 'is', null)]))
      .execute()
    if (matches.length > 1) return 'review'
    const account = matches[0] ?? (await propose({ ...capture, fields: { ...fields, identifier } }, write))
    const transactionId = newId()
    await write.insert('transaction', {
      id: transactionId,
      account_id: account.id,
      on_date: date,
      amount_minor: amountMinor,
      currency: fields.currency,
      direction: fields.direction,
      description: fields.description,
      spender_id: spenderOf(account.holder_id, account.owner_id, capture.personId),
      status: 'provisional',
    })
    await write.insert('transaction_capture', { id: newId(), transaction_id: transactionId, capture_id: capture.id })
    return 'merged'
  },
}

/** A proposed Account the Viewer may confirm: one held for them, as no other can be seen (TXN-7, TXN-8). */
export const proposal = (write: Writer<Tables>, id: string) => write.selectFrom('account').select(['id', 'institution']).where('id', '=', id).where('proposed_for', 'is not', null).executeTakeFirst()

/**
 * Once a proposed Account is confirmed as `account`, or its Transactions moved into it: each Transaction's Spender follows
 * the Account's Owner (TXN-17). The Captures behind them follow the Account by its declaration.
 */
export async function settle(write: Writer<Tables>, account: { id: string; owner_id: string | null }, from: string) {
  for (const { id, spender_id } of await write.selectFrom('transaction').select(['id', 'spender_id']).where('account_id', '=', from).execute()) {
    // Before, the Owner was the inbox's Member, so the Spender was too: only a Person as Owner changes it.
    await write.update('transaction', id, { account_id: account.id, spender_id: account.owner_id ?? spender_id })
  }
}
