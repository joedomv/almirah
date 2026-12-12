import { Hono } from 'hono'
import { alwaysSays } from './statements/reading.ts'
import { sql, type ExpressionBuilder } from 'kysely'
import { validator } from 'hono/validator'
import type { Core, SignedIn } from '../../core/core.ts'
import { newId } from '../../core/db/id.ts'
import { Refused, type Scoped, type Viewer, type Writer } from '../../core/visibility/visibility.ts'
import { billRoutes } from './bill-routes.ts'
import { investmentRoutes } from './investment-routes.ts'
import { crossCheckRoutes } from './cross-check.ts'
import { estimated, rechecked, repaid } from './bills.ts'
import { catalogueRoutes, categoryName } from './catalogue.ts'
import { attach, classify, memberSet, split } from './merging.ts'
import { corrected, refusal, resided, setByMember, type CategoryEdit } from './payees.ts'
import { proposal, settle } from './proposed.ts'
import { dated } from './parsers/alert.ts'
import { thenQuestioned } from './questions.ts'
import { decide, questionsView, reviewView, type Decision } from './review.ts'
import { overdraftOn, owedOn } from './overdraft.ts'
import { isDebt } from './statements/statement.ts'
import { holdingsOf } from './statements/holdings.ts'
import { netWorthOf, TooLarge } from './prices/net-worth.ts'
import { ratesOf } from './prices/valuation.ts'
import { failingFeeds } from './prices/market.ts'
import { dayOf } from './prices/feeds.ts'
import { decided, unplaced } from './statements/statements.ts'
import { accountKinds, type AccountKind, type Tables } from './schema/tables.ts'
import { groupings, spendingOf, type Grouping } from './spending.ts'
import { linkByMember, unlink, type Linker } from './transfers.ts'

/** What a Member may change on an Account. */
export interface AccountEdit {
  name?: string
  kind?: AccountKind
  institution?: string | null
  /** A Person's id, or null for the Almirah. */
  ownerId?: string | null
  private?: boolean
  inTotals?: boolean
}

/** What a Member sends to add an Account. Its one currency is set here and never changed (TXN-1). */
export interface AccountInput extends AccountEdit {
  name: string
  kind: AccountKind
  ownerId: string | null
  currency: string
  /** The balance today, in whole minor units. A later balance is a new Balance snapshot. */
  balanceMinor?: number | null
}

/** The fields of a JSON object that was sent, or null when it is not one. */
const fieldsOf = (body: unknown): Record<string, unknown> | null =>
  typeof body === 'object' && body !== null && !Array.isArray(body) ? { ...body } : null

/** Checks the fields of an Account that were sent. Returns what is wrong, as a string. */
function checkedEdit(body: unknown): string | AccountEdit {
  const sent = fieldsOf(body)
  if (!sent) return 'Send the Account as a JSON object.'
  const edit: AccountEdit = {}
  if (sent.name !== undefined) {
    if (typeof sent.name !== 'string' || !sent.name.trim()) return 'Give the Account a name.'
    edit.name = sent.name.trim()
  }
  if (sent.kind !== undefined) {
    const kind = accountKinds.find((known) => known === sent.kind)
    if (!kind) return `The kind must be one of: ${accountKinds.join(', ')}.`
    edit.kind = kind
  }
  if (sent.institution !== undefined) {
    if (sent.institution !== null && typeof sent.institution !== 'string') return 'The institution must be text.'
    edit.institution = sent.institution?.trim() || null
  }
  if (sent.ownerId !== undefined) {
    if (sent.ownerId !== null && typeof sent.ownerId !== 'string') return 'Set ownerId to a Person, or to null for the Almirah.'
    edit.ownerId = sent.ownerId
  }
  for (const key of ['private', 'inTotals'] as const) {
    const value = sent[key]
    if (value === undefined) continue
    if (typeof value !== 'boolean') return `${key} must be true or false.`
    edit[key] = value
  }
  return edit
}

/** Checks a new Account: the fields above, and the ones it cannot do without. */
function checkedNew(body: unknown): string | AccountInput {
  const edit = checkedEdit(body)
  if (typeof edit === 'string') return edit
  const { name, kind, ownerId } = edit
  if (name === undefined) return 'Give the Account a name.'
  if (kind === undefined) return `The kind must be one of: ${accountKinds.join(', ')}.`
  if (ownerId === undefined) return 'Set ownerId to a Person, or to null for the Almirah.'
  const { currency, balanceMinor = null } = fieldsOf(body) ?? {}
  if (typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency)) return 'The currency must be an ISO code, such as INR.'
  if (balanceMinor !== null && (typeof balanceMinor !== 'number' || !Number.isSafeInteger(balanceMinor))) return 'The balance must be whole minor units, such as paise.'
  return { ...edit, name, kind, ownerId, currency, balanceMinor }
}

/** TXN-39, TXN-23: a value a Member gives an Account by hand, on a day up to today. */
export interface ValueInput {
  /** `YYYY-MM-DD`: the value counts from this day until a later one replaces it. */
  onDate: string
  amountMinor: number
  /** TXN-36: an Overdraft loan's limit (the principal outstanding) on that day, beside what is owed. */
  limitMinor?: number
}

/** Checks a value a Member sends. Returns what is wrong, as a string. */
function checkedValue(body: unknown, today: string): string | ValueInput {
  const sent = fieldsOf(body)
  if (!sent) return 'Send the value as a JSON object.'
  const { onDate, amountMinor, limitMinor } = sent
  const parts = typeof onDate === 'string' ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(onDate) : null
  if (!parts || !dated(parts[3]!, parts[2]!, parts[1]!)) return 'The day must be a real date, as YYYY-MM-DD.'
  if (parts[0] > today) return 'The day cannot be after today.'
  if (typeof amountMinor !== 'number' || !Number.isSafeInteger(amountMinor)) return 'The value must be whole minor units, such as paise.'
  if (limitMinor !== undefined && (typeof limitMinor !== 'number' || !Number.isSafeInteger(limitMinor) || limitMinor < 0)) return 'The limit must be whole minor units, such as paise.'
  return { onDate: parts[0], amountMinor, ...(limitMinor !== undefined && { limitMinor }) }
}

