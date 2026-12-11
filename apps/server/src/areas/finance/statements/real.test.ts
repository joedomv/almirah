import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { createPdfWork } from '../../../core/documents/pdf.ts'
import { statementRules } from './index.ts'
import { addsUp, ruleFor } from './statement.ts'
import { wordsOf } from './layout.ts'

// Local only: the owner's real statements, never in the repo. `ALMIRAH_REAL_STATEMENTS` lists them as
// `<path>:<name of the variable holding its password>` joined by `;`. Prints counts and pass or fail, never content,
// never a path: a statement is named by its place in the list.
const listed = (process.env.ALMIRAH_REAL_STATEMENTS ?? '').split(';').filter(Boolean)

/** One line per statement: its ordinal, the rule that read it, its row count and whether it adds up. */
async function summary(entries: readonly string[]) {
  const pdfs = createPdfWork()
  const results: string[] = []
  for (const [n, entry] of entries.entries()) {
    const [path = '', variable = ''] = entry.split(':')
    let bytes: Buffer
    try {
      bytes = readFileSync(path)
    } catch {
      results.push(`statement ${n + 1}: the file could not be read`)
      continue
    }
    const opened = await pdfs.open(bytes, [process.env[variable] ?? ''], { text: true })
    if (opened.state !== 'open' || !opened.pages) {
      results.push(`statement ${n + 1}: ${opened.state}`)
      continue
    }
    const pages = wordsOf(opened.pages)
    const rule = ruleFor(statementRules, pages)
    const read = rule?.read(pages)
    results.push(`statement ${n + 1}: ${rule?.id ?? 'no rule'}, ${typeof read === 'object' ? `${read.rows.length} rows, adds up: ${addsUp(read)}` : `not read (${read ?? 'none'})`}`)
  }
  return results
}

test('a file that cannot be read is reported by its place in the list, never by its path', async () => {
  expect(await summary(['/made-up/folder/missing-statement.pdf:NO_SUCH_VARIABLE'])).toEqual(['statement 1: the file could not be read'])
})

test.skipIf(listed.length === 0)('each real statement is read in full by its rule, and its rows add up (TXN-26)', async () => {
  const results = await summary(listed)
  console.log(results.join('\n'))
  expect(results.every((line) => line.endsWith('adds up: true'))).toBe(true)
}, 120_000)
