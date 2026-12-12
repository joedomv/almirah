import { Hono } from 'hono'
import { validator } from 'hono/validator'
import { settled, type AggregatorHolding, type AssetType, type Core, type SignedIn } from '../../core/core.ts'
import { newId } from '../../core/db/id.ts'
import type { Scoped, Writer } from '../../core/visibility/visibility.ts'
import { confirmUnits, disagreed } from './investments.ts'
import { roundedOnce, safeMinor } from './prices/decimal.ts'
import { US_EXCHANGES } from './prices/tiingo.ts'
import { ratesOf } from './prices/valuation.ts'
import { STATEMENT_PRIVATE } from './statements/statements.ts'
import { decimal, scaled } from './returns.ts'
import type { Tables } from './schema/tables.ts'
import { holdingsOf } from './statements/holdings.ts'

// The INDmoney Cross-check (HLD-24 to HLD-28, ADR 0005): one Member's holdings as INDmoney states them, compared with the
// Holdings on that Member's own Accounts. INDmoney writes no record: a difference is a Review item for that Member alone;
// EPF, NPS and PPF values are kept as Balance snapshots "from INDmoney"; units that agree exactly confirm units worked
// out from emails (#58). Agreement confirms; it never corrects.

/** Review kinds: a difference, with both figures; a holding that matched nothing, or more than one thing. */
export const DIFFERS = 'finance.cross-check'
export const UNMATCHED = 'finance.cross-check-unmatched'
/** Kept as a Balance snapshot on a retirement Account rather than compared with Holdings (HLD-26). */
const BALANCES: readonly string[] = ['EPF', 'NPS', 'PPF']
/** HLD-25: a value difference counts above 1% or ₹500, whichever is larger. */
const FLOOR_MINOR = 50_000

// Words that say how a scheme is sold, not which it is, and the company suffix: left out of both names (HLD-28).
const IGNORED = new Set(['plan', 'option', 'ltd', 'limited', 'the'])
/** A name as both sides are compared: lower case, `&` as "and", only letters and digits, a few words left out. */
export const normalised = (name: string) =>
  name
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter((word) => word && !IGNORED.has(word))
    .join(' ')

type Reader = Pick<Scoped<Tables>, 'selectFrom' | 'hidesAny'>

/** Which of INDmoney's asset types a held Instrument can be (review finding 11): by its market and what it is; none for the rest. */
function typeOf(instrument: { exchange: string | null; asset_class: string }): AssetType | undefined {
  if ((US_EXCHANGES as readonly (string | null)[]).includes(instrument.exchange)) return 'US_STOCK'
  if (instrument.asset_class === 'mutual_fund') return 'MF'
  if (instrument.asset_class === 'equity') return 'IND_STOCK'
  return undefined
}

/** The Member's own Holdings, one entry per Instrument: what INDmoney's holdings are matched with and compared to. */
async function ownHoldings(read: Reader, personId: string, today: string, home: string) {
  const listed = (await holdingsOf(read, { persons: [personId] }, today, home)).groups.flatMap((group) => group.holdings)
  const rows = listed.length
    ? await read
        .selectFrom('holding')
        .innerJoin('holding_set', 'holding_set.id', 'holding.set_id')
        .innerJoin('account', 'account.id', 'holding_set.account_id')
        .innerJoin('instrument', 'instrument.id', 'holding.instrument_id')
        .select(['holding.id', 'holding.instrument_id', 'holding.label', 'holding.units', 'holding_set.account_id', 'account.name as account', 'instrument.name', 'instrument.ticker', 'instrument.exchange', 'instrument.asset_class'])
        .where('holding.id', 'in', listed.map((holding) => holding.id))
        .orderBy('holding.label')
        .execute()
    : []
  const byInstrument = new Map<string, { id: string; label: string; ticker: string | null; type: AssetType | undefined; names: Set<string>; holdings: { accountId: string; account: string; units: string; valueMinor: number | null; current: boolean; unchecked: boolean }[] }>()
  for (const row of rows) {
    const shown = listed.find((holding) => holding.id === row.id)!
    const entry = byInstrument.get(row.instrument_id) ?? { id: row.instrument_id, label: row.label, ticker: row.ticker, type: typeOf(row), names: new Set<string>(), holdings: [] }
    entry.names.add(normalised(row.label)).add(normalised(row.name))
    // Review finding 9: a value is "current" only at a current price, never a statement's or an old one.
    entry.holdings.push({ accountId: row.account_id, account: row.account, units: row.units, valueMinor: shown.valueMinor, current: shown.tag === null && shown.valueMinor !== null, unchecked: shown.returns.units === 'unchecked' })
    byInstrument.set(row.instrument_id, entry)
  }
  return [...byInstrument.values()]
}

