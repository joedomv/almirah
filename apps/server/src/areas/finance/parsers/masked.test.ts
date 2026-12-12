import { sql } from 'kysely'
import { expect, test } from 'vitest'
import type { Rule } from '../../../core/core.ts'
import { addressOf } from '../../../core/sources/capturing.ts'
import { jsonInit, startWithAlerts } from '../../../test-support.ts'
import { rules, usStockRules } from './index.ts'

// Final review, privacy 5: what a rule reads is stored with any run of nine or more digits cut to its last four (TXN-25's
// masking), in the Capture's fields and everything made from them: Transactions, Payee aliases, Bills and their mandates.
// Only the Capture's raw text keeps the email as it came.

/** The strings in a column: a JSON one's string values (an amount in minor units may be long), else the text itself. */
function strings(text: string): string[] {
  const walk = (value: unknown): string[] => (typeof value === 'string' ? [value] : typeof value === 'object' && value !== null ? Object.values(value).flatMap(walk) : [])
  try {
    const parsed: unknown = JSON.parse(text)
    return typeof parsed === 'object' && parsed !== null ? walk(parsed) : [text]
  } catch {
    return [text]
  }
}

test('no fixture of any parsing rule leaves a run of nine or more digits anywhere but its raw text (final review, privacy 5)', async () => {
  const s = await startWithAlerts()
  const all: readonly Rule<unknown>[] = [...rules, ...usStockRules]
  const domains = new Set(all.flatMap((rule) => rule.fixtures.map((fixture) => addressOf(fixture.from).split('@')[1]!)))
  for (const address of domains) await s.app.request('/api/sources/senders', s.signedIn(jsonInit('POST', { address, area: 'finance' })))
  for (const [i, fixture] of all.flatMap((rule) => rule.fixtures).entries()) await s.arrives({ ...fixture, messageId: `made-up-masked-${i}` })
  // Bills are suggested from what the alerts read, daily.
  s.clock.now += 25 * 60 * 60_000
  for (let i = 0; i < 5; i++) await s.jobs.tick()
  expect(await s.db.selectFrom('capture').select('id').where('produced_by', 'like', 'rule:%').execute()).not.toHaveLength(0)

  const kept: string[] = []
  const tables = await sql<{ name: string }>`select name from sqlite_master where type = 'table' and name not like 'sqlite_%' and name not in ('job', 'kysely_migration', 'kysely_migration_lock', 'meta', 'credential', 'session', 'secret')`.execute(s.db)
  for (const { name } of tables.rows) {
    const rows = await sql<Record<string, unknown>>`select * from ${sql.table(name)}`.execute(s.db)
    for (const row of rows.rows) {
      for (const [column, value] of Object.entries(row)) {
        // Ids (UUIDv7, `_id` or sign-in's `personId`) and sign-in hashes are not what a rule read; a random id may hold nine digits in a row.
        if (typeof value !== 'string' || column === 'id' || column.endsWith('_id') || column.endsWith('Id') || column.endsWith('_hash') || (name === 'capture' && column === 'raw_text')) continue
        if (strings(value).some((text) => /\d{9,}/.test(text))) kept.push(`${name}.${column}: ${value.replace(/\d/g, '9').slice(0, 120)}`)
      }
    }
  }
  expect(kept).toEqual([])
}, 120_000)
