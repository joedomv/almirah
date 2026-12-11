import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { createPdfWork } from '../../../core/documents/pdf.ts'
import { statementRules } from './index.ts'
import { addsUp, ruleFor } from './statement.ts'

// Local only: the owner's real statements, never in the repo. `ALMIRAH_REAL_STATEMENTS` lists them as
// `<path>:<name of the variable holding its password>` joined by `;`. Prints counts and pass or fail, never content.
const listed = (process.env.ALMIRAH_REAL_STATEMENTS ?? '').split(';').filter(Boolean)

test.skipIf(listed.length === 0)('each real statement is read in full by its rule, and its rows add up (TXN-26)', async () => {
  const pdfs = createPdfWork()
  const results: string[] = []
  for (const [n, entry] of listed.entries()) {
    const [path = '', variable = ''] = entry.split(':')
    const opened = await pdfs.open(readFileSync(path), [process.env[variable] ?? ''], { text: true, layout: true })
    if (opened.state !== 'open' || !opened.pages) {
      results.push(`statement ${n + 1}: ${opened.state}`)
      continue
    }
    const rule = ruleFor(statementRules, opened.pages)
    const read = rule?.read(opened.pages)
    results.push(`statement ${n + 1}: ${rule?.id ?? 'no rule'}, ${typeof read === 'object' ? `${read.rows.length} rows, adds up: ${addsUp(read)}` : `not read (${read ?? 'none'})`}`)
  }
  console.log(results.join('\n'))
  expect(results.every((line) => line.endsWith('adds up: true'))).toBe(true)
}, 120_000)
