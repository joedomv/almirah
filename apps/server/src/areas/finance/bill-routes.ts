import { Hono } from 'hono'
import { validator } from 'hono/validator'
import type { Core, SignedIn } from '../../core/core.ts'
import { newId } from '../../core/db/id.ts'
import { Refused, type Scoped, type Writer } from '../../core/visibility/visibility.ts'
import { confirmSuggestion, DUE_BEFORE_DAYS, estimated, firstCycle, settleCycle, statusOf } from './bills.ts'
import { thenQuestioned } from './questions.ts'
import { isOn, sideOf } from './categorising.ts'
import { dated, shifted } from './parsers/alert.ts'
import { everies, type Every, type Tables } from './schema/tables.ts'

// Bills (CAT-16 to CAT-21, CAT-29) and their Cycles (CAT-22 to CAT-26), mounted under `/api/finance`. Any Member may keep
// Bills on Accounts they see: a Bill is seen, and changed, exactly as its Account is.

const fieldsOf = (body: unknown): Record<string, unknown> | null => (typeof body === 'object' && body !== null && !Array.isArray(body) ? { ...body } : null)

/** A `YYYY-MM-DD` day that exists, or undefined. */
const day = (value: unknown) => {
  const match = typeof value === 'string' ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(value) : null
  return (match && dated(match[3]!, match[2]!, match[1]!)) ?? undefined
}

/** CAT-26: what a Member may make a Cycle. */
const cycleChoices = ['paid', 'skipped', 'open'] as const

/** What a Member may change on a Bill (CAT-16, CAT-21, CAT-29). */
export interface BillEdit {
  name?: string
  payeeId?: string | null
  instruction?: string | null
  every?: Every
  everyDays?: number | null
  expectedMinor?: number
  fixed?: boolean
  /** Paused: no new Cycles, and payments mark none paid (CAT-21). */
  paused?: boolean
  /** An Overdraft loan's yearly interest rate, in basis points (CAT-29). */
  rateBp?: number | null
}

/** Checks the fields of a Bill that were sent. Returns what is wrong, as a string. */
function checkedEdit(sent: Record<string, unknown>): string | BillEdit {
  const edit: BillEdit = {}
  if (sent.name !== undefined) {
    if (typeof sent.name !== 'string' || !sent.name.trim()) return 'Give the Bill a name.'
    edit.name = sent.name.trim().slice(0, 80)
  }
  for (const key of ['payeeId', 'instruction'] as const) {
    const value = sent[key]
    if (value === undefined) continue
    if (value !== null && (typeof value !== 'string' || !value.trim())) return `${key} must be text, or null.`
    edit[key] = value?.trim() ?? null
  }
  if (sent.every !== undefined) {
    const every = everies.find((known) => known === sent.every)
    if (!every) return `every must be one of: ${everies.join(', ')}.`
    edit.every = every
  }
  for (const key of ['everyDays', 'rateBp'] as const) {
    const value = sent[key]
    if (value === undefined) continue
    if (value !== null && (typeof value !== 'number' || !Number.isSafeInteger(value) || value < (key === 'everyDays' ? 1 : 0))) return `${key} must be a whole number, or null.`
    edit[key] = value
  }
  if (sent.expectedMinor !== undefined) {
    if (typeof sent.expectedMinor !== 'number' || !Number.isSafeInteger(sent.expectedMinor) || sent.expectedMinor < 0) return 'The expected amount must be whole minor units, such as paise.'
    edit.expectedMinor = sent.expectedMinor
  }
  for (const key of ['fixed', 'paused'] as const) {
    const value = sent[key]
    if (value === undefined) continue
    if (typeof value !== 'boolean') return `${key} must be true or false.`
    edit[key] = value
  }
  if (edit.every === 'days' && !edit.everyDays) return 'A custom schedule needs everyDays.'
  return edit
}

/** A new Bill by hand (CAT-21): the Account it is about, and its first due date. */
type BillInput = BillEdit & { accountId: string; name: string; every: Every; expectedMinor: number; dueOn: string }

function checkedNew(body: unknown): string | BillInput {
  const sent = fieldsOf(body)
  if (!sent) return 'Send the Bill as a JSON object.'
  const edit = checkedEdit(sent)
  if (typeof edit === 'string') return edit
  const { name, every, expectedMinor } = edit
  if (typeof sent.accountId !== 'string') return 'Say which Account the Bill is paid from, as accountId.'
  if (name === undefined) return 'Give the Bill a name.'
  if (every === undefined) return `every must be one of: ${everies.join(', ')}.`
  if (expectedMinor === undefined) return 'Give the expected amount, as expectedMinor.'
  const dueOn = day(sent.dueOn)
  if (!dueOn) return 'Give the first due date, as dueOn: a day such as 2026-12-20.'
  return { ...edit, accountId: sent.accountId, name, every, expectedMinor, dueOn }
}

