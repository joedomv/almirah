import type { Capturing, Step } from '../../core/core.ts'
import { newId } from '../../core/db/id.ts'
import type { Writer } from '../../core/visibility/visibility.ts'
import { extraction } from './extraction.ts'
import { upcoming } from './bills.ts'
import { classify, place, raise, respend, type Placed, type Readable } from './merging.ts'
import type { AlertFields, Identifier } from './parsers/alert.ts'
import { rules } from './parsers/index.ts'
import { statementMail } from './statements/index.ts'
import type { Tables } from './schema/tables.ts'

/**
 * TXN-6, TXN-7: a new Account for an institution and identifier the Member's Accounts do not have, held for that Member alone:
 * they own it, and it is Private, until they confirm it.
 */
export async function propose(write: Writer<Tables>, personId: string, { institution, identifier, accountKind, currency }: Pick<AlertFields, 'institution' | 'accountKind' | 'currency'> & { identifier: Identifier }): Promise<Placed> {
  const id = newId()
  await write.insert('account', { id, name: `${institution} ending ${identifier.value}`, kind: accountKind, institution, currency, owner_id: personId, private: 1, in_totals: 1, proposed_for: personId })
  await write.insert('account_identifier', { id: newId(), account_id: id, type: identifier.type, value: identifier.value })
  return { id, owner_id: personId }
}

/**
 * The Accounts an alert's identifier may name, among the inbox's Member's own and the Almirah's at its institution (TXN-8):
 * those with that identifier; for a partial one, those with an identifier of its type that ends with its digits (TXN-3).
 */
export const named = (write: Writer<Tables>, personId: string | null, institution: string, identifier: Identifier) =>
  write
    .selectFrom('account_identifier')
    .innerJoin('account', 'account.id', 'account_identifier.account_id')
    .select(['account.id', 'account.owner_id', 'account.kind', 'account.currency'])
    .distinct()
    .where('account.institution', '=', institution)
    .where('account_identifier.type', '=', identifier.type)
    .where('account_identifier.value', identifier.partial ? 'like' : '=', identifier.partial ? `%${identifier.value}` : identifier.value)
    .where((eb) => eb.or([eb('account.owner_id', '=', personId), eb('account.owner_id', 'is', null)]))
    .execute()

const hasIdentifier = async (write: Writer<Tables>, accountId: string, { type, value }: Identifier) =>
  (await write.selectFrom('account_identifier').select('id').where('account_id', '=', accountId).where('type', '=', type).where('value', '=', value).executeTakeFirst()) !== undefined

/**
 * The Account a partial identifier routes to by itself: the only one it may name, and only once a Member has picked that
 * Account for those digits before (TXN-3, TXN-9).
 */
async function remembered(write: Writer<Tables>, personId: string, institution: string, identifier: Identifier) {
  const [account, ...others] = await named(write, personId, institution, identifier)
  return account && others.length === 0 && (await hasIdentifier(write, account.id, identifier)) ? account : undefined
}

/** A Member picked this Account for an alert with a partial identifier: its digits are remembered on it, so the next such alert routes by itself. */
export async function rememberPartial(write: Writer<Tables>, accountId: string, { identifier }: AlertFields) {
  if (identifier?.partial && !(await hasIdentifier(write, accountId, identifier))) await write.insert('account_identifier', { id: newId(), account_id: accountId, type: identifier.type, value: identifier.value })
}

/**
 * Finance's Captures (ADR 0009): each goes to the one Account its institution and identifier name, among the inbox's
 * Member's own and the Almirah's: another Member's Account is never a match, however visible (TXN-8). Two matches go to
 * Review; none proposes an Account (TXN-6). On its Account it joins the Transaction it matches, or makes one (TXN-10).
 */