/** Why a value cannot go on an Account of this kind (TXN-36, TXN-39, review finding 12); undefined when it can. */
function refusedValue(kind: AccountKind, { amountMinor, limitMinor }: ValueInput) {
  if (limitMinor !== undefined && kind !== 'overdraft_loan') return 'Only an Overdraft loan has a limit.'
  // An asset valued by hand is worth nothing or more; a surplus is kept only when it is exact.
  if (kind === 'other_asset' && amountMinor < 0) return 'A value cannot be below zero.'
  if (limitMinor !== undefined && !Number.isSafeInteger(limitMinor - amountMinor)) return 'The limit less what is owed is too large to keep exactly.'
  return undefined
}

/** TXN-8: what a Member sends to confirm a proposed Account: a name, an Owner and a Private setting; or an Account it belongs to. */
type Confirmation = { accountId: string } | (AccountEdit & { name: string; ownerId: string | null; private: boolean })

function checkedConfirmation(body: unknown): string | Confirmation {
  const sent = fieldsOf(body)
  if (typeof sent?.accountId === 'string') return { accountId: sent.accountId }
  const edit = checkedEdit(body)
  if (typeof edit === 'string') return edit
  if (edit.name === undefined) return 'Give the Account a name.'
  if (edit.ownerId === undefined) return 'Set ownerId to a Person, or to null for the Almirah.'
  if (edit.private === undefined) return 'Say whether the Account is Private.'
  return { ...edit, name: edit.name, ownerId: edit.ownerId, private: edit.private }
}

/** APP-14: a decision on a Finance Review item: the Account it is about, or the Transaction it is (null for a payment of its own). */
function checkedDecision(body: unknown): string | Decision {
  const sent = fieldsOf(body)
  if (typeof sent?.accountId === 'string') return { accountId: sent.accountId }
  if (typeof sent?.categoryId === 'string') {
    if (sent.always !== undefined && typeof sent.always !== 'boolean') return 'always must be true or false.'
    const always = sent.always !== undefined && { always: sent.always }
    if (sent.payeeId === undefined) return { categoryId: sent.categoryId, ...always }
    // CAT-14: what a person's payments were for, naming exactly the payments the Member was shown (review finding 3).
    const { payeeId, paymentIds } = sent
    if (typeof payeeId !== 'string') return 'payeeId must be the Payee the question is about.'
    if (!Array.isArray(paymentIds) || !paymentIds.length || paymentIds.length > 500 || !paymentIds.every((id) => typeof id === 'string')) return 'paymentIds must be the payments you were shown.'
    return { payeeId, paymentIds: paymentIds.filter((id): id is string => typeof id === 'string'), categoryId: sent.categoryId, ...always }
  }
  if (sent && 'cycleId' in sent) return sent.cycleId === null || typeof sent.cycleId === 'string' ? { cycleId: sent.cycleId } : 'cycleId must be a Cycle, or null.'
  const { transactionId } = sent ?? {}
  if (transactionId === null || typeof transactionId === 'string') return { transactionId }
  return 'Send accountId; or transactionId: a Transaction, or null for a payment of its own; or categoryId; or cycleId.'
}

/** TXN-14: what a Member may set on a Transaction. A Transfer is linked at /transfers. */
interface TransactionEdit extends CategoryEdit {
  spenderId?: string | null
  notes?: string | null
  /** The purchase a credit refunds, on the same Account; null when it refunds nothing (TXN-22). */
  refundOf?: string | null
}

function checkedTransactionEdit(body: unknown): string | TransactionEdit {
  const sent = fieldsOf(body)
  if (!sent) return 'Send the changes as a JSON object.'
  const edit: TransactionEdit = {}
  for (const key of ['spenderId', 'notes', 'refundOf'] as const) {
    const value = sent[key]
    if (value === undefined) continue
    if (value !== null && typeof value !== 'string') return `${key} must be text, or null.`
    edit[key] = key === 'notes' ? value?.trim() || null : value
  }
  const { payeeId, categoryId, always } = sent
  if (payeeId !== undefined) {
    if (typeof payeeId !== 'string') return 'payeeId must be a Payee.'
    edit.payeeId = payeeId
  }
  if (categoryId !== undefined) {
    if (categoryId !== null && typeof categoryId !== 'string') return 'categoryId must be a Category, or null.'
    edit.categoryId = categoryId
  }
  if (always !== undefined) {
    if (typeof always !== 'boolean') return 'always must be true or false.'
    edit.always = always
  }
  return edit
}

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/

/**
 * A spending period from a query: a `month` (this month in the Almirah's time zone when left out, OPS-6), `by` a grouping
 * (Account when left out), and `persons`, a scope of Person ids joined by commas.
 */
function checkedPeriod(query: Record<string, string | string[]>): string | { month?: string; by: Grouping; persons?: string } {
  const { month, by = 'account', persons } = query
  if (month !== undefined && (typeof month !== 'string' || !MONTH.test(month))) return 'Give month as a year and a month, such as 2026-11.'
  if (persons !== undefined && typeof persons !== 'string') return 'Give persons once, as Person ids joined by commas.'
  const grouping = groupings.find((known) => known === by)
  if (!grouping) return `by must be one of: ${groupings.join(', ')}.`
  return { by: grouping, ...(month !== undefined && { month }), ...(persons !== undefined && { persons }) }
}

/** A month, `YYYY-MM`, and its first and last days. */
const monthOf = (month: string) => ({ month, from: `${month}-01`, to: new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10) })

/** TXN-22: a credit may refund a debit on its own Account, so a refund never names a Transaction on an Account someone cannot see. */
async function refundable(write: Writer<Tables>, creditId: string, debitId: string) {
  const [credit, debit] = await Promise.all([creditId, debitId].map((id) => write.selectFrom('transaction').select(['account_id', 'direction']).where('id', '=', id).executeTakeFirst()))
  return credit?.direction === 'credit' && debit?.direction === 'debit' && credit.account_id === debit.account_id
}

