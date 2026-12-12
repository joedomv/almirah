import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { sql } from 'kysely'
import { expect, test } from 'vitest'
import { migrations } from '../../../app.ts'
import { openDatabase } from '../../../core/db/open.ts'

test("a server set up before Finance keeps its Members' passwords when `account` becomes the table of Accounts", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'almirah-'))
  const upTo0005 = Object.fromEntries(Object.entries(migrations).filter(([name]) => name < '0006'))
  const old = await openDatabase({ dataDir, version: '1.0.0', migrations: upTo0005 })
  await sql`insert into person (id, name) values ('p1', 'Asha Example')`.execute(old)
  await sql`insert into member (id, name, email, "emailVerified", "createdAt", "updatedAt", "personId", role)
    values ('m1', 'Asha Example', 'asha@example.test', 1, '2026-01-01', '2026-01-01', 'p1', 'full')`.execute(old)
  await sql`insert into account (id, "accountId", "providerId", "userId", password, "createdAt", "updatedAt")
    values ('c1', 'm1', 'credential', 'm1', 'made-up-hash', '2026-01-01', '2026-01-01')`.execute(old)
  await old.destroy()

  const db = await openDatabase({ dataDir, version: '1.1.0', migrations })
  expect((await sql<{ password: string }>`select password from credential where "userId" = 'm1'`.execute(db)).rows).toEqual([{ password: 'made-up-hash' }])
  expect((await sql`select * from account`.execute(db)).rows).toEqual([])
})

test('the database itself refuses a Private Account owned by the Almirah (HH-22)', async () => {
  const db = await openDatabase({ dataDir: mkdtempSync(join(tmpdir(), 'almirah-')), version: '1.0.0', migrations })
  const insert = sql`insert into account (id, name, kind, currency, owner_id, private) values ('a1', 'Made-up', 'cash', 'INR', null, 1)`.execute(db)
  await expect(insert).rejects.toThrow(/CHECK constraint failed/)
})

/** A database as #41 left it (migrations up to 0012): Asha, an HDFC Account, and what the caller adds; then upgraded to now. */
async function upgradedFrom0012(scene: (old: Awaited<ReturnType<typeof openDatabase>>) => Promise<void>) {
  const dataDir = mkdtempSync(join(tmpdir(), 'almirah-'))
  const upTo0012 = Object.fromEntries(Object.entries(migrations).filter(([name]) => name < '0013'))
  const old = await openDatabase({ dataDir, version: '1.0.0', migrations: upTo0012 })
  await sql`insert into person (id, name) values ('p1', 'Asha Example')`.execute(old)
  await sql`insert into account (id, name, kind, institution, currency, owner_id) values ('a1', 'Made-up savings', 'savings', 'HDFC Bank', 'INR', null)`.execute(old)
  await scene(old)
  await old.destroy()
  return openDatabase({ dataDir, version: '1.1.0', migrations })
}

const alertFields = (changes: Record<string, unknown>) =>
  JSON.stringify({ institution: 'HDFC Bank', identifier: { type: 'account', value: '9914' }, accountKind: 'savings', direction: 'debit', amountMinor: 20_000, currency: 'INR', date: '2026-12-05', description: 'MADE-UP SHOP', reference: '100000000001', ...changes })

test("upgrading from #41, each Transaction takes the reference its Captures carry, as merging compares it (TXN-10)", async () => {
  const db = await upgradedFrom0012(async (old) => {
    for (const [transaction, reference] of [['t1', 'ab 12-34'], ['t2', null]] as const) {
      await sql`insert into "transaction" (id, account_id, on_date, amount_minor, currency, direction) values (${transaction}, 'a1', '2026-12-05', 20000, 'INR', 'debit')`.execute(old)
      await sql`insert into capture (id, kind, person_id, private, source, raw_text, fields, status) values (${`c-${transaction}`}, 'finance.alert.hdfc.upi-debit', 'p1', 0, 'gmail', 'Made-up', ${alertFields({ reference })}, 'merged')`.execute(old)
      await sql`insert into transaction_capture (id, transaction_id, capture_id) values (${`l-${transaction}`}, ${transaction}, ${`c-${transaction}`})`.execute(old)
    }
  })
  expect((await sql<{ id: string; reference: string | null }>`select id, reference from "transaction" order by id`.execute(db)).rows).toEqual([
    { id: 't1', reference: 'AB1234' },
    { id: 't2', reference: null },
  ])
})

