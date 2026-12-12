import { dated, minorUnits } from './alert.ts'
import { INDMONEY, inIndmoneyLayout, inIndmoneyTradeLayout, LEAD, TAIL, type UsStockFields, type UsStockRule } from './indmoney.ts'

// INDmoney's wording, seen on a whole real email. It states the rupees paid and the shares, never a dollar price
// (HLD-17: the dollar cost is worked out at the day's rate). The ticker, amounts, day and order id here are made up.
const instalment = (ticker: string, amount: string, quantity: string, day: string, order: string) =>
  inIndmoneyTradeLayout(
    `₹${amount} worth of ${ticker} has been added to your portfolio . Your SIP details are as follows:`,
    `| Stock name | ${ticker} |
| SIP amount | ₹${amount} |
| Quantity | ${quantity} |
| SIP Instalment date | ${day} |
| SIP order id | ${order} |`,
    'Check US Portfolio',
  )

const fields = (ticker: string, amountMinor: number, units: string, date: string, reference: string): UsStockFields => ({ what: 'sip', amountMinor, currency: 'INR', ticker, units, date, reference })

/** INDmoney: an SIP instalment that bought US stock, in rupees, naming the ticker. */
export const indmoneyUsSip: UsStockRule = {
  id: 'indmoney.us-sip',
  kind: 'finance.investment.indmoney.us-sip',
  from: INDMONEY,
  pattern: new RegExp(
    LEAD +
      String.raw`Stock name (?<ticker>[A-Z][A-Z0-9.-]{0,9}) SIP amount ₹ ?(?<amount>[\d,.]{1,20}) Quantity (?<quantity>\d{1,9}\.\d{1,8}) SIP Instalment date (?<year>\d{4})-(?<month>\d{2})-(?<day>\d{2}) SIP order id (?<order>[A-Za-z0-9-]{4,40}) ` +
      TAIL,
  ),
  fields: (g) => ({ what: 'sip', amountMinor: minorUnits(g.amount!), currency: 'INR', ticker: g.ticker!, units: g.quantity!, date: dated(g.day!, g.month!, g.year!), reference: g.order! }),
  fixtures: [
    { from: 'INDmoney <transactions@transactions.indmoney.com>', subject: 'Your US Stocks a/c | SIP instalment of ₹2,000 in MUPX is successful', text: instalment('MUPX', '2000', '0.112947', '2026-03-02', 'IND-3-1077713-SIP'), fields: fields('MUPX', 200_000, '0.112947', '2026-03-02', 'IND-3-1077713-SIP') },
    { from: 'transactions@transactions.indmoney.com', subject: 'Your US Stocks a/c | SIP instalment of ₹1,503.50 in EXSC is successful', text: instalment('EXSC', '1,503.50', '0.168231', '2026-04-01', 'IND-4-1078125-SIP'), fields: fields('EXSC', 150_350, '0.168231', '2026-04-01', 'IND-4-1078125-SIP') },
  ],
  mustNotRead: [
    {
      // A notice of an instalment to come is not a trade.
      from: 'transactions@transactions.indmoney.com',
      subject: 'Your US Stocks a/c | Upcoming SIP Instalment for ₹2,000 on 02-March-2026',
      text: inIndmoneyLayout('Upcoming SIP Instalment for ₹2,000 on 02-March-2026', '| Stock name | MUPX |\n| SIP amount | ₹2,000 |\n| SIP Instalment date | 2026-03-02 |'),
    },
  ],
}
