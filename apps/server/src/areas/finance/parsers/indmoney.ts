import type { Rule } from '../../../core/core.ts'

// INDmoney's US stock emails (HLD-7, ADR 0013): what they share. Each frame is INDmoney's wording as seen on whole real
// emails (a dividend summary; a buy, an SIP instalment and a deposit); names, amounts, ids and registration numbers here are
// made up. The patterns allow short text before a trade's table (its greeting names the Member and the company) and any text
// after it, never a forwarded or quoted copy.

/** INDmoney's transactional sender. */
export const INDMONEY = /@transactions\.indmoney\.com$/

/** What an INDmoney US stock email gives (HLD-7). Amounts in minor units of `currency`; units as printed. */
export interface UsStockFields {
  what: 'buy' | 'sip' | 'deposit' | 'dividends'
  /** Whole minor units, as stated: dollars for a buy and dividends, rupees for an SIP instalment and a deposit; null when unreadable. */
  amountMinor: number | null
  currency: 'USD' | 'INR'
  /** A buy names the company (its "Ticker:" field holds the name); an SIP instalment names the ticker. */
  company?: string
  ticker?: string
  units?: string
  /** A buy's price per share in dollars, as printed. */
  price?: string
  /** The day an SIP instalment states; others take the email's own day. Null when it does not exist. */
  date?: string | null
  /** An SIP's order id, a deposit's remittance id. */
  reference?: string
  /** A deposit's dollars, and the last digits of the savings account it came from. */
  dollarsMinor?: number | null
  savings?: string
  /** A dividend summary's month, by name. */
  month?: string
}

export type UsStockRule = Rule<UsStockFields>

/** Any short text before the table, never a copy forwarded or quoted from another mail. */
export const LEAD = String.raw`^(?:(?!Forwarded|wrote:|Original Message).){0,600}?`
/** Anything after the table, up to what the rules read; never a quoted mail. */
export const TAIL = String.raw`(?:(?!Forwarded|wrote:|Original Message).){0,20000}$`

const footer = `[Privacy Policy] ⋅ [Terms & Conditions] ⋅ [Support](support@indmoney.com)
[ ] [ ] [ ] [ ] [ ]

Investments in the securities market are subject to market risks, read all the related documents carefully before investing. US stocks are offered by NSE IFSC Receipts / Global Access. Global Access is offered in tie-up with US SEC registered broker. US stocks broking services is offered by INDmoney Global (IFSC) Private Limited. INDmoney Global (IFSC) Private Limited, Unit No. GA-00, Seat No. 0-0, Ground Floor, Made-up Block-00 T, Road 00, Zone-0, Made-up Area, GIFT SEZ, Gift City, Gandhinagar, Gujarat, India, 000000 IFSCA Broker Dealer Registration No. IFSC/BD/0000-00/0000, IFSCA DP Reg No: IFSC/DP/0000-00/000.

INDmoney - [Unsubscribe]`

/** A trade or deposit email as Gmail renders its text: the title, a greeting sentence, the table, a button, the SIPC line. */
export const inIndmoneyTradeLayout = (greeting: string, table: string, button: string) => ` Invest in US Stocks!

| |
| [] |

| |
| |
| Hi Asha, ${greeting} |
| |

| |
${table}

| |
| [${button}] |
| Regulated by All funds deposited are insured up to $500K of which $250K may be in cash by SIPC. |
`

/** A dividend summary as Gmail's text part gives it: a title twice, the content, the app line, the footer. */
export const inIndmoneyLayout = (title: string, content: string) => ` ${title}

| |
| ${title} |

| |
| [] |
${content}

| |
| Get the INDmoney app! Available in the App Store or Google Play |

| |
| [ ] | [ ] |

${footer}
`