/** The columns an edit sets. */
const columns = (edit: BillEdit) => ({
  ...(edit.name !== undefined && { name: edit.name }),
  ...(edit.payeeId !== undefined && { payee_id: edit.payeeId }),
  ...(edit.instruction !== undefined && { instruction: edit.instruction }),
  ...(edit.every !== undefined && { every: edit.every, every_days: edit.every === 'days' ? (edit.everyDays ?? null) : null }),
  ...(edit.every === undefined && edit.everyDays !== undefined && { every_days: edit.everyDays }),
  ...(edit.expectedMinor !== undefined && { expected_minor: edit.expectedMinor }),
  ...(edit.fixed !== undefined && { fixed: edit.fixed ? 1 : 0 }),
  ...(edit.rateBp !== undefined && { rate_bp: edit.rateBp }),
})

/** Why a Payee cannot be a Bill's: it must be one the Member sees, on its Account's side (open question 3). Undefined when it can. */
async function payeeRefusal(write: Writer<Tables>, accountId: string, payeeId: string | null | undefined) {
  if (!payeeId) return undefined
  const payee = await write.selectFrom('payee').select(['owner_id', 'private']).where('id', '=', payeeId).executeTakeFirst()
  return payee && isOn(payee, await sideOf(write, accountId)) ? undefined : "The Payee must be one of this Account's Payees."
}

/**
 * The Bills the Viewer sees, but dismissed suggestions, each with its Cycles, oldest first, as they stand today. `persons`, a
 * scope of Person ids (APP-8), keeps only the Bills of their Accounts.
 */
export async function billsOf(scoped: Pick<Scoped<Tables>, 'selectFrom'>, today: string, persons?: string[]) {
  const rows = await scoped
    .selectFrom('bill')
    .innerJoin('account', 'account.id', 'bill.account_id')
    // Its Payee is named only to a Viewer who sees that Payee, and only while it is on the Account's side (review finding 4).
    .leftJoin('payee', 'payee.id', 'bill.payee_id')
    .selectAll('bill')
    .select(['account.currency', 'account.owner_id', 'account.private', 'payee.id as seen_payee', 'payee.owner_id as payee_owner', 'payee.private as payee_private'])
    .where('bill.status', '!=', 'dismissed')
    .$if(persons !== undefined, (query) => query.where('account.owner_id', 'in', persons!.length ? persons! : ['']))
    .orderBy('bill.id')
    .execute()
  const ids = rows.map((row) => row.id)
  const cycles = ids.length
    ? await scoped
        .selectFrom('cycle')
        // The paying Transaction is named only to a Viewer who sees it.
        .leftJoin('transaction', 'transaction.id', 'cycle.transaction_id')
        .select(['cycle.id', 'cycle.bill_id', 'cycle.due_on', 'cycle.expected_minor', 'cycle.status', 'transaction.id as paid_by'])
        .where('cycle.bill_id', 'in', ids)
        .orderBy('cycle.due_on')
        .execute()
    : []
  return rows.map((row) => ({
    id: row.id,
    kind: row.kind,
    name: row.name,
    accountId: row.account_id,
    currency: row.currency,
    payeeId: row.seen_payee !== null && row.payee_private !== null && isOn({ owner_id: row.payee_owner, private: row.payee_private }, { owner_id: row.private ? row.owner_id : null, private: row.private }) ? row.seen_payee : null,
    instruction: row.instruction,
    every: row.every,
    everyDays: row.every_days,
    expectedMinor: row.expected_minor,
    fixed: row.fixed === 1,
    status: row.status,
    dueOn: row.first_due,
    rateBp: row.rate_bp,
    cycles: cycles
      .filter((cycle) => cycle.bill_id === row.id)
      .map((cycle) => ({ id: cycle.id, dueOn: cycle.due_on, expectedMinor: cycle.expected_minor, status: statusOf(cycle, today), transactionId: cycle.paid_by })),
  }))
}

/**
 * CAT-27: when the phone reminds the Member: 9 in the morning, in the Almirah's time zone, of the day each open Cycle of a
 * confirmed Bill becomes due, and of the day it becomes overdue (CAT-25). The phone says only "A Bill is due".
 */