/** TXN-20: who is linking a Transfer, and whether they see every Account, as `linkByMember` decides it. */
const linkerOf = async (scoped: Scoped<Tables>, viewer: Viewer): Promise<Linker> => ({ viewer, seesAll: !(await scoped.hidesAny('account')) })

/** The columns an input sets. */
const columns = (input: AccountEdit) => ({
  ...(input.name !== undefined && { name: input.name }),
  ...(input.kind !== undefined && { kind: input.kind }),
  ...(input.institution !== undefined && { institution: input.institution }),
  ...(input.ownerId !== undefined && { owner_id: input.ownerId }),
  ...(input.private !== undefined && { private: input.private ? 1 : 0 }),
  ...(input.inTotals !== undefined && { in_totals: input.inTotals ? 1 : 0 }),
})

/** APP-32: an Account with statement rows but no alert for this many days may not be getting its alerts in this inbox. */
const ALERTS_MISSING_DAYS = 30

/**
 * The Captures of the Account in the outer query: those behind its Transactions, and those waiting in duplicate Review on
 * it (`capture_account`). With `fromDocuments` false, its emails (an alert is a Capture from no Document); true, its
 * statement rows (#48). APP-29, APP-32.
 */
const capturesOf = (eb: ExpressionBuilder<Tables, 'account'>, fromDocuments: boolean) =>
  eb
    .selectFrom('capture')
    .where('capture.document_id', fromDocuments ? 'is not' : 'is', null)
    .where((or) =>
      or.or([
        or('capture.id', 'in', or.selectFrom('transaction_capture').innerJoin('transaction', 'transaction.id', 'transaction_capture.transaction_id').whereRef('transaction.account_id', '=', 'account.id').select('transaction_capture.capture_id')),
        or('capture.id', 'in', or.selectFrom('capture_account').whereRef('capture_account.account_id', '=', 'account.id').select('capture_account.capture_id')),
      ]),
    )

/** The newest Balance snapshot of the Account in the outer query; on one day, a Member's own wins over an imported one (#59 review finding 8). */
const newest = (eb: ExpressionBuilder<Tables, 'account'>) =>
  eb.selectFrom('balance_snapshot').whereRef('balance_snapshot.account_id', '=', 'account.id').orderBy('balance_snapshot.on_date', 'desc').orderBy(sql`balance_snapshot.source = 'member'`, 'desc').orderBy('balance_snapshot.id', 'desc').limit(1)
/** The newest value INDmoney gave the Account, kept and shown even where a Member's value wins (HLD-26). */
const newestImported = (eb: ExpressionBuilder<Tables, 'account'>) =>
  eb.selectFrom('balance_snapshot').whereRef('balance_snapshot.account_id', '=', 'account.id').where('balance_snapshot.source', '=', 'indmoney').orderBy('balance_snapshot.on_date', 'desc').orderBy('balance_snapshot.id', 'desc').limit(1)

/** The Accounts the Viewer can see, each with its newest Balance snapshot and its last alert email (APP-32). */
async function accounts(scoped: Scoped<Tables>, today: string) {
  const rows = await scoped
    .selectFrom('account')
    .selectAll('account')
    .select((eb) => [
      newest(eb).select('balance_snapshot.amount_minor').as('balance_minor'),
      newest(eb).select('balance_snapshot.on_date').as('balance_on'),
      newestImported(eb).select('balance_snapshot.amount_minor').as('imported_minor'),
      newestImported(eb).select('balance_snapshot.on_date').as('imported_on'),
      // The day the alert itself gave: a backfilled alert counts from when it was sent, not when it was fetched, and an
      // alert that joined an earlier Transaction keeps its own day (#55 review finding 9).
      capturesOf(eb, false)
        .select((m) => m.fn.max(sql<string>`json_extract(capture.fields, '$.date')`).as('on'))
        .as('last_alert_on'),
      eb.exists(capturesOf(eb, true).select('capture.id')).as('has_statement_rows'),
    ])
    .where('account.proposed_for', 'is', null)
    .orderBy('account.id')
    .execute()
  const identifiers = await identifiersOf(scoped, rows.map((row) => row.id))
  // TXN-25: the Viewer's own say that their statements go on an Account by themselves; no one else's is ever seen.
  const always = rows.length ? await scoped.selectFrom('statement_always').select(['id', 'account_id', 'reader']).where('account_id', 'in', rows.map((row) => row.id)).orderBy('id').execute() : []
  // The day ALERTS_MISSING_DAYS before today: an alert on it or before is that many days old or more.
  const quietSince = new Date(Date.parse(today) - ALERTS_MISSING_DAYS * 86_400_000).toISOString().slice(0, 10)
  return Promise.all(rows.map(async (row) => ({
    id: row.id,
    name: row.name,
    kind: row.kind,
    institution: row.institution,
    currency: row.currency,
    ownerId: row.owner_id,
    private: row.private === 1,
    inTotals: row.in_totals === 1,
    balanceMinor: row.balance_minor,
    balanceOn: row.balance_on,
    fromIndmoney: row.imported_minor !== null && row.imported_on !== null ? { amountMinor: row.imported_minor, onDate: row.imported_on } : null,
    identifiers: identifiers(row.id),
    statementsAlways: always.filter((said) => said.account_id === row.id).map((said) => ({ id: said.id, says: alwaysSays(said.reader) })),
    lastAlertOn: row.last_alert_on ?? null,
    alertsMissing: Boolean(row.has_statement_rows) && (row.last_alert_on ?? '') <= quietSince,
    // TXN-33, TXN-38: an Overdraft loan's limit, what is owed and "available to withdraw", today.
    overdraft: row.kind === 'overdraft_loan' ? await overdraftOn(scoped, row.id, today) : null,
  })))
}

/** TXN-3: the identifiers of some Accounts, by Account. */
async function identifiersOf(scoped: Scoped<Tables>, accountIds: string[]) {
  const rows = accountIds.length
    ? await scoped.selectFrom('account_identifier').select(['account_id', 'type', 'value', 'holder_id']).where('account_id', 'in', accountIds).orderBy('id').execute()
    : []
  return (accountId: string) => rows.filter((row) => row.account_id === accountId).map(({ type, value, holder_id }) => ({ type, value, holderId: holder_id }))
}

