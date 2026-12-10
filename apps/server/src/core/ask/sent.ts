import { holdsSecret as issuesSecret } from '../sources/hourly.ts'

// What a Member's question may hold before it may leave the server (ASK-16, review findings 1 and 2). Free text cannot be
// scanned perfectly, so this is strict: a question judged to hold a secret goes only to a local model.

// A word that labels a credential, then something after it: "my OTP 482913", "PIN is 1234", "password: hunter-two".
const LABELLED = /\b(?:otp|one[- ]time (?:password|passcode|code|pin)|verification code|security code|login code|auth(?:entication)? code|passcode|password|passwd|m?pin|upi pin|cvv|cvc)\b\W{0,12}(?:is\W{0,4})?\S/i
// A day as a Member writes one: 2026-12-05, 05/12/2026, 5-12-26, 05.12.2026. Not a run of digits for the rule below.
const ISO_DAY = /\b(\d{4})-(\d{2})-(\d{2})\b/g
const DAY_FIRST = /\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})\b/g
// Digits with at most one space, dot or dash between each: a card or account number however it is written.
const DIGITS = /\d(?:[ .\-–]?\d)*/g

const realDay = (day: string, month: string) => Number(day) >= 1 && Number(day) <= 31 && Number(month) >= 1 && Number(month) <= 12

/**
 * True when a question may hold a credential or a number that identifies an account: a code issued by mail (#45's check),
 * a labelled code or password, or six or more digits in a row once spaces, dots and dashes are taken out (a real day
 * excepted). Amounts written with grouping commas ("₹1,25,000") are not one run.
 */
export function holdsSecret(question: string): boolean {
  if (issuesSecret(question) || LABELLED.test(question)) return true
  const withoutDays = question.replace(ISO_DAY, (whole, _year: string, month: string, day: string) => (realDay(day, month) ? ' ' : whole)).replace(DAY_FIRST, (whole, day: string, month: string) => (realDay(day, month) ? ' ' : whole))
  return (withoutDays.match(DIGITS) ?? []).some((run) => run.replace(/\D/g, '').length >= 6)
}

/** A stand-in and the record it stands for, as a conversation keeps them: `[stand-in, table, id]`. */
export type StandIn = readonly [string, string, string]

const letters = (n: number): string => (n < 26 ? String.fromCharCode(65 + n) : letters(Math.floor(n / 26) - 1) + letters(n % 26))
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** One pattern for several words or names, each whole, longest first, in any script and any case. */
const anyOf = (needles: readonly string[], flags: string) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${[...needles].sort((a, b) => b.length - a.length).map(escaped).join('|')})(?![\\p{L}\\p{N}])`, flags)

/**
 * The stand-ins of one conversation (GLOSSARY: Stand-in; ASK-16, review findings 5 and 6): "Person A" for a Person, "Payee A"
 * for a Payee that is or may be a person, each keyed by its record, so two Persons with one name are two stand-ins. A
 * record keeps its stand-in for the whole conversation (`earlier`).
 */
export function standIns(earlier: readonly StandIn[]) {
  const byRecord = new Map<string, string>()
  const byStandIn = new Map<string, { table: string; id: string }>()
  const add = (standIn: string, table: string, id: string) => {
    if (byRecord.has(`${table}:${id}`) || byStandIn.has(standIn)) return
    byRecord.set(`${table}:${id}`, standIn)
    byStandIn.set(standIn, { table, id })
  }
  for (const [standIn, table, id] of earlier) add(standIn, table, id)
  return {
    /** The stand-in for a record, made on first use. */
    of(table: string, id: string, kind: 'Person' | 'Payee') {
      if (!byRecord.has(`${table}:${id}`)) add(`${kind} ${letters([...byStandIn.keys()].filter((known) => known.startsWith(`${kind} `)).length)}`, table, id)
      return byRecord.get(`${table}:${id}`)!
    },
    /** The record a stand-in stands for, if it is one of this conversation's. */
    recordOf: (standIn: string) => byStandIn.get(standIn),
    /**
     * `text` with each Person's name, and each word of it, replaced by their stand-in; a name or word that more than one
     * Person has is replaced by "[name]", as it cannot say who. Persons must have their stand-ins already.
     */
    hide(text: string, persons: readonly { id: string; name: string }[]) {
      const said = new Map<string, Set<string>>()
      const note = (needle: string, id: string) => said.set(needle.toLowerCase(), (said.get(needle.toLowerCase()) ?? new Set()).add(id))
      for (const person of persons) {
        note(person.name, person.id)
        for (const part of person.name.split(/\s+/)) if (part.length > 1) note(part, person.id)
      }
      if (said.size === 0) return text
      return text.replace(anyOf([...said.keys()], 'giu'), (found) => {
        const ids = [...said.get(found.toLowerCase())!]
        return ids.length === 1 ? (byRecord.get(`person:${ids[0]}`) ?? '[name]') : '[name]'
      })
    },
    /** `text` with each stand-in replaced by the name in `names`, in one pass, so a name is never read as a stand-in again. */
    restore(text: string, names: ReadonlyMap<string, string>) {
      return names.size === 0 ? text : text.replace(anyOf([...names.keys()], 'gu'), (standIn) => names.get(standIn) ?? standIn)
    },
    entries: (): StandIn[] => [...byStandIn].map(([standIn, { table, id }]) => [standIn, table, id]),
  }
}
export type StandIns = ReturnType<typeof standIns>
