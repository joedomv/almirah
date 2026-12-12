import type { TextItem } from '../../../core/core.ts'
import { cdslCas } from './cdsl-cas.ts'

/** HLD-1: what an Instrument is, for grouping Holdings on the Investments screen. */
export type AssetClass = 'equity' | 'mutual_fund' | 'bond' | 'other'

/** One Holding as a CAS states it (HLD-2): units exactly as printed, and the value the statement gives it (HLD-30). */
export interface CasHolding {
  isin: string
  name: string
  assetClass: AssetClass
  units: string
  valueMinor: number
  /** A mutual fund folio's number, and what the statement says was invested in it. */
  folio?: string
  investedMinor?: number | null
}

/**
 * HLD-6: one investment Transaction as a CAS's own "Statement of Transactions" prints it, for its month only. A demat row
 * moves units and states no money (`in`, `out`); a fund row is units bought or sold for an amount. Units are positive, as
 * printed; the amount (paise) is what was paid or got back, stamp duty included.
 */
export interface CasTransaction {
  isin: string
  day: string
  kind: 'buy' | 'sell' | 'in' | 'out'
  units: string
  amountMinor: number | null
  description: string
  /** A fund's folio, found from what the folios hold; absent when nothing of the fund is held at the end of the period. */
  folio?: string
}

/** A depository CAS, read whole (HLD-5): each demat account, and every mutual fund folio, as of the statement's dates. */
export interface Cas {
  depository: 'CDSL' | 'NSDL'
  /** The depository's id for the statement, where it prints one, and the holder it names (HLD-9): to tell one statement, and its Person, from another. */
  casId: string | null
  holder: string | null
  from: string
  to: string
  /** One per depository account (HLD-3), named by its BO ID; an account holding nothing is there with no Holdings. */
  demat: { dp: string; boId: string; asOf: string; valueMinor: number; holdings: CasHolding[]; transactions: CasTransaction[] }[]
  /** All of the Person's folios, which go in one investment Account (HLD-3); null when the CAS lists none. */
  folios: { asOf: string; valueMinor: number; holdings: CasHolding[]; transactions: CasTransaction[] } | null
}

/** A CAS read whole, or why it was not: in words that never quote the statement, so they can be logged. */
export type Reading = { read: Cas } | { unread: string }

/** One depository's CAS. NSDL's goes beside CDSL's in `readers` once a real one has been seen (spec, open question 6). */
export interface CasReader {
  recognises(pages: TextItem[][]): boolean
  read(pages: TextItem[][]): Reading
}

// A function, as `cdsl-cas.ts` imports this module's helpers.
export const casReaders = (): CasReader[] => [cdslCas]

/** The first reader that knows the statement reads it (HLD-8); undefined when it is no CAS a reader knows. */
export function readCas(pages: TextItem[][]): Reading | undefined {
  return casReaders().find((reader) => reader.recognises(pages))?.read(pages)
}

/** Whether an ISIN's last digit checks out (ISO 6166): a misread or cut ISIN fails it. */
export function isinValid(isin: string) {
  if (!/^[A-Z]{2}[A-Z0-9]{9}\d$/.test(isin)) return false
  const digits = [...isin.slice(0, 11)].map((c) => (/\d/.test(c) ? c : String(c.charCodeAt(0) - 55))).join('')
  let sum = 0
  ;[...digits].reverse().forEach((d, i) => {
    const n = Number(d) * (i % 2 === 0 ? 2 : 1)
    sum += n > 9 ? n - 9 : n
  })
  return (10 - (sum % 10)) % 10 === Number(isin[11])
}

/** An Indian ISIN's asset class: a fund's (INF), a company's equity share (INE, security type 01), a government bond (IN0). */
export function assetClassOf(isin: string): AssetClass {
  if (isin.startsWith('INF')) return 'mutual_fund'
  if (isin.startsWith('INE')) return isin.slice(7, 9) === '01' ? 'equity' : 'other'
  return isin.startsWith('IN0') ? 'bond' : 'other'
}

/**
 * An amount as statements print it (`1,85,175.00`, `-690.00`), in paise, worked out exactly from its digits; null for
 * anything else, and for an amount too large for a number to hold exactly (#56 review finding 6).
 */
export function paise(text: string): number | null {
  if (!/^-?\d{1,3}(,\d{2,3})*\.\d{2}$|^-?\d+\.\d{2}$/.test(text)) return null
  const minor = BigInt(text.replace(/[,.]/g, ''))
  return minor <= BigInt(Number.MAX_SAFE_INTEGER) && minor >= -BigInt(Number.MAX_SAFE_INTEGER) ? Number(minor) : null
}

/** A day printed as `31-10-2026`, as `2026-10-31`; null for one that does not exist. */
export function dayOf(text: string): string | null {
  const parts = /^(\d{2})-(\d{2})-(\d{4})$/.exec(text)
  if (!parts) return null
  const [year, month, day] = [Number(parts[3]), Number(parts[2]), Number(parts[1])]
  const date = new Date(Date.UTC(year, month - 1, day))
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? `${parts[3]}-${parts[2]}-${parts[1]}` : null
}
