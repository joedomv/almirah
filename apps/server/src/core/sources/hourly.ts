// The hourly job for mail no rule read (CAP-21 to CAP-25, ADR 0013).

const MONTH = /\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b/gi
// The words after a greeting are someone's name: "Dear MEERA SAMPLE,".
const GREETED = /\b([Dd]ear|[Hh]i|[Hh]ello|M[Rr][Ss]?\.?|M[Ss]\.?)((?:\s+[A-Z][A-Za-z'-]*){1,3})/g
const escaped = (word: string) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * What is sent to a model, and nothing more (ASK-16): a full account or card number keeps its last four digits, so the
 * extraction can still name the Account; a PAN, a link (it may carry a token), an address, and a password or code are hidden.
 */
export const masked = (text: string) =>
  text
    .replace(/https?:\/\/\S+/gi, '[link]')
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '[address]')
    .replace(/\b[A-Z]{5}\d{4}[A-Z]\b/gi, '[PAN]')
    .replace(/\b(password|passcode|pin|otp|cvv)\b(\s*(?:is|:|-)?\s*)\S+/gi, '$1$2[hidden]')
    .replace(/(?<!\d)\d(?:[ -]?\d){8,}(?!\d)/g, (digits) => `XXXX${digits.replace(/\D/g, '').slice(-4)}`)
    .replace(/\b(?=[\w-]*\d)(?=[\w-]*[a-z])[\w-]{20,}\b/gi, '[hidden]')

/**
 * CAP-23: a subject as the verdict table keys it. Masked first, then the Almirah's Persons' names and greeted names, month
 * names and every run of digits become placeholders, so "Statement for November-2026" and "…October-2026" share one verdict.
 */
export function normalised(subject: string, names: readonly string[]) {
  const words = names.flatMap((name) => name.split(/\s+/)).filter((word) => word.length > 1)
  const named = words.reduce((text, word) => text.replace(new RegExp(`\\b${escaped(word)}\\b`, 'gi'), '<name>'), masked(subject))
  return named
    .replace(GREETED, (_, greeting: string, greeted: string) => greeting + greeted.replace(/[A-Za-z'-]+/g, '<name>'))
    .replace(MONTH, '<month>')
    .replace(/\d+/g, '#')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
}