/** A value a Member entered by hand on an Account they see, with its Account's kind and the limit entered with it (review finding 13). */
async function byHand(scoped: Scoped<Tables>, accountId: string, snapshotId: string) {
  const snapshot = await scoped
    .selectFrom('balance_snapshot')
    .innerJoin('account', 'account.id', 'balance_snapshot.account_id')
    .select(['balance_snapshot.id', 'balance_snapshot.account_id', 'balance_snapshot.on_date', 'balance_snapshot.amount_minor', 'balance_snapshot.source', 'account.kind'])
    .where('balance_snapshot.id', '=', snapshotId)
    .where('balance_snapshot.account_id', '=', accountId)
    .where('account.proposed_for', 'is', null)
    .executeTakeFirst()
  if (!snapshot) return { error: 'There is no such value on that Account.', status: 404 as const }
  if (snapshot.source !== 'member') return { error: 'Only a value entered by hand can be changed; a statement or an alert gave this one.', status: 409 as const }
  const limit = await scoped.selectFrom('account_limit').select(['id', 'limit_minor']).where('snapshot_id', '=', snapshot.id).executeTakeFirst()
  return { snapshot, kind: snapshot.kind, limit }
}

/** Runs a write, turning what the visibility rules refuse into an answer for the Member. */
async function written<T>(scoped: Scoped<Tables>, edit: AccountEdit, write: () => Promise<T>): Promise<{ ok: T } | { error: string; status: 400 | 403 }> {
  // A Person this Viewer cannot see is, to them, no Person at all.
  if (typeof edit.ownerId === 'string' && !(await scoped.selectFrom('person').select('id').where('id', '=', edit.ownerId).executeTakeFirst())) {
    return { error: 'The Owner must be a Person of this Almirah.', status: 400 }
  }
  try {
    return { ok: await write() }
  } catch (e) {
    if (e instanceof Refused) return { error: e.message, status: 403 }
    throw e
  }
}

