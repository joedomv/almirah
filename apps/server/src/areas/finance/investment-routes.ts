import { Hono } from 'hono'
import { validator } from 'hono/validator'
import { settled, type Core, type SignedIn } from '../../core/core.ts'
import { newId } from '../../core/db/id.ts'
import { Refused, type Writer } from '../../core/visibility/visibility.ts'
import { confirmUnits, transactionsOf } from './investments.ts'
import { dated } from './parsers/alert.ts'
import type { UsStockFields } from './parsers/indmoney.ts'
import { scaled, unexplained } from './returns.ts'
import type { Tables } from './schema/tables.ts'
import { bought, isTicker, placement, placeOn, rebuilt, remember, tradeDay, US_SHARED, US_TICKER, usInstrument, type UsCapture } from './us-stocks.ts'

// HLD-6, HLD-7, HLD-17: a Holding's investment Transactions, a Member's cost for units no Transaction explains, an opening
// position of US stocks, a Member's word that emailed units are right, and their answers on US stock emails. Mounted under
// `/api/finance`; any Member, on what they see: a Holding is seen, and changed, exactly as its Account is.

const fieldsOf = (body: unknown): Record<string, unknown> | null => (typeof body === 'object' && body !== null && !Array.isArray(body) ? { ...body } : null)

/** A Holding the reader sees, with what finds its Transactions, its set's day, and its Instrument's currency. */
const heldOf = (read: Pick<Writer<Tables>, 'selectFrom'>, id: string) =>
  read
    .selectFrom('holding')
    .innerJoin('holding_set', 'holding_set.id', 'holding.set_id')
    .innerJoin('instrument', 'instrument.id', 'holding.instrument_id')
    .select(['holding.id', 'holding_set.account_id', 'holding_set.on_date', 'holding.instrument_id', 'holding.folio', 'holding.units', 'instrument.currency'])
    .where('holding.id', '=', id)
    .executeTakeFirst()

/** A day that exists, up to today. */
const dayUpTo = (value: unknown, today: string) => {
  const match = typeof value === 'string' ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(value) : null
  const day = match ? dated(match[3]!, match[2]!, match[1]!) : null
  return day && day <= today ? day : null
}

/** Units as a Member sends them: a number of units more than nothing. */
const unitsOf = (value: unknown) => (typeof value === 'string' && /^\d{1,12}(\.\d{1,12})?$/.test(value) && scaled(value) > 0n ? value : null)

/** The cost a Member gives: for exactly the units shown, on a day that exists, up to today, a whole amount more than nothing. */
function costOf(body: unknown, today: string): { units: string; onDate: string; amountMinor: number } | string {
  const fields = fieldsOf(body)
  if (!fields || Object.keys(fields).some((key) => !['units', 'onDate', 'amountMinor'].includes(key))) return 'Send units, onDate and amountMinor only.'
  const units = unitsOf(fields.units)
  if (!units) return 'Give units as the number of units held before, as shown.'
  const onDate = dayUpTo(fields.onDate, today)
  if (!onDate) return 'Give onDate as a day up to today, such as 2026-10-05.'
  const { amountMinor } = fields
  if (typeof amountMinor !== 'number' || !Number.isSafeInteger(amountMinor) || amountMinor <= 0) return 'Give amountMinor as a whole number of paise or cents, more than nothing.'
  return { units, onDate, amountMinor }
}

