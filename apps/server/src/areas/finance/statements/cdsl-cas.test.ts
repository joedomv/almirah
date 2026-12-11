import { expect, test } from 'vitest'
import type { TextItem } from '../../../core/core.ts'
import { paise, readCas } from './cas.ts'
import { cdslCas } from './cdsl-cas.ts'
import { cdslCasPages, cdslCasPagesWithExpenseRatios, cdslCasRead, inMonth, liquidRedeemed, withoutTransactions } from './cdsl-cas.fixture.ts'

/** The fixture with one piece of text changed. */
const changed = (from: string, to: string): TextItem[][] => cdslCasPages.map((page) => page.map((item) => (item.text === from ? { ...item, text: to } : item)))

test('a CDSL CAS gives each demat account\'s and each folio\'s Holdings on the statement\'s date, with the values it states (HLD-2, HLD-5)', () => {
  expect(cdslCas.recognises(cdslCasPages)).toBe(true)
  expect(cdslCas.read(cdslCasPages)).toEqual({ read: cdslCasRead })
})

test('the readers are tried in turn: a CDSL CAS is read by the CDSL reader, and a PDF that is no CAS by none (HLD-8)', () => {
  expect(readCas(cdslCasPages)).toEqual({ read: cdslCasRead })
  expect(readCas([[{ x: 50, y: 700, width: 0, text: 'Made-up savings account statement' }]])).toBeUndefined()
})

test('a CAS whose holdings do not add up to the value it states is not read (HLD-10)', () => {
  expect(cdslCas.read(changed('Portfolio Value ` 4,01,169.50 as on 31-10-2026', 'Portfolio Value ` 4,01,100.00 as on 31-10-2026'))).toEqual({ unread: 'A demat account\'s holdings do not add up to its stated value.' })
  expect(cdslCas.read(changed('76,389.13', '76,389.00'))).toEqual({ unread: 'The folios do not add up to their stated total.' })
  expect(cdslCas.read(changed('4,77,558.63', '4,77,558.00'))).toEqual({ unread: 'The accounts do not add up to the statement\'s grand total.' })
})

test('a holding whose value is not its units at its price is not read', () => {
  expect(cdslCas.read(changed('54,660.00', '54,600.00'))).toEqual({ unread: 'A holding\'s value is not its units at its price.' })
})

test('a row that is not read whole is not read at all: a broken ISIN, units with no price, a page missing', () => {
  expect(cdslCas.read(changed('INE9MU101018', 'INE9MU101019'))).toMatchObject({ unread: expect.stringContaining('ISIN') })
  expect(cdslCas.read(changed('1234.5000', '1,234.x'))).toMatchObject({ unread: expect.any(String) })
  expect(cdslCas.read(cdslCasPages.filter((_, i) => i !== 4))).toMatchObject({ unread: expect.any(String) })
  expect(cdslCas.read([])).toMatchObject({ unread: expect.any(String) })
})

/** The fixture with every piece for which `change` gives something else changed, and those it gives null dropped. */
const edited = (change: (item: TextItem, page: number) => string | null | undefined): TextItem[][] =>
  cdslCasPages.map((page, n) => page.flatMap((item) => {
    const text = change(item, n)
    return text === null ? [] : [{ ...item, text: text ?? item.text }]
  }))
/** The totals with one holding's value taken out of them, as a statement that left it out would print them. */
const without = (item: TextItem) =>
  ({ 'Portfolio Value ` 4,01,169.50 as on 31-10-2026': 'Portfolio Value ` 3,46,509.50 as on 31-10-2026', '4,77,558.63': '4,22,898.63' })[item.text]

test('amounts are read exactly, and one past what a number holds exactly is not an amount (#56 review finding 6)', () => {
  expect(paise('1,85,175.00')).toBe(18_517_500)
  expect(paise('-690.05')).toBe(-69_005)
  expect(paise('9,00,71,99,25,47,40,993.00')).toBeNull()
  // The largest amount held exactly, and the next paisa, written as a statement would print them.
  const printed = (minor: bigint) => `${minor / 100n}.${String(minor % 100n).padStart(2, '0')}`
  expect(paise(printed(BigInt(Number.MAX_SAFE_INTEGER)))).toBe(Number.MAX_SAFE_INTEGER)
  expect(paise(printed(BigInt(Number.MAX_SAFE_INTEGER) + 1n))).toBeNull()
})

test('a row whose figures are not all there is not skipped: the CAS is not read, even when the totals leave it out (#56 review finding 5)', () => {
  // The value cell of the foods row is gone, and every total is printed without it.
  const missing = edited((item, page) => (page === 4 && item.text === '54,660.00' ? null : without(item)))
  expect(cdslCas.read(missing)).toEqual({ unread: 'A row could not be read whole.' })
})

test('a row that holds no units must be worth nothing (#56 review finding 5)', () => {
  const zero = edited((item, page) => (page === 4 && item.text === '1200.000' ? '--' : without(item)))
  expect(cdslCas.read(zero)).toEqual({ unread: 'A row that holds nothing has a value.' })
})

test('one demat account printed twice, or sections valued on different days, are not read (#56 review finding 7)', () => {
  const twice = edited((item) => (item.text === '1200000000000001' ? '1200000000000002' : undefined))
  expect(cdslCas.read(twice)).toEqual({ unread: 'A demat account is printed twice.' })
  const days = edited((item) => (item.text === 'MUTUAL FUND UNITS HELD AS ON 31-10-2026' ? 'MUTUAL FUND UNITS HELD AS ON 30-10-2026' : undefined))
  expect(cdslCas.read(days)).toEqual({ unread: 'The statement\'s sections are valued on different days.' })
})