test('upgrading from #41, every Finance Capture waiting in Review gets its Review item, for the Member whose inbox it came from (APP-11)', async () => {
  const db = await upgradedFrom0012(async (old) => {
    const waiting = { 'c-none': { identifier: null }, 'c-unread': { amountMinor: null }, 'c-two': {}, 'c-merged': {} }
    for (const [id, changes] of Object.entries(waiting)) {
      await sql`insert into capture (id, kind, person_id, private, source, raw_text, fields, status) values (${id}, 'finance.alert.hdfc.upi-debit', 'p1', 1, 'gmail', 'Made-up', ${alertFields(changes)}, ${id === 'c-merged' ? 'merged' : 'review'})`.execute(old)
    }
  })
  expect((await sql`select capture_id, person_id, kind from review_item order by capture_id`.execute(db)).rows).toEqual([
    { capture_id: 'c-none', person_id: 'p1', kind: 'finance.no-account' },
    { capture_id: 'c-two', person_id: 'p1', kind: 'finance.two-accounts' },
    { capture_id: 'c-unread', person_id: 'p1', kind: 'finance.unreadable' },
  ])
})

test("upgrading from #44's first build, a credit made from no alert for a Transfer goes, and its Transfer names the Account it went into (TXN-18, TXN-19)", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'almirah-'))
  const old = await openDatabase({ dataDir, version: '1.0.0', migrations: Object.fromEntries(Object.entries(migrations).filter(([name]) => name < '0018')) })
  await sql`insert into person (id, name) values ('p1', 'Asha Example')`.execute(old)
  await sql`insert into account (id, name, kind, currency, owner_id) values ('savings', 'Made-up savings', 'savings', 'INR', 'p1'), ('funds', 'Made-up funds', 'investment', 'INR', 'p1'), ('card', 'Made-up card', 'credit_card', 'INR', 'p1')`.execute(old)
  for (const [id, account, direction, captured] of [['sip', 'savings', 'debit', true], ['made', 'funds', 'credit', false], ['bill', 'savings', 'debit', true], ['paid', 'card', 'credit', true]] as const) {
    await sql`insert into "transaction" (id, account_id, on_date, amount_minor, currency, direction) values (${id}, ${account}, '2026-12-06', 5000000, 'INR', ${direction})`.execute(old)
    if (!captured) continue
    await sql`insert into capture (id, kind, person_id, private, source, raw_text, fields, status) values (${`c-${id}`}, 'finance.alert.made-up', 'p1', 0, 'gmail', 'Made-up', ${alertFields({})}, 'merged')`.execute(old)
    await sql`insert into transaction_capture (id, transaction_id, capture_id) values (${`l-${id}`}, ${id}, ${`c-${id}`})`.execute(old)
  }
  await sql`insert into transfer (id, debit_id, credit_id, linked_by) values ('to-funds', 'sip', 'made', 'rule'), ('to-card', 'bill', 'paid', 'rule')`.execute(old)
  await old.destroy()

  const db = await openDatabase({ dataDir, version: '1.1.0', migrations })
  expect((await sql`select id, debit_id, credit_id, to_account_id, linked_by from transfer order by id`.execute(db)).rows).toEqual([
    { id: 'to-card', debit_id: 'bill', credit_id: 'paid', to_account_id: 'card', linked_by: 'rule' },
    { id: 'to-funds', debit_id: 'sip', credit_id: null, to_account_id: 'funds', linked_by: 'rule' },
  ])
  expect((await sql<{ id: string }>`select id from "transaction" order by id`.execute(db)).rows.map((row) => row.id)).toEqual(['bill', 'paid', 'sip'])
})

