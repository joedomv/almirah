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
