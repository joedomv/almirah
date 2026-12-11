import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { createPdfWork } from '../../../core/documents/pdf.ts'
import { scaled } from '../returns.ts'
import type { Cas } from './cas.ts'
import { cdslCas } from './cdsl-cas.ts'

/** Each account's (and the folios') units by ISIN at the end of a CAS, and what its own transactions add, exactly. */
const ledger = (cas: Cas) => {
  const of = (holdings: { isin: string; units: string }[], moves: { isin: string; kind: string; units: string }[]) => {
    const units = new Map<string, bigint>()
    const moved = new Map<string, bigint>()
    for (const h of holdings) units.set(h.isin, (units.get(h.isin) ?? 0n) + scaled(h.units))
    for (const m of moves) moved.set(m.isin, (moved.get(m.isin) ?? 0n) + (m.kind === 'buy' || m.kind === 'in' ? 1n : -1n) * scaled(m.units))
    return { units, moved }
  }
  return new Map([...cas.demat.map((a) => [a.boId, of(a.holdings, a.transactions)] as const), ['folios', of(cas.folios?.holdings ?? [], cas.folios?.transactions ?? [])] as const])
}

// Local only: real CASes on the owner's machine, never in the repo. Set ALMIRAH_REAL_CDSL_CAS to their paths, separated by
// `;`, and ALMIRAH_REAL_CDSL_CAS_PASSWORD to their password. Prints counts and whether everything agrees, never what they hold.
const paths = process.env.ALMIRAH_REAL_CDSL_CAS?.split(';').filter(Boolean) ?? []
const password = process.env.ALMIRAH_REAL_CDSL_CAS_PASSWORD

test.skipIf(!paths.length)('real CDSL CASes are read whole: totals add up, and each month\'s transactions agree with its balances and Holdings', async () => {
  const read: Cas[] = []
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
    if ('read' in reading) read.push(reading.read)
  }
  // Review finding 4: each month's units are the month before's plus its own transactions (counts only).
  for (let i = 1; i < read.length; i++) {
    const [before, after] = [ledger(read[i - 1]!), ledger(read[i]!)]
    const follows = [...after].every(([key, { units, moved }]) => {
      const prior = before.get(key)?.units ?? new Map<string, bigint>()
      return [...new Set([...prior.keys(), ...units.keys(), ...moved.keys()])].every((isin) => (prior.get(isin) ?? 0n) + (moved.get(isin) ?? 0n) === (units.get(isin) ?? 0n))
    })
    console.log(`CAS ${i + 1} follows CAS ${i}: ${follows ? 'yes' : 'no'}`)
    expect(follows).toBe(true)
  }
}, 120_000)