/** The Member's own retirement Accounts in rupees, where EPF, NPS and PPF values go: never another currency (review finding 7). */
const retirementAccounts = (read: Pick<Reader, 'selectFrom'>, personId: string) =>
  read.selectFrom('account').select(['id', 'name', 'institution', 'private', 'owner_id']).where('owner_id', '=', personId).where('kind', '=', 'retirement').where('currency', '=', 'INR').where('proposed_for', 'is', null).orderBy('name').execute()

/** Words that make a scheme's Account or INDmoney's entry one of several (a tier, a voluntary part): never matched by itself (review finding 7). */
const QUALIFIED = /\b(tier|i|ii|iii|1|2|3|vpf|voluntary|additional)\b/i
/** Whether an Account is, without doubt, the one Account for a scheme: it names it, and nothing that makes it one of several. */
const surely = (scheme: string, account: { name: string; institution: string | null }) => {
  const words = `${account.name} ${account.institution ?? ''}`
  return new RegExp(`\\b${scheme}\\b`, 'i').test(words) && !QUALIFIED.test(words)
}

/** What a Member may match one of INDmoney's codes to: their own Instruments of a kind INDmoney's can be, and their own retirement Accounts. */
async function choicesFor(read: Reader, personId: string, today: string, home: string) {
  const holdings = (await ownHoldings(read, personId, today, home)).flatMap((own) => (own.type ? [{ id: own.id, name: `${own.label} (${[...new Set(own.holdings.map((h) => h.account))].join(', ')})`, for: own.type as string }] : []))
  const accounts = (await retirementAccounts(read, personId)).map((account) => ({ id: account.id, name: account.name, for: 'balance' }))
  return [...holdings, ...accounts]
}
const kindOf = (assetType: string) => (BALANCES.includes(assetType) ? 'balance' : assetType)

/** The reader name Finance's "always for this Account" (TXN-25) is kept under for INDmoney's values. */
export const INDMONEY_READER = 'indmoney'

/** HLD-26: INDmoney's value of an Account on a day, kept as that day's one "from INDmoney" Balance snapshot. */
export async function keptValue(write: Writer<Tables>, accountId: string, onDate: string, valueMinor: number) {
  const same = await write.selectFrom('balance_snapshot').select('id').where('account_id', '=', accountId).where('on_date', '=', onDate).where('source', '=', 'indmoney').executeTakeFirst()
  if (same) await write.update('balance_snapshot', same.id, { amount_minor: valueMinor })
  else await write.insert('balance_snapshot', { id: newId(), account_id: accountId, on_date: onDate, amount_minor: valueMinor, source: 'indmoney' })
}

/** A held value's Capture, as the statements' "place" decision finds it (`decided`): its Account, day and value. */
export function heldValueOf(fields: string | null) {
  const saved: unknown = fields ? JSON.parse(fields) : null
  const field = (key: string): unknown => (typeof saved === 'object' && saved !== null ? Reflect.get(saved, key) : undefined)
  const [account, onDate, valueMinor] = [field('account'), field('onDate'), field('valueMinor')]
  return typeof account === 'string' && typeof onDate === 'string' && typeof valueMinor === 'number' ? { account, onDate, valueMinor } : undefined
}

