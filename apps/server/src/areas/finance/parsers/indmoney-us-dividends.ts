import { minorUnits } from './alert.ts'
import { INDMONEY, inIndmoneyLayout, TAIL, type UsStockFields, type UsStockRule } from './indmoney.ts'

// The real wording, seen on a real summary; the name, amount, count and month here are made up. It states one month's total
// across stocks, never a stock's own: kept on the Account, not on a Holding (HLD-7).
const summary = (name: string, amount: string, count: string, month: string) =>
  inIndmoneyLayout(
    'Check Dividends on your US Stocks Holdings',
    `| Hi ${name}, You received *$${amount}* in dividends from *${count}* * US stocks* in *${month}*. These small wins add up. Keep going! Want to see the full breakdown? |
| [ View Dividends ] |`,
  )

const fields = (amountMinor: number, month: string): UsStockFields => ({ what: 'dividends', amountMinor, currency: 'USD', month })

/** INDmoney: the month's dividends from US stocks, in dollars. */
export const indmoneyUsDividends: UsStockRule = {
  id: 'indmoney.us-dividends',
  kind: 'finance.investment.indmoney.us-dividends',
  from: INDMONEY,
  pattern: new RegExp(
    String.raw`^Check Dividends on your US Stocks Holdings Check Dividends on your US Stocks Holdings \[\] Hi [^,]{1,60}, You received \$(?<amount>[\d,.]{1,20}) in dividends from \d{1,4} US stocks in (?<month>[A-Z][a-z]{2,8}) \. These small wins add up\. ` + TAIL,
  ),
  fields: (g) => ({ what: 'dividends', amountMinor: minorUnits(g.amount!), currency: 'USD', month: g.month! }),
  fixtures: [
    { from: 'INDmoney <transactions@transactions.indmoney.com>', subject: '$3.17 in Dividends from US Stocks in March | View Now', text: summary('Asha', '3.17', '2', 'March'), fields: fields(317, 'March') },
    { from: 'transactions@transactions.indmoney.com', subject: '$12.09 in Dividends from US Stocks in November | View Now', text: summary('Ravi', '12.09', '1', 'November'), fields: fields(1209, 'November') },
  ],
  mustNotRead: [
    { from: 'transactions@transactions.indmoney.com', subject: 'Fwd: dividends', text: `---------- Forwarded message ---------\n${summary('Asha', '3.17', '2', 'March')}` },
  ],
}
