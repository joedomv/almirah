import type { Capturing, NewCapture } from '../../core/core.ts'
import { newId } from '../../core/db/id.ts'
import type { Writer } from '../../core/visibility/visibility.ts'
import { made, place, raise, type Placed } from './merging.ts'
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
    // TXN-9: an alert that names no account waits for a Member to pick one; one whose amount or date could not be read, for them to look at.
    if (amountMinor === null || date === null) return raise(write, capture, 'finance.unreadable')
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
 * Once a proposed Account is confirmed as `account`, or its Transactions moved into it: each Transaction's Spender follows
 * the Account's Owner (TXN-17). The Captures behind them follow the Account by its declaration.
 */
export async function settle(write: Writer<Tables>, account: { id: string; owner_id: string | null }, from: string) {
  for (const { id, spender_id } of await write.selectFrom('transaction').select(['id', 'spender_id']).where('account_id', '=', from).execute()) {
    // Before, the Owner was the inbox's Member, so the Spender was too: only a Person as Owner changes it.
    await write.update('transaction', id, { account_id: account.id, spender_id: account.owner_id ?? spender_id })
  }
}

/**
 * TXN-15: undoes a merge. The chosen Capture leaves its Transaction for a new one of its own, made from its fields alone.
 * A string says why not; undefined when the Viewer can see no such Transaction.
 */
export async function split(write: Writer<Tables>, transactionId: string, captureId: string): Promise<string | undefined | { id: string }> {
  const transaction = await write.selectFrom('transaction').innerJoin('account', 'account.id', 'transaction.account_id').select(['transaction.id', 'account.id as account_id', 'account.owner_id']).where('transaction.id', '=', transactionId).executeTakeFirst()
  if (!transaction) return undefined
  const links = await write.selectFrom('transaction_capture').innerJoin('capture', 'capture.id', 'transaction_capture.capture_id').select(['transaction_capture.id', 'capture.id as capture_id', 'capture.person_id', 'capture.fields']).where('transaction_capture.transaction_id', '=', transactionId).execute()
  const link = links.find((l) => l.capture_id === captureId)
  if (!link) return 'That Capture is not behind this Transaction.'
  if (links.length < 2) return 'This is the only Capture behind the Transaction, so there is no merge to undo.'
  const fields: AlertFields | null = link.fields === null ? null : JSON.parse(link.fields)
  if (!fields || fields.amountMinor === null || fields.date === null) return 'That Capture has no amount or date to make a Transaction from.'
  const id = await made(write, { id: captureId, personId: link.person_id, fields: { ...fields, amountMinor: fields.amountMinor, date: fields.date } }, { id: transaction.account_id, owner_id: transaction.owner_id })
  await write.update('transaction_capture', link.id, { transaction_id: id })
  return { id }
}

