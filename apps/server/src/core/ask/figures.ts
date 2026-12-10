// The figures an answer may hold (ASK-11, review findings 7 and 8). A tool declares each figure it puts in a result, by
// kind, and the server writes it as the Member should read it. An answer is shown only when every figure in it is one of
// those: an amount with the same sign, currency and value; a percentage a tool computed; a count; a date. Digits in a
// label authorise nothing, and a number with a scale word, or written out in words, is never shown.

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december']
const MONTH = `(${MONTHS.map((month) => `${month.slice(0, 3)}(?:${month.slice(3)})?`).join('|')})\\.?`
const monthOf = (name: string) => MONTHS.findIndex((month) => month.startsWith(name.toLowerCase().slice(0, 3))) + 1

const CURRENCIES: Record<string, string> = { '₹': 'INR', rs: 'INR', 'rs.': 'INR', inr: 'INR', rupee: 'INR', rupees: 'INR', $: 'USD', us$: 'USD', usd: 'USD', '€': 'EUR', eur: 'EUR', '£': 'GBP', gbp: 'GBP' }
const NUMBER = String.raw`\d[\d,]*(?:\.\d+)?`
const SIGN = String.raw`[-−–]`
// "-₹50.00", "₹-50", "Rs. 1,000", "USD 12.50"; and "1,000 INR", "500 rupees".
const AMOUNT_BEFORE = new RegExp(String.raw`(${SIGN}\s?)?(₹|Rs\.?|INR|US\$|USD|\$|€|EUR|£|GBP)\s?(${SIGN}\s?)?(${NUMBER})`, 'gi')
const AMOUNT_AFTER = new RegExp(String.raw`(${SIGN}\s?)?(${NUMBER})\s?(INR|USD|EUR|GBP|rupees?)\b`, 'gi')
const PERCENT = new RegExp(String.raw`(${SIGN}\s?)?(${NUMBER})\s?(?:%|per\s?cent\b)`, 'gi')
const ISO_DAY = /\b\d{4}-\d{2}-\d{2}\b/g
const DAY_MONTH = new RegExp(String.raw`\b(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?${MONTH}(?:,?\s+(\d{4}))?\b`, 'gi')
const MONTH_YEAR = new RegExp(String.raw`\b${MONTH},?\s+(\d{4})\b`, 'gi')
const MONTH_DAY = new RegExp(String.raw`\b${MONTH}\s+(\d{1,2})(?:st|nd|rd|th)?\b(?:,?\s+(\d{4}))?`, 'gi')
const ANY_NUMBER = new RegExp(NUMBER, 'g')
// A number with a scale after it, and numbers written out: hundred and above, the tens and the teens.
const SCALED = /\d\s*(?:k|lakhs?|lacs?|crores?|cr|thousand|millions?|mn|billions?|bn)\b/gi
const IN_WORDS = /\b(?:ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundreds?|thousands?|lakhs?|lacs?|crores?|millions?|billions?)\b/gi

/** A written number's value in hundredths, or undefined when it has more than two decimals. */
function hundredths(written: string): number | undefined {
  const [whole = '', fraction = ''] = written.replace(/,/g, '').split('.')
  if (fraction.length > 2) return undefined
  return Number(whole) * 100 + Number(fraction.padEnd(2, '0'))
}

const amountKey = (currency: string, minor: number) => `${currency}:${minor}`
const formatted = (minor: number, currency: string) => {
  const major = Math.abs(minor) / 100
  const sign = minor < 0 ? '-' : ''
  // INR in Indian grouping with its sign, as the Member reads it; any other currency by its code.
  return currency === 'INR'
    ? `${sign}₹${new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(major)}`
    : `${sign}${currency} ${new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(major)}`
}