/** What a Member gives for an opening position: an Account, a US ticker, units, a day, and its cost if they know it. */
function openingOf(body: unknown, today: string) {
  const fields = fieldsOf(body)
  if (!fields || Object.keys(fields).some((key) => !['accountId', 'ticker', 'units', 'onDate', 'amountMinor'].includes(key))) return 'Send accountId, ticker, units, onDate and, if known, amountMinor.'
  const { accountId, ticker, amountMinor } = fields
  if (typeof accountId !== 'string') return 'Say which Account, as accountId.'
  if (!isTicker(ticker)) return 'Give ticker as a US ticker, such as ABCD.'
  const units = unitsOf(fields.units)
  if (!units) return 'Give units as a number of shares more than nothing, such as 1.5.'
  const onDate = dayUpTo(fields.onDate, today)
  if (!onDate) return 'Give onDate as a day up to today, such as 2026-07-01.'
  if (amountMinor === undefined || amountMinor === null) return { accountId, ticker, units, onDate, amountMinor: null }
  if (typeof amountMinor !== 'number' || !Number.isSafeInteger(amountMinor) || amountMinor <= 0) return 'Give amountMinor as a whole number of cents, more than nothing, or leave it out.'
  return { accountId, ticker, units, onDate, amountMinor }
}

/** An email's fields as stored on its Capture, checked; with the Account others see it waits to be placed on, if any. */
function storedOf(text: string | null): (UsStockFields & { account?: string }) | undefined {
  const fields = fieldsOf(text === null ? null : JSON.parse(text))
  if (!fields) return undefined
  const { what, amountMinor, currency, company, ticker, units, price, date, reference, savings, dollarsMinor, month, account } = fields
  const text_ = (v: unknown) => (typeof v === 'string' ? v : undefined)
  if ((what !== 'buy' && what !== 'sip' && what !== 'deposit' && what !== 'dividends') || typeof amountMinor !== 'number' || (currency !== 'USD' && currency !== 'INR')) return undefined
  const optional = Object.entries({ company, ticker, units, price, date, reference, savings, month, account }).flatMap(([key, value]) => (text_(value) === undefined ? [] : [[key, value]]))
  return { what, amountMinor, currency, ...Object.fromEntries(optional), ...(typeof dollarsMinor === 'number' && { dollarsMinor }) }
}

/** A Review item on a US stock email held for the Viewer, with what its email read. */
const usItemOf = (read: Pick<Writer<Tables>, 'selectFrom'>, id: string) =>
  read
    .selectFrom('review_item')
    .innerJoin('capture', 'capture.id', 'review_item.capture_id')
    .select(['review_item.id', 'review_item.kind', 'review_item.capture_id', 'capture.kind as capture_kind', 'capture.fields', 'capture.person_id'])
    .where('review_item.id', '=', id)
    .where('review_item.kind', 'in', [US_TICKER, US_SHARED])
    .executeTakeFirst()

/** Refusals a decision can end in, said in words. */
class Decline extends Error {
  readonly status: 404 | 409
  constructor(status: 404 | 409, message: string) {
    super(message)
    this.status = status
  }
}