export function routes(core: Core) {
  return new Hono<SignedIn<Tables>>()
    .use(core.signedIn<Tables>())
    .route('/', catalogueRoutes(core))
    .route('/', billRoutes(core))
    .route('/', investmentRoutes(core))
    .route('/', crossCheckRoutes(core))
    .get('/accounts', async (c) => c.json({ accounts: await accounts(c.var.scoped, core.today()), asVisibleToYou: await c.var.scoped.hidesAny('account') }, 200))
    // TXN-25: the Viewer turns off their own "always for this Account"; anyone else's, or none, is answered alike.
    .delete('/accounts/:id/always/:alwaysId', async (c) => {
      const gone = await c.var.scoped.transaction(async (write) => {
        const said = await write.selectFrom('statement_always').select('id').where('id', '=', c.req.param('alwaysId')).where('account_id', '=', c.req.param('id')).where('person_id', '=', c.var.viewer.personId).executeTakeFirst()
        if (said) await write.delete('statement_always', said.id)
        return said !== undefined
      })
      return gone ? c.body(null, 204) : c.json({ error: 'There is no such say of yours on that Account.' }, 404)
    })
    // TXN-5: an Account added by hand, with its balance today if given.
    .post(
      '/accounts',
      validator('json', (body: unknown, c) => {
        const input = checkedNew(body)
        return typeof input === 'string' ? c.json({ error: input }, 400) : input
      }),
      async (c) => {
        const input = c.req.valid('json')
        const balanceMinor = input.balanceMinor ?? null
        const id = newId()
        // The Account and its first balance are saved together or not at all.
        const result = await written(c.var.scoped, input, () =>
          c.var.scoped.transaction(async (write) => {
            await write.insert('account', { id, institution: null, private: 0, in_totals: 1, currency: input.currency, ...columns(input), name: input.name, kind: input.kind, owner_id: input.ownerId })
            if (balanceMinor !== null) {
              const on_date = new Date(core.now()).toISOString().slice(0, 10)
              await write.insert('balance_snapshot', { id: newId(), account_id: id, on_date, amount_minor: balanceMinor, source: 'member' })
            }
          }),
        )
        return 'error' in result ? c.json({ error: result.error }, result.status) : c.json({ id }, 201)
      },
    )
    .patch(
      '/accounts/:id',
      validator('json', (body: unknown, c) => {
        const input = checkedEdit(body)
        return typeof input === 'string' ? c.json({ error: input }, 400) : input
      }),
      async (c) => {
        const edit = c.req.valid('json')
        // A proposed Account changes only by being confirmed (TXN-8).
        if (await c.var.scoped.selectFrom('account').select('id').where('id', '=', c.req.param('id')).where('proposed_for', 'is not', null).executeTakeFirst()) {
          return c.json({ error: 'Confirm this proposed Account first.' }, 409)
        }
        const id = c.req.param('id')
        const result = await written(c.var.scoped, edit, () =>
          c.var.scoped.transaction(thenQuestioned(core.today(), async (write) => {
            if (!(await write.update('account', id, columns(edit)))) return false
            // Its Transactions' Payees are on the side its Owner and Private now say (open question 3).
            if (edit.ownerId !== undefined || edit.private !== undefined) {
              await resided(write, id)
              // ADR 0014: a Cycle its payments paid stays paid only while everyone who sees the Bill sees them.
              await rechecked(write)
            }
            return true
          })),
        )
        if ('error' in result) return c.json({ error: result.error }, result.status)
        return result.ok ? c.json({ ok: true }, 200) : c.json({ error: 'There is no Account with that id.' }, 404)
      },
    )
    // TXN-39, TXN-23: a Member's value for an Account on a day, a Balance snapshot; a day in the past counts from that day on (HLD-32).
    .post(
      '/accounts/:id/snapshots',
      validator('json', (body: unknown, c) => {
        const input = checkedValue(body, core.today())
        return typeof input === 'string' ? c.json({ error: input }, 400) : input
      }),
      async (c) => {
        const { onDate, amountMinor, limitMinor } = c.req.valid('json')
        const accountId = c.req.param('id')
        const account = await c.var.scoped.selectFrom('account').select('kind').where('id', '=', accountId).where('proposed_for', 'is', null).executeTakeFirst()
        if (!account) return c.json({ error: 'There is no Account with that id.' }, 404)
        const refused = refusedValue(account.kind, { onDate, amountMinor, limitMinor })
        if (refused) return c.json({ error: refused }, 400)
        const id = newId()
        const result = await written(c.var.scoped, {}, () =>
          c.var.scoped.transaction(
            thenQuestioned(core.today(), async (write) => {
              await write.insert('balance_snapshot', { id, account_id: accountId, on_date: onDate, amount_minor: amountMinor, source: 'member' })
              // TXN-36: what is owed and the limit, kept with the day, as a statement's are; the interest Bill follows what is owed.
              if (limitMinor !== undefined) await write.insert('account_limit', { id: newId(), account_id: accountId, on_date: onDate, limit_minor: limitMinor, surplus_minor: limitMinor - amountMinor, rate_bp: null, interest_minor: null, interest_saved_minor: null, source: 'member', snapshot_id: id })
              if (account.kind === 'overdraft_loan') await estimated(write, accountId)
            }),
          ),
        )
        return 'error' in result ? c.json({ error: result.error }, result.status) : c.json({ id }, 201)
      },
    )
    // Review finding 13: a Member moves, corrects or deletes a value entered by hand on an Account they see; the days it
    // covered follow, since every total is worked out from the values as they are. A statement's or an alert's stays.
    .patch(
      '/accounts/:id/snapshots/:snapshotId',
      validator('json', (body: unknown, c) => {
        const sent = fieldsOf(body)
        if (!sent || !['onDate', 'amountMinor', 'limitMinor'].some((key) => key in sent)) return c.json({ error: 'Send onDate, amountMinor or limitMinor.' }, 400)
        return { ...('onDate' in sent && { onDate: sent.onDate }), ...('amountMinor' in sent && { amountMinor: sent.amountMinor }), ...('limitMinor' in sent && { limitMinor: sent.limitMinor }) }
      }),
      async (c) => {
        const found = await byHand(c.var.scoped, c.req.param('id'), c.req.param('snapshotId'))
        if ('error' in found) return c.json({ error: found.error }, found.status)
        const { snapshot, kind, limit } = found
        const input = checkedValue({ onDate: snapshot.on_date, amountMinor: snapshot.amount_minor, ...(limit && { limitMinor: limit.limit_minor }), ...c.req.valid('json') }, core.today())
        const refused = typeof input === 'string' ? input : refusedValue(kind, input)
        if (refused || typeof input === 'string') return c.json({ error: refused ?? 'That value cannot be kept.' }, 400)
        await c.var.scoped.transaction(
          thenQuestioned(core.today(), async (write) => {
            await write.update('balance_snapshot', snapshot.id, { on_date: input.onDate, amount_minor: input.amountMinor })
            const limitRow = { on_date: input.onDate, limit_minor: input.limitMinor ?? 0, surplus_minor: (input.limitMinor ?? 0) - input.amountMinor }
            if (limit && input.limitMinor !== undefined) await write.update('account_limit', limit.id, limitRow)
            else if (input.limitMinor !== undefined) await write.insert('account_limit', { id: newId(), account_id: snapshot.account_id, ...limitRow, rate_bp: null, interest_minor: null, interest_saved_minor: null, source: 'member', snapshot_id: snapshot.id })
            if (kind === 'overdraft_loan') await estimated(write, snapshot.account_id)
          }),
        )
        return c.json({ ok: true }, 200)
      },
    )
    .delete('/accounts/:id/snapshots/:snapshotId', async (c) => {
      const found = await byHand(c.var.scoped, c.req.param('id'), c.req.param('snapshotId'))
      if ('error' in found) return c.json({ error: found.error }, found.status)
      const { snapshot, kind, limit } = found
      await c.var.scoped.transaction(
        thenQuestioned(core.today(), async (write) => {
          if (limit) await write.delete('account_limit', limit.id)
          await write.delete('balance_snapshot', snapshot.id)
          if (kind === 'overdraft_loan') await estimated(write, snapshot.account_id)
        }),
      )
      return c.body(null, 204)
    })
    // TXN-6, TXN-7: the Accounts proposed to this Member from their own inbox, waiting for them: held for them, so nobody else's show.
    .get('/accounts/proposed', async (c) => {
      const rows = await c.var.scoped
        .selectFrom('account')
        .select(['account.id', 'account.name', 'account.institution', 'account.kind', 'account.currency'])
        .select((eb) => eb.selectFrom('transaction').whereRef('transaction.account_id', '=', 'account.id').select((count) => count.fn.countAll<number>().as('n')).as('transactions'))
        // APP-29: the emails it was proposed from, waiting in Review on it too; never a Document's (#55 review finding 8).
        .select((eb) => capturesOf(eb, false).select((count) => count.fn.countAll<number>().as('n')).as('emails'))
        .where('account.proposed_for', 'is not', null)
        .orderBy('account.id')
        .execute()
      const identifiers = await identifiersOf(c.var.scoped, rows.map((row) => row.id))
      return c.json({ proposed: rows.map((row) => ({ ...row, transactions: Number(row.transactions ?? 0), emails: Number(row.emails ?? 0), identifiers: identifiers(row.id) })) }, 200)
    })
    // TXN-8: the Member names it, gives it an Owner and a Private setting; or it is one of their Accounts already, which takes its identifier and Transactions.
    .post(
      '/accounts/:id/confirm',
      validator('json', (body: unknown, c) => {
        const input = checkedConfirmation(body)
        return typeof input === 'string' ? c.json({ error: input }, 400) : input
      }),
      async (c) => {
        const input = c.req.valid('json')
        const { scoped } = c.var
        const result = await written(scoped, 'accountId' in input ? {} : input, () =>
          scoped.transaction(thenQuestioned(core.today(), async (write) => {
            const proposed = await proposal(write, c.req.param('id'))
            // Someone else's proposal is held for them, so it is answered as one that does not exist (TXN-7).
            if (!proposed) return { refused: 404 as const, error: 'There is no proposed Account of yours with that id.' }
            // TXN-25, review finding 3: a Private statement behind it goes where others see it only once its Owner says so.
            const unasked = "A Private statement of yours is behind this Account. Say in Review whether it may go where others see it; nothing has moved."
            if (!('accountId' in input)) {
              const kept = input.private && input.ownerId === c.var.viewer.personId
              if (await unplaced(write, proposed.id, proposed.id, async () => !kept)) return { refused: 409 as const, error: unasked }
              await write.update('account', proposed.id, { ...columns(input), proposed_for: null })
              await settle(write, { id: proposed.id, owner_id: input.ownerId })
              return { id: proposed.id }
            }
            // Only an Account an alert from this inbox could go to: the Member's own or the Almirah's (TXN-8).
            const target = await write
              .selectFrom('account')
              .select(['id', 'owner_id', 'institution', 'kind', 'currency'])
              .where('id', '=', input.accountId)
              .where('proposed_for', 'is', null)
              .where((eb) => eb.or([eb('owner_id', '=', c.var.viewer.personId), eb('owner_id', 'is', null)]))
              .executeTakeFirst()
            if (!target) return { refused: 400 as const, error: 'There is no Account of yours with that id to add it to.' }
            // Later alerts find the Account by its institution and identifier together (TXN-6).
            if (target.institution && target.institution !== proposed.institution) {
              return { refused: 400 as const, error: `That Account is at ${target.institution}, and this one is at ${proposed.institution}.` }
            }
            // Its balances mean the same there only in the same currency, and as an asset or as a debt alike (review finding 9).
            if (target.currency !== proposed.currency || isDebt(target.kind) !== isDebt(proposed.kind)) {
              return { refused: 400 as const, error: 'That Account is of another kind or currency, so this one cannot be added to it.' }
            }
            if (await unplaced(write, proposed.id, target.id, async (documentId) => !(await write.alsoSeen('account', target.id, [{ table: 'document', id: documentId }])))) return { refused: 409 as const, error: unasked }
            if (!target.institution) await write.update('account', target.id, { institution: proposed.institution })
            for (const { id } of await write.selectFrom('account_identifier').select('id').where('account_id', '=', proposed.id).execute()) {
              await write.update('account_identifier', id, { account_id: target.id })
            }
            await attach(write, proposed.id, target)
            // Its statements and their balances go with its Transactions, so later ones are checked against them (TXN-24).
            for (const { id } of await write.selectFrom('balance_snapshot').select('id').where('account_id', '=', proposed.id).execute()) await write.update('balance_snapshot', id, { account_id: target.id })
            for (const { id } of await write.selectFrom('account_limit').select('id').where('account_id', '=', proposed.id).execute()) await write.update('account_limit', id, { account_id: target.id })
            for (const { id } of await write.selectFrom('statement').select('id').where('account_id', '=', proposed.id).execute()) await write.update('statement', id, { account_id: target.id })
            await write.delete('account', proposed.id)
            return { id: target.id }
          })),
        )
        if ('error' in result) return c.json({ error: result.error }, result.status)
        if ('refused' in result.ok) return c.json({ error: result.ok.error }, result.ok.refused)
        return c.json({ id: result.ok.id }, 200)
      },
    )
    // TXN-16: an Account's Transactions, newest first.
    .get(
      '/transactions',
      validator('query', (query, c) => (typeof query.accountId === 'string' && query.accountId ? { accountId: query.accountId } : c.json({ error: 'Say which Account, as ?accountId=.' }, 400))),
      async (c) => {
        const { accountId } = c.req.valid('query')
        const account = await c.var.scoped
          .selectFrom('account')
          .select('id')
          .where('id', '=', accountId)
          .executeTakeFirst()
        if (!account) return c.json({ error: 'There is no Account with that id.' }, 404)
        const rows = await c.var.scoped
          .selectFrom('transaction')
          .leftJoin('payee', 'payee.id', 'transaction.payee_id')
          .leftJoin('category', 'category.id', 'transaction.category_id')
          .leftJoin('category as grp', 'grp.id', 'category.parent_id')
          .selectAll('transaction')
          .select(['payee.name as payee_name', 'payee.kind as payee_kind', 'category.name as category_name', 'grp.name as group_name'])
          .where('transaction.account_id', '=', accountId)
          .orderBy('transaction.on_date', 'desc')
          .orderBy('transaction.id', 'desc')
          .execute()
        // TXN-15: the Captures behind each, oldest first.
        const links = rows.length
          ? await c.var.scoped.selectFrom('transaction_capture').select(['transaction_id', 'capture_id']).where('transaction_id', 'in', rows.map((row) => row.id)).orderBy('id').execute()
          : []
        // TXN-18: the Transfer each is a side of, seen only when both sides are.
        const ids = rows.map((row) => row.id)
        const transfers = ids.length
          ? await c.var.scoped.selectFrom('transfer').select(['id', 'debit_id', 'credit_id', 'to_account_id']).where((eb) => eb.or([eb('debit_id', 'in', ids), eb('credit_id', 'in', ids)])).execute()
          : []
        const transferOf = (id: string) => {
          const found = transfers.find((t) => t.debit_id === id || t.credit_id === id)
          return found ? { id: found.id, otherId: found.debit_id === id ? found.credit_id : found.debit_id, toAccountId: found.to_account_id } : null
        }
        const transactions = rows.map((row) => ({
          id: row.id,
          accountId: row.account_id,
          date: row.on_date,
          time: row.at_time,
          amountMinor: row.amount_minor,
          currency: row.currency,
          direction: row.direction,
          description: row.description,
          spenderId: row.spender_id,
          notes: row.notes,
          status: row.status,
          originalAmountMinor: row.original_amount_minor,
          originalCurrency: row.original_currency,
          captures: links.filter((link) => link.transaction_id === row.id).map((link) => link.capture_id),
          transfer: transferOf(row.id),
          refundOf: row.refund_of,
          // CAT-1, CAT-6, CAT-8: its Payee and Category, as the Viewer may see them (a Limited Member sees no Category name).
          payee: row.payee_id && row.payee_name && row.payee_kind ? { id: row.payee_id, name: row.payee_name, kind: row.payee_kind } : null,
          category: row.category_id && row.category_name ? { id: row.category_id, name: categoryName(row.group_name, row.category_name), suggested: row.category_suggested === 1 } : null,
        }))
        return c.json({ transactions }, 200)
      },
    )
    // TXN-14: a Member's edits. Each field they set is recorded, and no later Capture changes it.
    .patch(
      '/transactions/:id',
      validator('json', (body: unknown, c) => {
        const edit = checkedTransactionEdit(body)
        return typeof edit === 'string' ? c.json({ error: edit }, 400) : edit
      }),
      async (c) => {
        const edit = c.req.valid('json')
        const { scoped } = c.var
        if (typeof edit.spenderId === 'string' && !(await scoped.selectFrom('person').select('id').where('id', '=', edit.spenderId).executeTakeFirst())) {
          return c.json({ error: 'The Spender must be a Person of this Almirah.' }, 400)
        }
        const changes = {
          ...(edit.spenderId !== undefined && { spender_id: edit.spenderId }),
          ...(edit.notes !== undefined && { notes: edit.notes }),
          ...(edit.refundOf !== undefined && { refund_of: edit.refundOf }),
          ...(edit.payeeId !== undefined && { payee_id: edit.payeeId }),
        }
        const id = c.req.param('id')
        const result = await written(scoped, {}, () =>
          scoped.transaction(thenQuestioned(core.today(), async (write) => {
            if (typeof edit.refundOf === 'string' && !(await refundable(write, id, edit.refundOf))) return { refused: 'A refund is a credit, linked to a debit on the same Account.' }
            if (!(await write.selectFrom('transaction').select('id').where('id', '=', id).executeTakeFirst())) return false
            const refused = await refusal(write, id, edit)
            if (refused) return { refused }
            const before = await write.selectFrom('transaction').select('refund_of').where('id', '=', id).executeTakeFirstOrThrow()
            const set = new Set([...(await memberSet(write, id)), ...Object.keys(changes).filter((column) => column !== 'category_suggested')])
            await write.update('transaction', id, { ...changes, member_set: JSON.stringify([...set]) })
            // CAT-8: a Member's Category is never a suggestion; on a Transfer's leg, none is written (CAT-6).
            if (edit.categoryId !== undefined) await setByMember(write, [id], edit.categoryId)
            // A refund pays no Bill, and a purchase refunded in full no Cycle (review finding 7); a new Payee may pay one (CAT-24).
            if (edit.refundOf !== undefined || edit.payeeId !== undefined) await repaid(write, [id, ...[before.refund_of, edit.refundOf].filter((t): t is string => typeof t === 'string')])
            // A new Payee, Category or purchase refunded: its Category is worked out again (TXN-22, review finding 6).
            if (edit.payeeId !== undefined || edit.categoryId !== undefined || edit.refundOf !== undefined) await corrected(write, [id], edit.always === true ? (edit.categoryId ?? undefined) : undefined)
            return true
          })),
        )
        if ('error' in result) return c.json({ error: result.error }, result.status)
        if (typeof result.ok === 'object') return c.json({ error: result.ok.refused }, 400)
        return result.ok ? c.json({ ok: true }, 200) : c.json({ error: 'There is no Transaction with that id.' }, 404)
      },
    )
    // TXN-20: a Member links a debit and a credit as a Transfer; or, TXN-37, a debit and the Account it went into, ahead of
    // that Account's statement, whose row then becomes its credit (TXN-19).
    .post(
      '/transfers',
      validator('json', (body: unknown, c) => {
        const { debitId, creditId, accountId } = fieldsOf(body) ?? {}
        if (typeof debitId === 'string' && typeof creditId === 'string' && accountId === undefined) return { debitId, other: { creditId } }
        if (typeof debitId === 'string' && typeof accountId === 'string' && creditId === undefined) return { debitId, other: { accountId } }
        return c.json({ error: 'Send debitId, and creditId (the other Transaction) or accountId (the Account it went into).' }, 400)
      }),
      async (c) => {
        const { debitId, other } = c.req.valid('json')
        const linker = await linkerOf(c.var.scoped, c.var.viewer)
        const result = await written(c.var.scoped, {}, () =>
          c.var.scoped.transaction(thenQuestioned(core.today(), async (write) => {
            const linked = await linkByMember(write, linker, debitId, other)
            // What a pair the rule had made leaves is classified again (TXN-18).
            if (!('refused' in linked)) for (const id of linked.freed) await classify(write, id)
            return linked
          })),
        )
        if ('error' in result) return c.json({ error: result.error }, result.status)
        if ('refused' in result.ok) return c.json({ error: result.ok.error }, result.ok.refused)
        return c.json({ id: result.ok.id }, 201)
      },
    )
    // TXN-20: a Member unlinks a Transfer.
    .delete('/transfers/:id', async (c) => {
      const result = await written(c.var.scoped, {}, () => c.var.scoped.transaction(thenQuestioned(core.today(), (write) => unlink(write, c.req.param('id')))))
      if ('error' in result) return c.json({ error: result.error }, result.status)
      return result.ok ? c.body(null, 204) : c.json({ error: 'There is no Transfer with that id.' }, 404)
    })
    // TXN-15: undoes a merge, splitting the chosen Capture into a Transaction of its own.
    .post(
      '/transactions/:id/unmerge',
      validator('json', (body: unknown, c) => {
        const captureId = fieldsOf(body)?.captureId
        return typeof captureId === 'string' ? { captureId } : c.json({ error: 'Say which Capture to split off, as captureId.' }, 400)
      }),
      async (c) => {
        const { captureId } = c.req.valid('json')
        const result = await written(c.var.scoped, {}, () => c.var.scoped.transaction(thenQuestioned(core.today(), (write) => split(write, c.req.param('id'), captureId))))
        if ('error' in result) return c.json({ error: result.error }, result.status)
        if (result.ok === undefined) return c.json({ error: 'There is no Transaction with that id.' }, 404)
        if (typeof result.ok === 'string') return c.json({ error: result.ok }, 400)
        return c.json({ id: result.ok.id }, 200)
      },
    )
    // APP-14: Finance's view of one of the Viewer's Review items, and their decision on it. Anyone else's is answered as missing.
    .get('/review/:id', async (c) => {
      const view = await reviewView(c.var.scoped, c.req.param('id'), core.today())
      return view ? c.json(view, 200) : c.json({ error: 'There is no Review item of yours with that id.' }, 404)
    })
    // CAT-13: an opened "what was this for?" item, read only then (review finding 10).
    .get('/review/:id/questions', async (c) => {
      const view = await questionsView(c.var.scoped, c.req.param('id'), core.today())
      return view ? c.json(view, 200) : c.json({ error: 'There is no question of yours with that id.' }, 404)
    })
    .post(
      '/review/:id',
      validator('json', (body: unknown, c) => {
        const decision = checkedDecision(body)
        return typeof decision === 'string' ? c.json({ error: decision }, 400) : decision
      }),
      async (c) => {
        const decision = c.req.valid('json')
        const linker = await linkerOf(c.var.scoped, c.var.viewer)
        const result = await written(c.var.scoped, {}, () => c.var.scoped.transaction(thenQuestioned(core.today(), (write) => decide(write, c.req.param('id'), decision, linker, core.today()))))
        if ('error' in result) return c.json({ error: result.error }, result.status)
        if ('refused' in result.ok) return c.json({ error: result.ok.error }, result.ok.refused)
        return c.json({ status: result.ok.ok }, 200)
      },
    )
    // TXN-31: spending for a period, by Account or Spender, for a scope of Persons or the whole Almirah, as the Viewer sees it.
    .get(
      '/spending',
      validator('query', (query, c) => {
        const period = checkedPeriod(query)
        return typeof period === 'string' ? c.json({ error: period }, 400) : period
      }),
      async (c) => {
        const { month = core.today().slice(0, 7), ...rest } = c.req.valid('query')
        const period = { ...rest, ...monthOf(month) }
        const home = await core.homeCurrency()
        return c.json({ ...(await spendingOf(c.var.scoped, period, home, await ratesOf(c.var.scoped, home, period.to))), month: period.month, from: period.from, to: period.to }, 200)
      },
    )
    // HLD-2, HLD-4: Holdings by asset class, as of a day (`on`, YYYY-MM-DD) or their latest, for a scope of Persons (APP-8).
    .get(
      '/holdings',
      validator('query', (query, c) => {
        const { on, persons } = query
        if (on !== undefined && (typeof on !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(on))) return c.json({ error: 'Give on as a day, such as 2026-10-31.' }, 400)
        if (persons !== undefined && typeof persons !== 'string') return c.json({ error: 'Give persons once, as Person ids joined by commas.' }, 400)
        return { ...(on !== undefined && { on }), ...(persons !== undefined && { persons }) }
      }),
      async (c) => {
        const { on, persons } = c.req.valid('query')
        const held = await holdingsOf(c.var.scoped, { on, persons: persons?.split(',').filter(Boolean) }, core.today(), await core.homeCurrency()).catch((e: unknown) => {
          if (e instanceof TooLarge) return e
          throw e
        })
        return held instanceof TooLarge ? c.json({ error: held.message }, 422) : c.json(held, 200)
      },
    )
    // HLD-10, #56 review findings 1, 3, 7, 11: the Owner's decision on a statement's Review item: place it anyway, or read it again.
    .post(
      '/statements/review/:id',
      validator('json', (body: unknown, c) => {
        const sent = typeof body === 'object' && body !== null ? { ...body } : {}
        const choice = 'choice' in sent ? sent.choice : undefined
        // TXN-25: a Private statement placed on a shared Account may be placed there always, for that Account.
        if ('always' in sent && sent.always !== undefined && typeof sent.always !== 'boolean') return c.json({ error: 'always must be true or false.' }, 400)
        const always = 'always' in sent && sent.always === true
        if (choice === 'place') return { choice: 'place' as const, always }
        if (choice === 'retry') return { choice: 'retry' as const, always: false }
        return c.json({ error: 'Say place or retry, as { choice }.' }, 400)
      }),
      async (c) => {
        const { choice, always } = c.req.valid('json')
        const outcome = await decided(core, c.var.scoped, c.req.param('id'), choice, always)
        if (outcome === undefined) return c.json({ error: 'There is no statement of yours waiting with that id.' }, 404)
        if (outcome === 'refused') return c.json({ error: 'That is not how this item is answered.' }, 400)
        return c.json({ outcome }, 200)
      },
    )
    // HLD-19 to HLD-22, HLD-29, HLD-34: net worth as the Viewer sees it, in the Home currency: today's, or a past day's (`on`),
    // and its trend since `from` (a year when left out), each day the sum of that day's stored values.
    // APP-8: `persons`, a scope of Person ids joined by commas, counts only their Accounts. Left out: the whole Almirah.
    .get(
      '/net-worth',
      validator('query', (query, c) => {
        const { persons, on, from } = query
        const real = (day: unknown) => typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day) && dayOf(day.slice(0, 4), Number(day.slice(5, 7)), day.slice(8)) === day
        for (const day of [on, from]) if (day !== undefined && !real(day)) return c.json({ error: 'Give on and from as days, such as 2026-10-31.' }, 400)
        if (typeof on === 'string' && on > core.today()) return c.json({ error: 'Net worth is known up to today.' }, 400)
        if (persons !== undefined && typeof persons !== 'string') return c.json({ error: 'Give persons once, as Person ids joined by commas.' }, 400)
        return { ...(typeof persons === 'string' && { persons }), ...(typeof on === 'string' && { on }), ...(typeof from === 'string' && { from }) }
      }),
      async (c) => {
        const { persons, on, from } = c.req.valid('query')
        const worth = await netWorthOf(c.var.scoped, { persons: persons?.split(',').filter(Boolean), on, from }, core.today(), await core.homeCurrency()).catch((e: unknown) => {
          if (e instanceof TooLarge) return e
          throw e
        })
        return worth instanceof TooLarge ? c.json({ error: worth.message }, 422) : c.json(worth, 200)
      },
    )
    // HLD-31: a market data feed that has failed on three days in a row, for every Full Member to see in Notifications.
    .get('/prices/feeds', core.signedIn<Tables>('full'), async (c) => c.json({ failing: await failingFeeds(c.var.scoped) }, 200))
}