test('upgrading to Holdings, every Account identifier is kept, its card holder too, and the new kinds demat and folio are allowed (TXN-3, HLD-3)', async () => {
  const db = await upgradedFrom0012(async (old) => {
    await sql`insert into account_identifier (id, account_id, type, value, holder_id) values ('i1', 'a1', 'account', '9914', null), ('i2', 'a1', 'card', '4321', 'p1')`.execute(old)
  })
  expect((await sql`select id, account_id, type, value, holder_id from account_identifier order by id`.execute(db)).rows).toEqual([
    { id: 'i1', account_id: 'a1', type: 'account', value: '9914', holder_id: null },
    { id: 'i2', account_id: 'a1', type: 'card', value: '4321', holder_id: 'p1' },
  ])
  await sql`insert into account_identifier (id, account_id, type, value) values ('i3', 'a1', 'folio', '1234567/89'), ('i5', 'a1', 'demat', '1200000000000002')`.execute(db)
  await expect(sql`insert into account_identifier (id, account_id, type, value) values ('i4', 'a1', 'made-up', 'x')`.execute(db)).rejects.toThrow(/CHECK/)
})

test('upgrading to 0038, what rules and the model read keeps any long number only to its last four, as it is now stored: Capture fields, Transaction words, Payee aliases and Bill mandates (final review, privacy 5)', async () => {
  // Made up, built from pieces so no long digit run is written out.
  const long = '6' + '0'.repeat(8) + '4321'
  const dataDir = mkdtempSync(join(tmpdir(), 'almirah-'))
  const old = await openDatabase({ dataDir, version: '1.0.0', migrations: Object.fromEntries(Object.entries(migrations).filter(([name]) => name < '0038')) })
  await sql`insert into person (id, name) values ('p1', 'Asha Example')`.execute(old)
  await sql`insert into account (id, name, kind, institution, currency, owner_id) values ('a1', 'Made-up savings', 'savings', 'HDFC Bank', 'INR', null)`.execute(old)
  await sql`insert into capture (id, kind, person_id, private, source, raw_text, fields, status, produced_by) values ('c1', 'finance.alert.hdfc.upi-debit', 'p1', 1, 'gmail', ${`Made-up ${long}`}, ${alertFields({ description: `MADE-UP SHOP/${long}`, instruction: long })}, 'merged', 'rule:hdfc.upi-debit')`.execute(old)
  await sql`insert into "transaction" (id, account_id, on_date, amount_minor, currency, direction, description) values ('t1', 'a1', '2026-12-05', 20000, 'INR', 'debit', ${`MADE-UP SHOP/${long}`})`.execute(old)
  await sql`insert into payee (id, name, kind, named_by) values ('y1', 'Made-up shop', 'business', 'code')`.execute(old)
  await sql`insert into payee_alias (id, raw, payee_id, decided_by) values ('pa1', ${`MADE-UP SHOP/${long}`}, 'y1', 'code')`.execute(old)
  await sql`insert into bill (id, account_id, kind, name, instruction, every, expected_minor, status) values ('b1', 'a1', 'payee', 'Made-up bill', ${long}, 'month', 100, 'confirmed')`.execute(old)
  await old.destroy()
  const db = await openDatabase({ dataDir, version: '1.1.0', migrations })
  const kept = 'XXXXXXXXX4321'
  const fields = (await sql<{ fields: string; raw_text: string }>`select fields, raw_text from capture`.execute(db)).rows[0]!
  expect(JSON.parse(fields.fields)).toMatchObject({ description: `MADE-UP SHOP/${kept}`, instruction: kept, amountMinor: 20_000 })
  expect(fields.raw_text).toBe(`Made-up ${long}`)
  expect((await sql`select description from "transaction"`.execute(db)).rows).toEqual([{ description: `MADE-UP SHOP/${kept}` }])
  expect((await sql`select raw from payee_alias`.execute(db)).rows).toEqual([{ raw: `MADE-UP SHOP/${kept}` }])
  expect((await sql`select instruction from bill`.execute(db)).rows).toEqual([{ instruction: kept }])
})

test('a price written finds the Holdings of its Instrument, and a statement its sibling rows, by an index, not a scan (final review, health 6)', async () => {
  const db = await openDatabase({ dataDir: mkdtempSync(join(tmpdir(), 'almirah-')), version: '1.1.0', migrations })
  const plan = async (query: ReturnType<typeof sql>) => (await sql<{ detail: string }>`explain query plan ${query}`.execute(db)).rows.map((row) => row.detail).join('; ')
  expect(await plan(sql`select set_id from holding where instrument_id = 'i1'`)).toMatch(/USING (COVERING )?INDEX/)
  expect(await plan(sql`select id from capture where document_id = 'd1' and kind = 'finance.statement.made-up'`)).toMatch(/USING (COVERING )?INDEX/)
})
