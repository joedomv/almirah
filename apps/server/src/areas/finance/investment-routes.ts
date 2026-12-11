import { Hono } from 'hono'
import { validator } from 'hono/validator'
import type { Core, SignedIn } from '../../core/core.ts'
import { newId } from '../../core/db/id.ts'
import { Refused, type Writer } from '../../core/visibility/visibility.ts'
import { transactionsOf } from './investments.ts'
import { dated } from './parsers/alert.ts'
import { unexplained } from './returns.ts'
import type { Tables } from './schema/tables.ts'

// HLD-6, HLD-17: a Holding's investment Transactions, and a Member's cost for units no Transaction explains. Mounted under
// `/api/finance`; any Member, on Holdings they see: a Holding is seen, and its cost given, exactly as its Account is.

const fieldsOf = (body: unknown): Record<string, unknown> | null => (typeof body === 'object' && body !== null && !Array.isArray(body) ? { ...body } : null)

/** A Holding the reader sees, with what finds its Transactions, and its Instrument's currency. */
const heldOf = (read: Pick<Writer<Tables>, 'selectFrom'>, id: string) =>
  read
    .selectFrom('holding')
    .innerJoin('holding_set', 'holding_set.id', 'holding.set_id')
    .innerJoin('instrument', 'instrument.id', 'holding.instrument_id')
    .select(['holding.id', 'holding_set.account_id', 'holding.instrument_id', 'holding.folio', 'holding.units', 'instrument.currency'])
    .where('holding.id', '=', id)
    .executeTakeFirst()

/** The cost a Member gives: a day that exists, up to today, and a whole amount in minor units, more than nothing. */
function costOf(body: unknown, today: string): { onDate: string; amountMinor: number } | string {
  const fields = fieldsOf(body)
  if (!fields || Object.keys(fields).some((key) => key !== 'onDate' && key !== 'amountMinor')) return 'Send onDate and amountMinor only.'
  const match = typeof fields.onDate === 'string' ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(fields.onDate) : null
  const onDate = match ? dated(match[3]!, match[2]!, match[1]!) : null
  if (!onDate || onDate > today) return 'Give onDate as a day up to today, such as 2026-10-05.'
  if (!Number.isSafeInteger(fields.amountMinor) || (fields.amountMinor as number) <= 0) return 'Give amountMinor as a whole number of paise or cents, more than nothing.'
  return { onDate, amountMinor: fields.amountMinor as number }
}

export function investmentRoutes(core: Core) {
  return new Hono<SignedIn<Tables>>()
    .use(core.signedIn<Tables>())
    // HLD-6: what explains a Holding: its Account's investment Transactions of its Instrument (and folio), oldest first.
    .get('/holdings/:id/transactions', async (c) => {
      const held = await heldOf(c.var.scoped, c.req.param('id'))
      if (!held) return c.json({ error: 'There is no Holding with that id.' }, 404)
      const rows = await transactionsOf(c.var.scoped, held)
      return c.json({ transactions: rows.map((row) => ({ id: row.id, onDate: row.on_date, kind: row.kind, units: row.units, amountMinor: row.amount_minor, currency: row.currency, description: row.description, note: row.note, source: row.source })) }, 200)
    })
    // HLD-17: a Member's cost for the units held before the oldest Transaction, in the Instrument's currency, as of a day.
    // It stands for exactly the units unexplained now; another statement that explains more makes it no longer fit.
    .put(
      '/holdings/:id/cost',
      validator('json', (body: unknown, c) => {
        const cost = costOf(body, core.today())
        return typeof cost === 'string' ? c.json({ error: cost }, 400) : cost
      }),
      async (c) => {
        const { onDate, amountMinor } = c.req.valid('json')
        const id = c.req.param('id')
        try {
          const done = await c.var.scoped.transaction(async (write) => {
            const held = await heldOf(write, id)
            if (!held) return 'missing' as const
            const before = await transactionsOf(write, held)
            const units = unexplained(before.filter((t) => t.kind !== 'opening').map((t) => ({ day: t.on_date, kind: t.kind, units: t.units, minor: null })), held.units)
            if (!units) return 'explained' as const
            for (const old of before.filter((t) => t.kind === 'opening')) await write.delete('investment_transaction', old.id)
            await write.insert('investment_transaction', {
              id: newId(),
              account_id: held.account_id,
              instrument_id: held.instrument_id,
              on_date: onDate,
              kind: 'opening',
              units,
              amount_minor: amountMinor,
              currency: held.currency,
              folio: held.folio,
              description: 'The cost a Member gave for the units held before the oldest Transaction',
              note: null,
              source: 'member',
              holding_set_id: null,
              capture_id: null,
              reference: null,
            })
            return 'done' as const
          })
          if (done === 'missing') return c.json({ error: 'There is no Holding with that id.' }, 404)
          if (done === 'explained') return c.json({ error: 'Every unit of this Holding is explained by its Transactions.' }, 409)
          return c.body(null, 204)
        } catch (e) {
          if (e instanceof Refused) return c.json({ error: e.message }, 403)
          throw e
        }
      },
    )
}