export function investmentRoutes(core: Core) {
  return new Hono<SignedIn<Tables>>()
    .use(core.signedIn<Tables>())
    // HLD-7: what a US stock email waiting for its Member read: the company of a buy, or the Account others see it would go on.
    .get('/investments/review/:id', async (c) => {
      const item = await usItemOf(c.var.scoped, c.req.param('id'))
      const fields = storedOf(item?.fields ?? null)
      if (!item || !fields || item.person_id !== c.var.viewer.personId) return c.json({ error: 'There is no Review item of yours with that id.' }, 404)
      const account = fields.account ? ((await c.var.scoped.selectFrom('account').select(['id', 'name']).where('id', '=', fields.account).executeTakeFirst()) ?? null) : null
      return c.json({ id: item.id, kind: item.kind, company: fields.company ?? fields.ticker ?? '', units: fields.units ?? '', amountMinor: fields.amountMinor, currency: fields.currency, account }, 200)
    })
    // HLD-7: the Member's answer: which ticker a buy's company is (kept for them only once the buy is placed, review finding
    // 2), or to place an email on the Account others see that it names (review finding 1).
    .post(
      '/investments/review/:id',
      validator('json', (body: unknown, c) => {
        const fields = fieldsOf(body)
        if (fields && Object.keys(fields).length === 1 && isTicker(fields.ticker)) return { ticker: fields.ticker }
        if (fields && Object.keys(fields).length === 1 && fields.place === true) return { place: true as const }
        return c.json({ error: 'Give the ticker, such as { "ticker": "ABCD" }, or { "place": true }.' }, 400)
      }),
      async (c) => {
        const answer = c.req.valid('json')
        const ticker = 'ticker' in answer ? answer.ticker : null
        const place = 'place' in answer
        try {
          const outcome = await c.var.scoped.transaction(async (write) => {
            const item = await usItemOf(write, c.req.param('id'))
            const fields = storedOf(item?.fields ?? null)
            if (!item || !fields || item.person_id !== c.var.viewer.personId) throw new Decline(404, 'There is no Review item of yours with that id.')
            const capture: UsCapture = { id: item.capture_id, personId: item.person_id, kind: item.capture_kind, fields }
            const day = await tradeDay(write, capture)
            if (!day) throw new Decline(409, 'The email\'s day could not be read.')
            if (item.kind === US_SHARED) {
              if (!place || !fields.account) throw new Decline(409, 'This item is answered by placing it, as { "place": true }.')
              const seen = await write.selectFrom('account').select('id').where('id', '=', fields.account).executeTakeFirst()
              if (!seen) throw new Decline(409, 'That Account is no longer one you see.')
              await write.update('capture', capture.id, { fields: JSON.stringify({ ...fields, allowed: true }) })
              const status = await placeOn(write, capture, seen.id, day)
              await settled(write, item, status)
              return status
            }
            if (!ticker) throw new Decline(409, 'This item is answered with a ticker.')
            // Placed where the email may go: the Account the Member placed it on, or their own Private one as things stand now.
            const where = fields.account ? { accountId: fields.account } : await placement(write, item.person_id)
            if (where === 'two' || !('accountId' in where)) throw new Decline(409, 'Its US stocks Account is now seen by others, or there are two: nothing was placed.')
            const instrumentId = await usInstrument(write, ticker)
            // Placed with the Instrument answered, then kept for the Member's later emails (review finding 2).
            await bought(write, capture, where.accountId, instrumentId, day)
            await remember(write, item.person_id, fields.company!, instrumentId)
            await settled(write, item, 'merged')
            return 'merged' as const
          })
          return c.json({ outcome }, 200)
        } catch (e) {
          if (e instanceof Decline) return c.json({ error: e.message }, e.status)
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
    // HLD-17, review finding 5: a Member's cost for the units held before the first Transaction, in the Instrument's currency:
    // for exactly the units the screen showed, dated no later than that Transaction. A lot that changed meanwhile is refused.
    .put(
      '/holdings/:id/cost',
      validator('json', (body: unknown, c) => {
        const cost = costOf(body, core.today())
        return typeof cost === 'string' ? c.json({ error: cost }, 400) : cost
      }),
      async (c) => {
        const { units, onDate, amountMinor } = c.req.valid('json')
        try {
          await c.var.scoped.transaction(async (write) => {
            const held = await heldOf(write, c.req.param('id'))
            if (!held) throw new Decline(404, 'There is no Holding with that id.')
            const before = await transactionsOf(write, held)
            const moves = before.filter((t) => t.kind !== 'opening')
            const lot = unexplained(moves.map((t) => ({ day: t.on_date, kind: t.kind, units: t.units, minor: null })), held.units)
            if (!lot) throw new Decline(409, 'Every unit of this Holding is explained by its Transactions.')
            if (scaled(lot) !== scaled(units)) throw new Decline(409, `The units held before are now ${lot}: look again before giving their cost.`)
            if (moves[0] && onDate > moves[0].on_date) throw new Decline(409, `Those units were held before ${moves[0].on_date}: give a day no later than that.`)
            for (const old of before.filter((t) => t.kind === 'opening')) await write.delete('investment_transaction', old.id)
            await write.insert('investment_transaction', { id: newId(), account_id: held.account_id, instrument_id: held.instrument_id, on_date: onDate, kind: 'opening', units: lot, amount_minor: amountMinor, currency: held.currency, folio: held.folio, description: 'The cost a Member gave for the units held before the oldest Transaction', note: null, source: 'member', holding_set_id: null, capture_id: null, reference: null })
            // An Account whose Holdings come from its Transactions moves the opening units to their new day.
            await rebuilt(write, held.account_id)
          })
          return c.body(null, 204)
        } catch (e) {
          if (e instanceof Decline) return c.json({ error: e.message }, e.status)
          if (e instanceof Refused) return c.json({ error: e.message }, 403)
          throw e
        }
      },
    )
    // Review findings 3, 14: the Member says the units emails worked out for a Holding are right as of its day.
    .post(
      '/holdings/:id/confirm',
      validator('json', (body: unknown, c) => {
        const fields = fieldsOf(body)
        const units = unitsOf(fields?.units)
        const onDate = dayUpTo(fields?.onDate, core.today())
        if (!fields || Object.keys(fields).length !== 2 || !units || !onDate) return c.json({ error: 'Send the units shown and their day, as { units, onDate }.' }, 400)
        return { units, onDate }
      }),
      async (c) => {
        const { units, onDate } = c.req.valid('json')
        try {
          await c.var.scoped.transaction(async (write) => {
            const held = await heldOf(write, c.req.param('id'))
            if (!held) throw new Decline(404, 'There is no Holding with that id.')
            if (!(await confirmUnits(write, { accountId: held.account_id, instrumentId: held.instrument_id, onDate, units, source: 'member' }))) throw new Decline(409, 'Those are not the units worked out from emails for that day: look again.')
          })
          return c.body(null, 204)
        } catch (e) {
          if (e instanceof Decline) return c.json({ error: e.message }, e.status)
          if (e instanceof Refused) return c.json({ error: e.message }, 403)
          throw e
        }
      },
    )
    // HLD-7, review finding 7: what was held before the emails, entered by hand (INDmoney's holdings spreadsheet is not read):
    // one opening position per Account and Instrument, replaced when sent again, dated before the first recorded trade.
    .post(
      '/holdings/opening',
      validator('json', (body: unknown, c) => {
        const opening = openingOf(body, core.today())
        return typeof opening === 'string' ? c.json({ error: opening }, 400) : opening
      }),
      async (c) => {
        const opening = c.req.valid('json')
        try {
          const id = await c.var.scoped.transaction(async (write) => {
            const account = await write.selectFrom('account').select(['id', 'kind', 'currency']).where('id', '=', opening.accountId).where('proposed_for', 'is', null).executeTakeFirst()
            if (!account) throw new Decline(404, 'There is no Account with that id.')
            if (account.kind !== 'investment' || account.currency !== 'USD') throw new Decline(409, 'An opening position of US stocks goes on an investment Account in US dollars.')
            if (await write.selectFrom('holding_set').select('id').where('account_id', '=', account.id).where('content_hash', '!=', 'from investment Transactions').executeTakeFirst()) throw new Decline(409, 'This Account\'s Holdings come from its statements.')
            const instrumentId = await usInstrument(write, opening.ticker)
            const before = await transactionsOf(write, { account_id: account.id, instrument_id: instrumentId, folio: null })
            const first = before.find((t) => t.kind !== 'opening')
            if (first && opening.onDate >= first.on_date) throw new Decline(409, `An opening position comes before the first recorded trade, on ${first.on_date}.`)
            for (const old of before.filter((t) => t.kind === 'opening')) await write.delete('investment_transaction', old.id)
            const made = newId()
            await write.insert('investment_transaction', { id: made, account_id: account.id, instrument_id: instrumentId, on_date: opening.onDate, kind: 'opening', units: opening.units, amount_minor: opening.amountMinor, currency: 'USD', folio: null, description: 'An opening position a Member entered', note: null, source: 'member', holding_set_id: null, capture_id: null, reference: null })
            await rebuilt(write, account.id)
            return made
          })
          return c.json({ id }, 201)
        } catch (e) {
          if (e instanceof Decline) return c.json({ error: e.message }, e.status)
          if (e instanceof Refused) return c.json({ error: e.message }, 403)
          throw e
        }
      },
    )
}
