import { Hono } from 'hono'
import { validator } from 'hono/validator'
import { settled, type Core, type SignedIn } from '../../core/core.ts'
import { newId } from '../../core/db/id.ts'
import { Refused, type Writer } from '../../core/visibility/visibility.ts'
import { transactionsOf } from './investments.ts'
import { dated } from './parsers/alert.ts'
import { scaled, unexplained } from './returns.ts'
import type { Tables } from './schema/tables.ts'
import type { UsStockFields } from './parsers/indmoney.ts'
import { bought, emailDayOf, isTicker, nameKey, rebuilt, US_TICKER, usInstrument } from './us-stocks.ts'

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
  const { amountMinor } = fields
  if (typeof amountMinor !== 'number' || !Number.isSafeInteger(amountMinor) || amountMinor <= 0) return 'Give amountMinor as a whole number of paise or cents, more than nothing.'
  return { onDate, amountMinor }
}

/** A day that exists, up to today. */
const dayUpTo = (value: unknown, today: string) => {
  const match = typeof value === 'string' ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(value) : null
  const day = match ? dated(match[3]!, match[2]!, match[1]!) : null
  return day && day <= today ? day : null
}

/** What a Member gives for an opening position: an Account, a US ticker, units, a day, and its cost if they know it. */
function openingOf(body: unknown, today: string) {
  const fields = fieldsOf(body)
  if (!fields || Object.keys(fields).some((key) => !['accountId', 'ticker', 'units', 'onDate', 'amountMinor'].includes(key))) return 'Send accountId, ticker, units, onDate and, if known, amountMinor.'
  const { accountId, ticker, units, amountMinor } = fields
  if (typeof accountId !== 'string') return 'Say which Account, as accountId.'
  if (!isTicker(ticker)) return 'Give ticker as a US ticker, such as ABCD.'
  if (typeof units !== 'string' || !/^\d{1,12}(\.\d{1,8})?$/.test(units) || scaled(units) === 0n) return 'Give units as a number of shares more than nothing, such as 1.5.'
  const onDate = dayUpTo(fields.onDate, today)
  if (!onDate) return 'Give onDate as a day up to today, such as 2026-07-01.'
  if (amountMinor === undefined || amountMinor === null) return { accountId, ticker, units, onDate, amountMinor: null }
  if (typeof amountMinor !== 'number' || !Number.isSafeInteger(amountMinor) || amountMinor <= 0) return 'Give amountMinor as a whole number of cents, more than nothing, or leave it out.'
  return { accountId, ticker, units, onDate, amountMinor }
}

/** A buy email's fields as stored on its Capture, checked: what placing it needs. */
function buyOf(text: string | null): (UsStockFields & { company: string; units: string; amountMinor: number }) | undefined {
  const fields = fieldsOf(text === null ? null : JSON.parse(text))
  const { company, units, amountMinor, price } = fields ?? {}
  if (typeof company !== 'string' || typeof units !== 'string' || typeof amountMinor !== 'number' || (price !== undefined && typeof price !== 'string')) return undefined
  return { what: 'buy', currency: 'USD', company, units, amountMinor, ...(price !== undefined && { price }) }
}

/** A Review item of Finance's US kinds held for the Viewer, with what its email read. */
const usItemOf = (read: Pick<Writer<Tables>, 'selectFrom'>, id: string) =>
  read
    .selectFrom('review_item')
    .innerJoin('capture', 'capture.id', 'review_item.capture_id')
    .select(['review_item.id', 'review_item.kind', 'review_item.capture_id', 'capture.fields', 'capture.person_id'])
    .where('review_item.id', '=', id)
    .where('review_item.kind', '=', US_TICKER)
    .executeTakeFirst()

