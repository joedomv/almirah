import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { createPdfWork } from '../../../core/documents/pdf.ts'
import { cdslCas } from './cdsl-cas.ts'

// Local only: real CASes on the owner's machine, never in the repo. Set ALMIRAH_REAL_CDSL_CAS to their paths, separated by
// `;`, and ALMIRAH_REAL_CDSL_CAS_PASSWORD to their password. Prints counts and whether everything agrees, never what they hold.
const paths = process.env.ALMIRAH_REAL_CDSL_CAS?.split(';').filter(Boolean) ?? []
const password = process.env.ALMIRAH_REAL_CDSL_CAS_PASSWORD

test.skipIf(!paths.length)('real CDSL CASes are read whole: totals add up, and each month\'s transactions agree with its balances and Holdings', async () => {
  for (const [n, path] of paths.entries()) {
    const opened = await createPdfWork().open(readFileSync(path), password ? [password] : [], { text: true })
    expect(opened.state).toBe('open')
    const pages = opened.state === 'open' ? (opened.pages ?? []) : []
    expect(cdslCas.recognises(pages)).toBe(true)
    const reading = cdslCas.read(pages)
    // The reason a CAS is not read never quotes it, so it is safe to show.
    if ('unread' in reading) console.log(`CAS ${n + 1}: not read: ${reading.unread}`)
    else {
      const { demat, folios } = reading.read
      const transactions = demat.reduce((sum, account) => sum + account.transactions.length, 0)
      console.log(`CAS ${n + 1}: read: ${pages.length} pages, ${demat.length} demat accounts, ${demat.reduce((sum, account) => sum + account.holdings.length, 0)} demat holdings, ${transactions} demat transactions, ${folios?.holdings.length ?? 0} folios, ${folios?.transactions.length ?? 0} fund transactions; every total adds up and every transaction agrees with its balances and Holdings`)
    }
    expect('read' in reading).toBe(true)
  }
}, 120_000)