export const capturing: Capturing<AlertFields, Tables> = {
  area: 'finance',
  rules,
  extraction,
  setAside: statementMail,
  async route(capture, write) {
    const { fields } = capture
    const { identifier, amountMinor, date } = fields
    // CAP-16: an alert whose amount or date could not be read waits for a Member to look at it, an upcoming one too.
    if (amountMinor === null || date === null) return raise(write, capture, 'finance.unreadable')
    // CAP-19: an upcoming payment never makes a Transaction; it suggests or updates its Bill (CAT-17, CAT-23).
    if (capture.kind.startsWith('finance.upcoming.')) return billed(write, { ...capture, fields: { ...fields, amountMinor, date } })
    // TXN-9: an alert that names no account waits for a Member to pick one.
    if (!identifier) return raise(write, capture, 'finance.no-account')
    const readable = { ...capture, fields: { ...fields, amountMinor, date } }
    // TXN-3: a few last digits may end several identifiers, so they never propose an Account; a Member picks one.
    if (identifier.partial) {
      const account = await remembered(write, capture.personId, fields.institution, identifier)
      return account ? placed(write, readable, account) : raise(write, capture, 'finance.no-account')
    }
    const matches = await named(write, capture.personId, fields.institution, identifier)
    if (matches.length > 1) return raise(write, capture, 'finance.two-accounts')
    const account = matches[0] ?? (await propose(write, capture.personId, { ...fields, identifier }))
    return placed(write, readable, account)
  },
}

/** An alert on its Account (TXN-10), and the balance it states kept as a Balance snapshot on its day (TXN-23). */
async function placed(write: Writer<Tables>, capture: Readable, account: Placed) {
  const status = await place(write, capture, account)
  const { balanceMinor, date } = capture.fields
  if (balanceMinor !== undefined) await write.insert('balance_snapshot', { id: newId(), account_id: account.id, on_date: date, amount_minor: balanceMinor, source: 'alert' })
  return status
}

/**
 * CAP-19: an upcoming payment goes to its Bill on the one Account it names, as an alert would (TXN-8). With none, or
 * several, or only a proposed one, it stays `new` and is tried again each day (`billsDaily`).
 */
export async function billed(write: Writer<Tables>, capture: Readable) {
  const { identifier, institution } = capture.fields
  if (!identifier) return 'new' as const
  const accounts = identifier.partial ? [await remembered(write, capture.personId ?? '', institution, identifier)].filter((a) => a !== undefined) : await named(write, capture.personId, institution, identifier)
  return accounts.length === 1 ? upcoming(write, accounts[0]!.id, capture.fields) : ('new' as const)
}

/** A proposed Account the Viewer may confirm: one held for them, as no other can be seen (TXN-7, TXN-8). */
export const proposal = (write: Writer<Tables>, id: string) => write.selectFrom('account').select(['id', 'institution', 'kind', 'currency']).where('id', '=', id).where('proposed_for', 'is not', null).executeTakeFirst()

/**
 * Once a proposed Account is confirmed: each Transaction's Spender follows its new Owner (TXN-17), unless a Member set it
 * (TXN-14), and each is paired as a Transfer if it can be (TXN-18). The Captures behind them follow the Account by its declaration.
 */
export async function settle(write: Writer<Tables>, account: Placed) {
  for (const { id } of await write.selectFrom('transaction').select('id').where('account_id', '=', account.id).orderBy('id').execute()) {
    await respend(write, id, account)
    await classify(write, id)
  }
}

/**
 * APP-24, APP-29: "Confirm Accounts" on the Member's "Get started" card. Proposals are held for the Member alone, so the
 * count is only ever their own. Done whenever none waits for them; a new proposal makes it "to do" again.
 */
export const confirmAccounts: Step<Tables> = {
  key: 'accounts',
  title: 'Confirm Accounts',
  href: '/notifications',
  async state(scoped, viewer) {
    const waiting = (await scoped.selectFrom('account').select('id').where('proposed_for', '=', viewer.personId).execute()).length
    if (waiting) return { done: false, detail: `${waiting === 1 ? '1 Account is' : `${waiting} Accounts are`} waiting for you to name them and set Owner and Private.` }
    return { done: true, detail: 'No Account is waiting for you.' }
  },
}