/** HLD-24: the daily comparison for one Member, as that Member, with what their INDmoney states today. */
export const crossChecked =
  (core: Pick<Core, 'today' | 'homeCurrency'>) =>
  async (scoped: Scoped<Tables>, fetched: AggregatorHolding[], still: (write: Writer<Tables>) => Promise<boolean> = async () => true): Promise<void> => {
    const personId = scoped.viewer.personId
    const today = core.today()
    const home = await core.homeCurrency()
    const own = await ownHoldings(scoped, personId, today, home)
    const retirement = await retirementAccounts(scoped, personId)
    const kept = new Map((await scoped.selectFrom('cross_check').selectAll().where('person_id', '=', personId).execute()).map((row) => [`${row.asset_type} ${row.code}`, row]))
    // Review finding 9: INDmoney states rupees; compared in the Home currency at today's rate, or not at all.
    const rate = (await ratesOf(scoped, home, today))('INR', today)
    const inHome = (paise: number) => (rate === null ? null : safeMinor(roundedOnce([String(paise), rate], '1')))

    // HLD-28: the Member's remembered choice for the code; else a US stock by ticker on a US market, EPF, NPS and PPF by the
    // one rupee Account surely naming the scheme, anything else by its normalised name among Instruments of its kind. None,
    // or more than one, or any doubt: not matched, never forced (review findings 7, 11).
    const fits = (holding: AggregatorHolding, target: string) =>
      BALANCES.includes(holding.assetType) ? retirement.some((account) => account.id === target) : own.some((instrument) => instrument.id === target && instrument.type === holding.assetType)
    const targetOf = (holding: AggregatorHolding): string | null | undefined => {
      const before = kept.get(`${holding.assetType} ${holding.code}`)
      if (before?.chosen) return before.target_id
      const found = BALANCES.includes(holding.assetType)
        ? QUALIFIED.test(holding.name)
          ? []
          : retirement.filter((account) => surely(holding.assetType, account)).map((account) => account.id)
        : own.filter((instrument) => instrument.type === holding.assetType && (holding.assetType === 'US_STOCK' ? instrument.ticker === holding.code.toUpperCase() : instrument.names.has(normalised(holding.name)))).map((instrument) => instrument.id)
      return found.length === 1 ? found[0] : undefined
    }
    const groups = new Map<string, AggregatorHolding[]>()
    const unmatched: AggregatorHolding[] = []
    const notHeld: AggregatorHolding[] = []
    for (const holding of fetched) {
      const target = targetOf(holding)
      if (target === null) notHeld.push(holding)
      else if (!target || !fits(holding, target)) unmatched.push(holding)
      else groups.set(target, [...(groups.get(target) ?? []), holding])
    }

    await scoped.transaction(async (write) => {
      // #59 review finding 2: written only while the connection the check began with is still that one, connected.
      if (!(await still(write))) return
      /** The Review item waiting on a row, if the Member has not dismissed or answered it. */
      const openItem = (captureId: string | null) => (captureId ? write.selectFrom('review_item').select(['id', 'capture_id', 'kind']).where('capture_id', '=', captureId).executeTakeFirst() : undefined)
      const newItem = async (kind: string, words: string, fields: unknown = null) => {
        const captureId = newId()
        await write.insert('capture', { id: captureId, kind: `finance.cross-check.${kind === STATEMENT_PRIVATE ? 'value' : 'finding'}`, person_id: personId, private: 1, source: 'indmoney', raw_text: words, fields: fields === null ? null : JSON.stringify(fields), produced_by: null, status: 'review' })
        await write.insert('review_item', { id: newId(), capture_id: captureId, person_id: personId, kind })
        return captureId
      }
      type Found = { status: Tables['cross_check']['status']; targetId: string | null; theirUnits: string | null; theirValueMinor: number; ourUnits: string | null; ourValueMinor: number | null }
      const record = async (holding: AggregatorHolding, found: Found, raise?: string, fields?: unknown) => {
        const before = kept.get(`${holding.assetType} ${holding.code}`)
        const open = await openItem(before?.capture_id ?? null)
        let captureId = open ? before!.capture_id : null
        // Review finding 12: an item whose finding is now of another kind, or none, gives way.
        if (open && open.kind !== raise) {
          await settled(write, open, 'merged')
          captureId = null
        }
        if (raise && open?.kind === raise && fields !== undefined) await write.update('capture', open.capture_id, { fields: JSON.stringify(fields) })
        if (raise && captureId === null) {
          // Raised again only when something changed since: the status, or either side's units (a dismissed one stays dismissed).
          const changed = !before || before.status !== found.status || before.their_units !== found.theirUnits || before.our_units !== found.ourUnits || (open !== undefined && open.kind !== raise)
          if (changed) captureId = await newItem(raise, `${holding.name} (${holding.assetType})`, fields ?? null)
        }
        const row = { name: holding.name, status: found.status, target_id: found.targetId, their_units: found.theirUnits, their_value_minor: found.theirValueMinor, our_units: found.ourUnits, our_value_minor: found.ourValueMinor, checked_on: today, capture_id: captureId }
        if (before) await write.update('cross_check', before.id, row)
        else await write.insert('cross_check', { id: newId(), person_id: personId, code: holding.code, asset_type: holding.assetType, ...row })
      }

      for (const holding of notHeld) await record(holding, { status: 'not held', targetId: null, theirUnits: holding.units, theirValueMinor: holding.valueMinor, ourUnits: null, ourValueMinor: null })
      for (const holding of unmatched) await record(holding, { status: 'unmatched', targetId: null, theirUnits: holding.units, theirValueMinor: holding.valueMinor, ourUnits: null, ourValueMinor: null }, UNMATCHED)

      for (const [target, holdings] of groups) {
        const theirValueMinor = holdings.reduce((sum, holding) => sum + holding.valueMinor, 0)
        if (BALANCES.includes(holdings[0]!.assetType)) {
          // HLD-26, review finding 3: kept by itself only on the Member's own Private Account; on one others see, only once the
          // Member placed it, once or "always for this Account", as a Private statement is (TXN-25).
          const account = retirement.find((one) => one.id === target)!
          const always = await write.selectFrom('statement_always').select('id').where('account_id', '=', target).where('person_id', '=', personId).where('reader', '=', INDMONEY_READER).executeTakeFirst()
          const placed = account.private === 1 || always !== undefined
          if (placed) await keptValue(write, target, today, theirValueMinor)
          const fields = { account: target, reader: INDMONEY_READER, onDate: today, valueMinor: theirValueMinor }
          for (const [i, holding] of holdings.entries()) await record(holding, { status: placed ? 'kept' : 'held', targetId: target, theirUnits: null, theirValueMinor, ourUnits: null, ourValueMinor: null }, !placed && i === 0 ? STATEMENT_PRIVATE : undefined, !placed && i === 0 ? fields : undefined)
          continue
        }
        const ours = own.find((instrument) => instrument.id === target)!
        const theirUnits = decimal(holdings.reduce((sum, holding) => sum + scaled(holding.units ?? '0'), 0n))
        const ourUnits = decimal(ours.holdings.reduce((sum, holding) => sum + scaled(holding.units), 0n))
        const ourValueMinor = ours.holdings.every((holding) => holding.valueMinor !== null) ? ours.holdings.reduce((sum, holding) => sum + holding.valueMinor!, 0) : null
        const theirs = inHome(theirValueMinor)
        const floor = inHome(FLOOR_MINOR)
        const unitsDiffer = scaled(theirUnits) !== scaled(ourUnits)
        // Review finding 9: compared only when every Holding is at a current price and both are in the Home currency.
        const comparable = ourValueMinor !== null && theirs !== null && floor !== null && ours.holdings.every((holding) => holding.current)
        const valueDiffers = comparable && Math.abs(theirs - ourValueMinor) > Math.max(Math.abs(ourValueMinor) / 100, floor)
        const status = unitsDiffer || valueDiffers ? 'differs' : 'agrees'
        const shown = { status, targetId: target, theirUnits, theirValueMinor, ourUnits: ours.holdings.length === 1 ? ours.holdings[0]!.units : ourUnits, ourValueMinor } as const
        // One item for the Instrument, on its first code; any other code for it is recorded beside it.
        for (const [i, holding] of holdings.entries()) await record(holding, shown, status === 'differs' && i === 0 ? DIFFERS : undefined)
        // Units worked out from emails, held in one Account: confirmed as of today when INDmoney states them exactly; else its
        // disagreement is kept, so they read "INDmoney disagrees since" (#58, review finding 10). Never corrected.
        const [only] = ours.holdings
        if (ours.holdings.length !== 1 || !only) continue
        if (!unitsDiffer && only.unchecked) await confirmUnits(write, { accountId: only.accountId, instrumentId: target, onDate: today, units: only.units, source: 'cross-check' })
        if (unitsDiffer) await disagreed(write, { accountId: only.accountId, instrumentId: target, onDate: today, units: theirUnits })
      }

      // Review finding 12: a code this whole answer no longer lists is gone; its item goes with it.
      const listed = new Set(fetched.map((holding) => `${holding.assetType} ${holding.code}`))
      for (const [key, row] of kept) {
        if (listed.has(key) || row.status === 'gone') continue
        const open = await openItem(row.capture_id)
        if (open) await settled(write, open, 'merged')
        await write.update('cross_check', row.id, { status: 'gone', capture_id: null, checked_on: today })
      }
    })
  }

