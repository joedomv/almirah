import type { Capturing, NewCapture } from '../../core/core.ts'
import { newId } from '../../core/db/id.ts'
import type { Writer } from '../../core/visibility/visibility.ts'
import type { AlertFields } from './parsers/alert.ts'
import { rules } from './parsers/index.ts'
import type { FinanceTables } from './schema/tables.ts'

// Finance's tables, the Captures behind Transactions, and the People it names.
export type Tables = FinanceTables & { person: { id: string }; capture: { id: string; private: number } }

/** TXN-17: the card's holder when one is named; else the Account's Owner when that is a Person; else the Member whose inbox it came from. */
export const spenderOf = (holderId: string | null, ownerId: string | null, inboxPersonId: string) => holderId ?? ownerId ?? inboxPersonId

/**
 * TXN-6, TXN-7: a new Account for an institution and identifier the Member's Accounts do not have, proposed to that Member alone:
 * they own it and it is Private until they confirm it.
 */
async function propose(capture: NewCapture<AlertFields>, write: Writer<Tables>) {
  const { institution, identifier, accountKind, currency } = capture.fields
  const id = newId()
  await write.insert('account', { id, name: `${institution} ending ${identifier.value}`, kind: accountKind, institution, currency, owner_id: capture.personId, private: 1, in_totals: 1, proposed: 1 })
  await write.insert('account_identifier', { id: newId(), account_id: id, type: identifier.type, value: identifier.value })
  return { id, owner_id: capture.personId, holder_id: null }
}

/**
 * Finance's Captures (ADR 0009): each becomes a provisional Transaction on the Account its institution and identifier name,
 * among those the inbox's Member can see; a confirmed Account before a proposed one. Merging into an earlier Transaction is #43's.
 */
export const capturing: Capturing<AlertFields, Tables> = {
  area: 'finance',
  rules,
  async route(capture, write) {
    const { fields } = capture
    const known = await write
      .selectFrom('account_identifier')
      .innerJoin('account', 'account.id', 'account_identifier.account_id')
      .select(['account.id', 'account.owner_id', 'account_identifier.holder_id'])
      .where('account.institution', '=', fields.institution)
      .where('account_identifier.type', '=', fields.identifier.type)
      .where('account_identifier.value', '=', fields.identifier.value)
      .orderBy('account.proposed')
      .orderBy('account.id')
      .executeTakeFirst()
    const account = known ?? (await propose(capture, write))
    const transactionId = newId()
    await write.insert('transaction', {
      id: transactionId,
      account_id: account.id,
      on_date: fields.date,
      amount_minor: fields.amountMinor,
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

/** A proposed Account the Viewer may confirm: their own (TXN-8). */
export const proposedTo = (write: Writer<Tables>, personId: string, id: string) =>
  write.selectFrom('account').select(['id', 'owner_id']).where('id', '=', id).where('proposed', '=', 1).where('owner_id', '=', personId).executeTakeFirst()

/**
 * Once a proposed Account is confirmed as `account`, or its Transactions moved into it: each Transaction's Spender follows
 * the Account's Owner (TXN-17), and each Capture behind them is Private exactly when the Account is.
 */
export async function settle(write: Writer<Tables>, account: { id: string; owner_id: string | null; private: number }, from: string) {
  const moved = await write
    .selectFrom('transaction')
    .leftJoin('transaction_capture', 'transaction_capture.transaction_id', 'transaction.id')
    .select(['transaction.id', 'transaction.spender_id', 'transaction_capture.capture_id'])
    .where('transaction.account_id', '=', from)
    .execute()
  for (const { id, spender_id, capture_id } of moved) {
    // Before, the Owner was the inbox's Member, so the Spender was too: only a Person as Owner changes it.
    await write.update('transaction', id, { account_id: account.id, spender_id: account.owner_id ?? spender_id })
    if (capture_id) await write.update('capture', capture_id, { private: account.private })
  }
}
