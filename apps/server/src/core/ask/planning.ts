// Planning questions come after v1 (ADR 0006, ASK-14): what Ask does not answer yet, in one place (review finding 13).

/** A question that asks for a projection or advice: forecasts, FIRE and retirement targets, "how much will", "should I", choosing a fund. */
const PLANNING: readonly RegExp[] = [
  /\bforecast/i,
  /\bproject(?:ed|ion|ions)\b/i,
  /\bFIRE\b/,
  /\bretir(?:e|es|ing|ement)\b/i,
  /\bhow much will\b/i,
  /\bshould (?:I|we)\b/i,
  /\bwhat if\b/i,
  /\b(?:switch|swap|choose|pick|change)\b[^.?!]*\bfunds?\b/i,
]

/** What such a question is answered, before any model or tool is used. */
export const NOT_YET = 'Planning questions, such as forecasts, retirement or FIRE targets, advice on what to do, and choosing a fund, are not answered yet. Ask about what has happened instead.'

export const isPlanning = (question: string) => PLANNING.some((pattern) => pattern.test(question))

/** Words that put what an answer says at a time after the results it is based on, which are all as of today or earlier. */
const LATER: readonly RegExp[] = [
  /\bnext (?:year|month|week|quarter|decade)\b/i,
  /\bin (?:\d+|a few|several|some) (?:years?|months?|decades?)\b/i,
  /\bwill (?:be worth|be at|grow|reach|rise|fall|increase|decrease|become|have|be)\b(?! due)/i,
  /\bby (?:then|retirement|the time)\b/i,
  /\b(?:projected|forecast|expected to)\b/i,
]

/** True when an answer with a figure in it says that figure is for a time after the results' own day. */
export const projects = (answer: string) => /\d/.test(answer) && LATER.some((pattern) => pattern.test(answer))