test('rows are matched to their lines in one pass: a page of 20,000 rows is read in well under a second (#56 review finding 4)', () => {
  const rows = Array.from({ length: 20_000 }, (_, i) => [
    { x: 102, y: 100_000 - i * 40 + 9, width: 0, text: 'MADE-UP INDUSTRIES' },
    { x: 22, y: 100_000 - i * 40, width: 0, text: 'INE9MU101018' },
    ...['1.000', '--', '--', '--', '1.000', '1.0000', '1.00'].map((text, n) => ({ x: 260 + n * 45, y: 100_000 - i * 40, width: 0, text })),
  ]).flat()
  const page = [{ x: 201, y: 100_100, width: 0, text: 'HOLDING STATEMENT AS ON 31-10-2026' }, ...rows]
  const started = performance.now()
  cdslCas.read([...cdslCasPages.slice(0, 3), page])
  expect(performance.now() - started).toBeLessThan(1_000)
})

test('a CAS\'s own transactions are read with it, each agreeing with its opening and closing balances and with what is held (HLD-6)', () => {
  const reading = cdslCas.read(cdslCasPages)
  expect(reading).toMatchObject({ read: { demat: [{ transactions: [] }, { transactions: cdslCasRead.demat[1]!.transactions }], folios: { transactions: cdslCasRead.folios!.transactions } } })
})

test('transactions that do not agree with their balances, or with what is held, leave the CAS unread for its Owner to look at, never guessed (HLD-6)', () => {
  // A demat row whose closing balance is not its opening plus its credit.
  expect(cdslCas.read(changed('1250.000', '1251.000'))).toEqual({ unread: 'A demat account\'s transactions do not agree with its balances.' })
  // A fund's closing balance that is not its opening plus its units.
  expect(cdslCas.read(changed('472.825', '472.800'))).toEqual({ unread: 'A fund\'s transactions do not agree with its balances.' })
  // A fund's closing balance that is not what the folio holds.
  const closing = cdslCasPages.map((page) => page.map((item) => (item.text === '523.456' && item.x === 405 ? { ...item, text: '523.457' } : item.text === '472.825' ? { ...item, text: '472.826' } : item)))
  expect(cdslCas.read(closing)).toEqual({ unread: 'A fund\'s closing balance is not what its folio holds.' })
  // An amount that is not its units at their price.
  expect(cdslCas.read(changed('5000', '5100'))).toEqual({ unread: 'A fund transaction\'s amount is not its units at their price.' })
})

test('a redemption is read as units sold, whichever way the CAS marks it', () => {
  const sold = (units: string) => cdslCasPages.map((page) => page.map((item) => {
    if (item.text === '472.825') return { ...item, text: '574.087' }
    if (item.text === '50.631') return { ...item, text: units }
    if (item.text === 'SIP Purchase-BSE -') return { ...item, text: 'Redemption -' }
    return item
  }))
  for (const units of ['-50.631', '(50.631)']) {
    expect(cdslCas.read(sold(units))).toMatchObject({ read: { folios: { transactions: [{ kind: 'sell', units: '50.631', amountMinor: 500_000 }] } } })
  }
})

test('the folios table with expense ratios and commission, as CDSL printed it in some months, gives the same Holdings', () => {
  expect(cdslCas.read(cdslCasPagesWithExpenseRatios)).toEqual({ read: cdslCasRead })
})

test('a movement row without a day it can read is not left out: the CAS is not read (review finding 4)', () => {
  expect(cdslCas.read(changed('21-10-2026', '21-1O-2026'))).toEqual({ unread: 'A transaction row could not be read whole.' })
  expect(cdslCas.read(changed('05-10-2026', '5 Oct'))).toEqual({ unread: 'A transaction row could not be read whole.' })
})

test('a transaction dated outside the statement\'s period is not read (review finding 4)', () => {
  expect(cdslCas.read(changed('14-10-2026', '14-09-2026'))).toEqual({ unread: 'A transaction is dated outside the statement\'s period.' })
  expect(cdslCas.read(changed('05-10-2026', '05-11-2026'))).toEqual({ unread: 'A transaction is dated outside the statement\'s period.' })
})

test('a fund redeemed whole is read: its sale has no folio here, for placing to find from what was held before (review finding 6)', () => {
  expect(cdslCas.read(liquidRedeemed(cdslCasPages))).toMatchObject({
    read: { folios: { holdings: [{ isin: 'INF9MU201CD3' }], transactions: [{ isin: 'INF9MU301EF2', kind: 'sell', units: '12.345', amountMinor: 2_469_000 }] } },
  })
})

test('the same CAS in another month, and with no transactions, are read too (fixtures for placing)', () => {
  expect(cdslCas.read(inMonth(cdslCasPages, '11', '30', 'Nov', 'AB00000002'))).toMatchObject({ read: { from: '2026-11-01', to: '2026-11-30', casId: 'AB00000002' } })
  expect(cdslCas.read(withoutTransactions(cdslCasPages))).toMatchObject({ read: { demat: [{ transactions: [] }, { transactions: [] }], folios: { transactions: [] } } })
})