/** The figures one question's tool results declared. Each method returns the figure as it is sent and shown. */
export function createFigures() {
  const amounts = new Set<string>()
  const percents = new Set<number>()
  const counts = new Set<number>()
  const dates = new Set<string>()
  return {
    /** An amount in minor units (TXN-29: hundredths), negative for money back. */
    amount(minor: number, currency: string) {
      amounts.add(amountKey(currency, minor))
      return formatted(minor, currency)
    },
    count(n: number) {
      counts.add(n)
      return n
    },
    /** A percentage the tool computed, to one decimal. */
    percent(value: number) {
      const rounded = Math.round(value * 10) / 10
      percents.add(rounded)
      return `${rounded}%`
    },
    /** A day, `YYYY-MM-DD`. */
    date(day: string) {
      dates.add(day)
      return day
    },
    has: {
      amount: (currency: string, minor: number) => amounts.has(amountKey(currency, minor)),
      percent: (value: number) => percents.has(value),
      count: (n: number) => counts.has(n),
      date: (day: string) => dates.has(day),
      day: (day: number, month: number, year?: number) => [...dates].some((d) => Number(d.slice(8, 10)) === day && Number(d.slice(5, 7)) === month && (year === undefined || Number(d.slice(0, 4)) === year)),
      month: (month: number, year: number) => [...dates].some((d) => Number(d.slice(5, 7)) === month && Number(d.slice(0, 4)) === year),
      year: (year: number) => [...dates].some((d) => Number(d.slice(0, 4)) === year),
    },
  }
}
export type Figures = ReturnType<typeof createFigures>

/**
 * ASK-11: what in `answer` is not one of the declared figures; empty when it may be shown. `labels` are the names a tool
 * sent (Accounts, Categories, Payees): copied whole they are words, and their digits are no figure.
 */
export function unshown(answer: string, figures: Figures, labels: readonly string[]): string[] {
  const wrong: string[] = []
  let text = [...labels].sort((a, b) => b.length - a.length).reduce((out, label) => (label ? out.split(label).join(' ') : out), answer)
  for (const pattern of [SCALED, IN_WORDS]) wrong.push(...(text.match(pattern) ?? []))
  /** Reads each match of `pattern` with `ok` and takes it out, so what is left is only what later checks read. */
  const take = (pattern: RegExp, ok: (groups: string[], whole: string) => boolean) => {
    text = text.replace(pattern, (whole: string, ...args: unknown[]) => {
      // The groups, before the offset and the whole string; one that took no part is ''.
      if (!ok(args.slice(0, -2).map((group) => (typeof group === 'string' ? group : '')), whole)) wrong.push(whole.trim())
      return ' '
    })
  }
  const amount = (sign: boolean, written: string, currency: string) => {
    const value = hundredths(written)
    return value !== undefined && figures.has.amount(CURRENCIES[currency.toLowerCase()] ?? '', sign ? -value : value)
  }
  take(AMOUNT_BEFORE, ([before = '', marker = '', after = '', number = '']) => amount(Boolean(before || after), number, marker))
  take(AMOUNT_AFTER, ([sign = '', number = '', code = '']) => amount(Boolean(sign), number, code))
  take(PERCENT, ([sign = '', number = '']) => figures.has.percent(Number(number.replace(/,/g, '')) * (sign ? -1 : 1)))
  take(ISO_DAY, (_, day) => figures.has.date(day))
  take(DAY_MONTH, ([day = '', month = '', year = '']) => figures.has.day(Number(day), monthOf(month), year ? Number(year) : undefined))
  take(MONTH_YEAR, ([month = '', year = '']) => figures.has.month(monthOf(month), Number(year)))
  take(MONTH_DAY, ([month = '', day = '', year = '']) => figures.has.day(Number(day), monthOf(month), year ? Number(year) : undefined))
  // Every other number: a count, or a year a declared date has ("in 2026").
  take(ANY_NUMBER, (_, written) => {
    const value = Number(written.replace(/,/g, ''))
    return Number.isInteger(value) && (figures.has.count(value) || (/^\d{4}$/.test(written) && figures.has.year(value)))
  })
  return wrong
}
