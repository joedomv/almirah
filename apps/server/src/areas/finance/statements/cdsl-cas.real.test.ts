import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { createPdfWork } from '../../../core/documents/pdf.ts'
import { cdslCas } from './cdsl-cas.ts'

// Local only: a real CAS on the owner's machine, never in the repo. Set ALMIRAH_REAL_CDSL_CAS to its path and
// ALMIRAH_REAL_CDSL_CAS_PASSWORD to its password. Prints counts and whether the totals add up, never what it holds.
const path = process.env.ALMIRAH_REAL_CDSL_CAS
const password = process.env.ALMIRAH_REAL_CDSL_CAS_PASSWORD

test.skipIf(!path)('a real CDSL CAS is read whole and its totals add up', async () => {
  const opened = await createPdfWork().open(readFileSync(path!), password ? [password] : [], { text: true })
  expect(opened.state).toBe('open')
  const pages = opened.state === 'open' ? (opened.pages ?? []) : []
  expect(cdslCas.recognises(pages)).toBe(true)
  const reading = cdslCas.read(pages)
  // The reason a CAS is not read never quotes it, so it is safe to show.
  console.log('unread' in reading ? `not read: ${reading.unread}` : `read: ${pages.length} pages, ${reading.read.demat.length} demat accounts, ${reading.read.demat.reduce((n, a) => n + a.holdings.length, 0)} demat holdings, ${reading.read.folios?.holdings.length ?? 0} folios; every total adds up; holder found: ${reading.read.holder ? "yes" : "no"}; CAS id found: ${reading.read.casId ? "yes" : "no"}`)
  expect('read' in reading).toBe(true)
}, 60_000)