export function investmentRoutes(core: Core) {
  return new Hono<SignedIn<Tables>>()
    .use(core.signedIn<Tables>())
    // HLD-7: a buy email naming a company the Almirah has not been told the ticker of: what it read, for its Member to answer.
    .get('/investments/review/:id', async (c) => {
      const item = await usItemOf(c.var.scoped, c.req.param('id'))
      const fields = buyOf(item?.fields ?? null)
      if (!item || !fields) return c.json({ error: 'There is no Review item of yours with that id.' }, 404)
      return c.json({ id: item.id, kind: item.kind, company: fields.company, units: fields.units, amountMinor: fields.amountMinor, currency: fields.currency }, 200)
    })
    // HLD-7: the Member says which ticker the company is; it is remembered for its name, and the buy is placed.
    .post(
      '/investments/review/:id',
      validator('json', (body: unknown, c) => {
        const fields = fieldsOf(body)
        if (!fields || Object.keys(fields).length !== 1 || !isTicker(fields.ticker)) return c.json({ error: 'Give the ticker, such as { "ticker": "ABCD" }.' }, 400)
        return { ticker: fields.ticker }
      }),
      async (c) => {
        const { ticker } = c.req.valid('json')
        try {
          const done = await c.var.scoped.transaction(async (write) => {
            const item = await usItemOf(write, c.req.param('id'))
            const fields = buyOf(item?.fields ?? null)
            if (!item || !fields || item.person_id !== c.var.viewer.personId) return false
            const instrumentId = await usInstrument(write, ticker)
            const alias = await write.selectFrom('instrument_alias').select(['id', 'instrument_id']).where('name', '=', nameKey(fields.company)).executeTakeFirst()
            if (!alias) await write.insert('instrument_alias', { id: newId(), instrument_id: instrumentId, name: nameKey(fields.company) })
            else if (alias.instrument_id !== instrumentId) await write.update('instrument_alias', alias.id, { instrument_id: instrumentId })
            const day = await emailDayOf(write, item.capture_id)
            const account = await write.selectFrom('account').select('id').where('institution', '=', 'INDmoney').where('currency', '=', 'USD').where('kind', '=', 'investment').where('owner_id', '=', item.person_id).where('proposed_for', 'is', null).execute()
            if (account.length !== 1 || !day) return false
            await bought(write, { id: item.capture_id, fields }, account[0]!.id, instrumentId, day)
            await settled(write, item, 'merged')
            return true
          })
          return done ? c.json({ outcome: 'merged' }, 200) : c.json({ error: 'There is no Review item of yours with that id.' }, 404)
        } catch (e) {
          if (e instanceof Refused) return c.json({ error: e.message }, 403)
          throw e
        }
      },
    )
    // HLD-7: what was held before the emails, entered by hand (INDmoney's holdings spreadsheet is not read): units of a US
    // ticker on a day, and their cost if known. Only on an Account whose Holdings come from its Transactions.
    .post(
      '/holdings/opening',
      validator('json', (body: unknown, c) => {
        const opening = openingOf(body, core.today())
        return typeof opening === 'string' ? c.json({ error: opening }, 400) : opening
      }),
      async (c) => {
        const opening = c.req.valid('json')
        try {
          const done = await c.var.scoped.transaction(async (write) => {
            const account = await write.selectFrom('account').select(['id', 'kind', 'currency']).where('id', '=', opening.accountId).where('proposed_for', 'is', null).executeTakeFirst()
            if (!account) return 'missing' as const
            if (account.kind !== 'investment' || account.currency !== 'USD') return 'kind' as const
            if (await write.selectFrom('holding_set').select('id').where('account_id', '=', account.id).where('content_hash', '!=', 'from investment Transactions').executeTakeFirst()) return 'statements' as const
            const instrumentId = await usInstrument(write, opening.ticker)
            const id = newId()
            await write.insert('investment_transaction', { id, account_id: account.id, instrument_id: instrumentId, on_date: opening.onDate, kind: 'opening', units: opening.units, amount_minor: opening.amountMinor, currency: 'USD', folio: null, description: 'An opening position a Member entered', note: null, source: 'member', holding_set_id: null, capture_id: null, reference: null })
            await rebuilt(write, account.id)
            return id
          })
          if (done === 'missing') return c.json({ error: 'There is no Account with that id.' }, 404)
          if (done === 'kind') return c.json({ error: 'An opening position of US stocks goes on an investment Account in US dollars.' }, 400)
          if (done === 'statements') return c.json({ error: 'This Account\'s Holdings come from its statements.' }, 409)
          return c.json({ id: done }, 201)
        } catch (e) {
          if (e instanceof Refused) return c.json({ error: e.message }, 403)
          throw e
        }
      },
    )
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
            // An Account whose Holdings come from its Transactions moves the opening units to their new day.
            await rebuilt(write, held.account_id)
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