/** `/api/finance/cross-checks`: what the Viewer's own INDmoney Cross-check found (spec, API), and their choice for a code (HLD-28). */
export function crossCheckRoutes(core: Core) {
  return new Hono<SignedIn<Tables>>()
    .get('/cross-checks', async (c) => {
      const { scoped, viewer } = c.var
      const rows = await scoped
        .selectFrom('cross_check')
        .leftJoin('review_item', 'review_item.capture_id', 'cross_check.capture_id')
        .select(['cross_check.id', 'cross_check.name', 'cross_check.asset_type', 'cross_check.status', 'cross_check.their_units', 'cross_check.their_value_minor', 'cross_check.our_units', 'cross_check.our_value_minor', 'cross_check.checked_on', 'cross_check.chosen', 'review_item.id as item_id'])
        .where('cross_check.person_id', '=', viewer.personId)
        .orderBy('cross_check.name')
        .orderBy('cross_check.id')
        .execute()
      const checks = rows.map((row) => ({
        id: row.id,
        name: row.name,
        assetType: row.asset_type,
        status: row.status,
        checkedOn: row.checked_on,
        chosen: row.chosen === 1,
        theirs: { units: row.their_units, valueMinor: row.their_value_minor },
        ours: row.status === 'agrees' || row.status === 'differs' ? { units: row.our_units, valueMinor: row.our_value_minor } : null,
        itemId: row.item_id,
      }))
      return c.json({ checks, choices: await choicesFor(scoped, viewer.personId, core.today(), await core.homeCurrency()) }, 200)
    })
    .post(
      '/cross-checks/:id',
      validator('json', (body: unknown, c) => {
        if (typeof body !== 'object' || body === null || Array.isArray(body)) return c.json({ error: 'Send a JSON object.' }, 400)
        const { targetId }: Record<string, unknown> = { ...body }
        if (targetId !== null && typeof targetId !== 'string') return c.json({ error: 'targetId is one of your Holdings or Accounts, or null for "not in the Almirah".' }, 400)
        return { targetId }
      }),
      async (c) => {
        const { scoped, viewer } = c.var
        const { targetId } = c.req.valid('json')
        const row = await scoped.selectFrom('cross_check').select(['id', 'asset_type', 'capture_id']).where('id', '=', c.req.param('id')).where('person_id', '=', viewer.personId).executeTakeFirst()
        if (!row) return c.json({ error: 'There is no Cross-check finding of yours with that id.' }, 404)
        const kind = kindOf(row.asset_type)
        if (targetId !== null && !(await choicesFor(scoped, viewer.personId, core.today(), await core.homeCurrency())).some((choice) => choice.id === targetId && choice.for === kind))
          return c.json({ error: kind === 'balance' ? 'Choose one of your own retirement Accounts in rupees.' : 'Choose one of your own Holdings of the same kind and market.' }, 400)
        await scoped.transaction(async (write: Writer<Tables>) => {
          const item = row.capture_id ? await write.selectFrom('review_item').select(['id', 'capture_id']).where('capture_id', '=', row.capture_id).executeTakeFirst() : undefined
          if (item) await settled(write, item, 'merged')
          // Remembered for the code: the next check compares with it, or leaves it alone (HLD-28).
          await write.update('cross_check', row.id, { target_id: targetId, chosen: 1, capture_id: null, ...(targetId === null && { status: 'not held' as const }) })
        })
        return c.json({ chosen: true }, 200)
      },
    )
}
