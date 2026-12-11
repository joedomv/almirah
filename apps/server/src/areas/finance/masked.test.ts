import type { Kysely } from 'kysely'
import { expect, test } from 'vitest'
import type { Placed, TextItem } from '../../core/core.ts'
import { madeUpPdf } from '../../core/documents/made-up-pdf.ts'
import { startWithAlerts } from '../../test-support.ts'
import { cdslCasPages } from './statements/cdsl-cas.fixture.ts'
import { madeUpHdfcStatement } from './statements/hdfc-savings.ts'
import { iciciOverdraft } from './statements/icici-overdraft.ts'
import { statementRules } from './statements/index.ts'

// An account or card number in a statement's words is never kept whole (TXN-25): any run of nine or more digits keeps its
// last four, the rest masked, in a Capture's fields and text, a Transaction's description and reference, a Payee alias, and
// a Holding's label. The Document itself stays as it was. Every long digit run below is built from pieces.

const LONG = /\d{9,}/

async function start() {
  const s = await startWithAlerts()
  const uploads = async (pages: Placed[][] | TextItem[][]) => {
    const form = new FormData()
    form.set('file', new File([new Uint8Array(await madeUpPdf(pages))], 'statement.pdf', { type: 'application/pdf' }))
    form.set('private', 'false')
    expect((await s.app.request('/api/documents', s.signedIn({ method: 'POST', body: form }))).status).toBe(201)
    s.clock.now += 5 * 60_000
    for (let i = 0; i < 5; i++) await s.jobs.tick()
  }
  // Finance's tables are not in the core's type.
  const finance: Kysely<any> = s.db
  /** What was kept from statements: every place a narration's words can land. */
  const kept = async () => [
    ...(await finance.selectFrom('capture').select(['fields', 'raw_text']).where('kind', 'like', 'finance.statement.%').execute()).flatMap((c: { fields: string | null; raw_text: string }) => [c.fields ?? '', c.raw_text]),
    ...(await finance.selectFrom('transaction').select(['description', 'reference']).execute()).flatMap((t: { description: string | null; reference: string | null }) => [t.description ?? '', t.reference ?? '']),
    ...(await finance.selectFrom('payee_alias').select('raw').execute()).map((a: { raw: string }) => a.raw),
    ...(await finance.selectFrom('holding').select('label').execute()).map((h: { label: string }) => h.label),
  ]
  return { ...s, uploads, kept, finance }
}

test('a savings statement row naming an account number keeps only its last four digits, and its reference too (TXN-25)', async () => {
  const s = await start()
  const account = '50100' + '00000' + '4321'
  const reference = '63310000' + '0909'
  await s.uploads(madeUpHdfcStatement('50100000009914', '01/11/2026', '30/11/2026', 123_456_78, [{ date: '02/11/2026', narration: [`NEFT-${account}-MADE-UP LOAN`, `Ref ${reference}`], minor: 1_357_91, out: true }], 10))
  const kept = await s.kept()
  expect(kept.join('\n')).toContain('XXXXXXXXXX4321')
  expect(kept.join('\n')).toContain('XXXXXXXX0909')
  expect(kept.filter((text) => LONG.test(text))).toEqual([])
})

test('a card statement row with a long reference in its words keeps only its last four digits (TXN-25)', async () => {
  const s = await start()
  await s.uploads(statementRules.find((rule) => rule.id === 'hdfc.card-statement')!.fixtures[0]!.pages)
  expect((await s.kept()).filter((text) => LONG.test(text))).toEqual([])
})

test('an Overdraft loan statement\'s interest rows keep only the last four digits of the account number they name (TXN-25, TXN-37)', async () => {
  const s = await start()
  await s.uploads(iciciOverdraft.fixtures[0]!.pages)
  const kept = await s.kept()
  expect(kept.join('\n')).toContain('XXXXXXXX7702:Transfer Int.Coll')
  expect(kept.filter((text) => LONG.test(text))).toEqual([])
})

test('a CAS Holding whose name carries a long number keeps only its last four digits (HLD-2)', async () => {
  const s = await start()
  const pages = cdslCasPages.map((page) => page.map((item) => (item.text.includes('Growth Option') ? { ...item, text: item.text.replace('Growth Option', `Growth Option ${'98765' + '43210'}`) } : item)))
  await s.uploads(pages)
  const labels = (await s.finance.selectFrom('holding').select('label').execute()).map((h: { label: string }) => h.label)
  expect(labels.some((label) => label.includes('XXXXXX3210'))).toBe(true)
  expect(labels.filter((label) => LONG.test(label))).toEqual([])
})