function remindersOf(bills: Awaited<ReturnType<typeof billsOf>>, core: Pick<Core, 'at'>) {
  const open = bills.filter((bill) => bill.status === 'confirmed').flatMap((bill) => bill.cycles.filter((cycle) => cycle.status !== 'paid' && cycle.status !== 'skipped'))
  return open
    .flatMap((cycle) => [
      { id: `${cycle.id}:due`, at: new Date(core.at(shifted(cycle.dueOn, -DUE_BEFORE_DAYS), REMINDER_HOUR)).toISOString() },
      { id: `${cycle.id}:overdue`, at: new Date(core.at(shifted(cycle.dueOn, 1), REMINDER_HOUR)).toISOString() },
    ])
    .sort((a, b) => a.at.localeCompare(b.at))
}

/** CAT-27: the hour of the Almirah's morning a reminder comes. */
const REMINDER_HOUR = 9

/** Runs a write, turning what the visibility rules refuse into an answer for the Member. */
async function written<T>(write: () => Promise<T>): Promise<{ ok: T } | { error: string }> {
  try {
    return { ok: await write() }
  } catch (e) {
    if (e instanceof Refused) return { error: e.message }
    throw e
  }
}

export function billRoutes(core: Core) {
  return new Hono<SignedIn<Tables>>()
    .use(core.signedIn<Tables>())
    // APP-8: `persons`, Person ids joined by commas, for Home's scope. Left out: every Bill the Viewer sees.
    .get('/bills', validator('query', (query) => (typeof query.persons === 'string' ? { persons: query.persons } : {})), async (c) => {
      const { persons } = c.req.valid('query')
      // `today`: the Almirah's, which the statuses are worked out from (OPS-6); the iOS app schedules its reminders from it (CAT-27).
      const bills = await billsOf(c.var.scoped, core.today(), persons?.split(',').filter(Boolean))
      // APP-10: a count of Bills that leaves one out says so.
      return c.json({ today: core.today(), bills, reminders: remindersOf(bills, core), asVisibleToYou: await c.var.scoped.hidesAny('bill') }, 200)
    })
    // CAT-21: a Bill added by hand is confirmed, with its first Cycle.
    .post(
      '/bills',
      validator('json', (body: unknown, c) => {
        const input = checkedNew(body)
        return typeof input === 'string' ? c.json({ error: input }, 400) : input
      }),
      async (c) => {
        const input = c.req.valid('json')
        const id = newId()
        const result = await written(() =>
          c.var.scoped.transaction(async (write) => {
            if (!(await write.selectFrom('account').select('id').where('id', '=', input.accountId).where('proposed_for', 'is', null).executeTakeFirst())) return 'There is no Account with that id.'
            const refused = await payeeRefusal(write, input.accountId, input.payeeId)
            if (refused) return refused
            const bill = { id, account_id: input.accountId, kind: 'payee' as const, payee_id: null, instruction: null, every_days: null, fixed: 0, status: input.paused ? ('paused' as const) : ('confirmed' as const), first_due: input.dueOn, rate_bp: null, ...columns(input), name: input.name, every: input.every, expected_minor: input.expectedMinor }
            await write.insert('bill', bill)
            await firstCycle(write, bill, input.dueOn)
            return undefined
          }),
        )
        if ('error' in result) return c.json({ error: result.error }, 403)
        return result.ok ? c.json({ error: result.ok }, 400) : c.json({ id }, 201)
      },
    )
    .patch(
      '/bills/:id',
      validator('json', (body: unknown, c) => {
        const sent = fieldsOf(body)
        const edit = sent ? checkedEdit(sent) : 'Send the changes as a JSON object.'
        return typeof edit === 'string' ? c.json({ error: edit }, 400) : edit
      }),
      async (c) => {
        const edit = c.req.valid('json')
        const id = c.req.param('id')
        const result = await written(() =>
          c.var.scoped.transaction(async (write) => {
            const bill = await write.selectFrom('bill').select(['account_id', 'status', 'every']).where('id', '=', id).executeTakeFirst()
            if (!bill) return 404 as const
            if (edit.paused !== undefined && (bill.status === 'suggested' || bill.status === 'dismissed')) return 'Confirm this suggestion first.'
            if ((edit.every ?? bill.every) === 'days' && edit.everyDays === null) return 'A custom schedule needs everyDays.'
            const refused = await payeeRefusal(write, bill.account_id, edit.payeeId)
            if (refused) return refused
            const status = edit.paused === undefined ? {} : { status: edit.paused ? ('paused' as const) : ('confirmed' as const) }
            await write.update('bill', id, { ...columns(edit), ...status })
            if (edit.rateBp !== undefined) await estimated(write, bill.account_id)
            return undefined
          }),
        )
        if ('error' in result) return c.json({ error: result.error }, 403)
        if (result.ok === 404) return c.json({ error: 'There is no Bill with that id.' }, 404)
        return result.ok ? c.json({ error: result.ok }, 400) : c.json({ ok: true }, 200)
      },
    )
    // CAT-19: a suggestion becomes a Bill when a Member confirms it, with any changes they make; dismissed, it is never made again.
    .post(
      '/bills/suggestions/:id/confirm',
      validator('json', (body: unknown, c) => {
        const sent = fieldsOf(body)
        const edit = sent ? checkedEdit(sent) : 'Send the Bill as a JSON object.'
        if (typeof edit === 'string') return c.json({ error: edit }, 400)
        const dueOn = sent?.dueOn === undefined ? undefined : day(sent.dueOn)
        if (sent?.dueOn !== undefined && !dueOn) return c.json({ error: 'Give dueOn as a day, such as 2026-12-20.' }, 400)
        return { ...edit, ...(dueOn && { dueOn }) }
      }),
      async (c) => {
        const { dueOn, ...edit } = c.req.valid('json')
        const id = c.req.param('id')
        const result = await written(() =>
          c.var.scoped.transaction(async (write) => {
            const bill = await write.selectFrom('bill').select('account_id').where('id', '=', id).where('status', '=', 'suggested').executeTakeFirst()
            if (!bill) return undefined
            const refused = await payeeRefusal(write, bill.account_id, edit.payeeId)
            if (refused) return refused
            await write.update('bill', id, columns(edit))
            // CAT-29: with a rate given, an Overdraft loan's interest is estimated from it.
            await estimated(write, bill.account_id)
            return confirmSuggestion(write, id, core.today(), dueOn)
          }),
        )
        if ('error' in result) return c.json({ error: result.error }, 403)
        if (result.ok === undefined) return c.json({ error: 'There is no suggested Bill with that id.' }, 404)
        return result.ok === true ? c.json({ ok: true }, 200) : c.json({ error: result.ok }, 400)
      },
    )
    .post('/bills/suggestions/:id/dismiss', async (c) => {
      const id = c.req.param('id')
      const result = await written(() =>
        c.var.scoped.transaction(async (write) => (await write.selectFrom('bill').select('id').where('id', '=', id).where('status', '=', 'suggested').executeTakeFirst()) && write.update('bill', id, { status: 'dismissed' })),
      )
      if ('error' in result) return c.json({ error: result.error }, 403)
      return result.ok ? c.body(null, 204) : c.json({ error: 'There is no suggested Bill with that id.' }, 404)
    })
    .delete('/bills/:id', async (c) => {
      const id = c.req.param('id')
      const result = await written(() =>
        c.var.scoped.transaction(async (write) => {
          for (const cycle of await write.selectFrom('cycle').select('id').where('bill_id', '=', id).execute()) await write.delete('cycle', cycle.id)
          return write.delete('bill', id)
        }),
      )
      if ('error' in result) return c.json({ error: result.error }, 403)
      return result.ok ? c.body(null, 204) : c.json({ error: 'There is no Bill with that id.' }, 404)
    })
    // CAT-26: mark a Cycle paid, by a Transaction or none; skip it; or open it again.
    .patch(
      '/cycles/:id',
      validator('json', (body: unknown, c) => {
        const { status: sent, transactionId = null } = fieldsOf(body) ?? {}
        const status = cycleChoices.find((known) => known === sent)
        if (!status) return c.json({ error: 'status must be paid, skipped or open.' }, 400)
        if (transactionId !== null && typeof transactionId !== 'string') return c.json({ error: 'transactionId must be a Transaction, or null.' }, 400)
        // A Transaction pays a Cycle: it comes only with paid (review finding 8).
        if (transactionId !== null && status !== 'paid') return c.json({ error: 'Send transactionId only with status paid.' }, 400)
        return { status, transactionId }
      }),
      async (c) => {
        const { status, transactionId } = c.req.valid('json')
        const result = await written(() => c.var.scoped.transaction(thenQuestioned(core.today(), (write) => settleCycle(write, c.req.param('id'), status, transactionId))))
        if ('error' in result) return c.json({ error: result.error }, 403)
        if (result.ok === undefined) return c.json({ error: 'There is no Cycle with that id.' }, 404)
        return result.ok === true ? c.json({ ok: true }, 200) : c.json({ error: result.ok }, 400)
      },
    )
}
