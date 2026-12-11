import { minorUnits } from './alert.ts'
import { INDMONEY, inIndmoneyTradeLayout, LEAD, TAIL, type UsStockFields, type UsStockRule } from './indmoney.ts'

// INDmoney's wording, seen on a whole real email: money moving from a savings account to the US wallet, both amounts
// stated. Its PDF attachment (a remittance form) is not read. The amounts, ids and accounts here are made up.
const deposit = (rupees: string, dollars: string, remittance: string, us: string, savings: string) =>
  inIndmoneyTradeLayout(
    `Your US Stocks deposit of ₹${rupees} is received and is being processed. Once the regulatory checks are done, $${dollars} will be deposited to your INDmoney US Stocks a/c by 14-Mar-2026, 9:30 PM. Please find the remittance confirmation form for your US Stocks deposit attached for your reference. Your deposit details are as follows:`,
    `| Transfer amount: | ₹${rupees} |
| Dollars: | $${dollars} |
| Remittance id : | ${remittance} |
| US a/c no. : | XX${us} |
| Savings a/c no. : | XX${savings} |`,
    'View details',
  )

const fields = (amountMinor: number, dollarsMinor: number, reference: string, savings: string): UsStockFields => ({ what: 'deposit', amountMinor, currency: 'INR', dollarsMinor, reference, savings })

/** INDmoney: rupees from a savings account on their way to the US wallet, as dollars (a Transfer, TXN-18). */
export const indmoneyUsDeposit: UsStockRule = {
  id: 'indmoney.us-deposit',
  kind: 'finance.investment.indmoney.us-deposit',
  from: INDMONEY,
  pattern: new RegExp(
    LEAD +
      String.raw`Transfer amount: ₹ ?(?<rupees>[\d,.]{1,20}) Dollars: \$(?<dollars>[\d,.]{1,20}) Remittance id ?: (?<remittance>[A-Za-z0-9-]{4,40}) US a/c no\. ?: X{0,4}\d{3,4} Savings a/c no\. ?: X{0,16}(?<savings>\d{3,4}) ` +
      TAIL,
  ),
  // Its remittance form (a PDF) is never fetched or kept: nothing in it is read (review finding 10).
  attachments: 'ignore',
  fields: (g) => ({ what: 'deposit', amountMinor: minorUnits(g.rupees!), currency: 'INR', dollarsMinor: minorUnits(g.dollars!), reference: g.remittance!, savings: g.savings! }),
  fixtures: [
    { from: 'INDmoney <transactions@transactions.indmoney.com>', subject: 'Your US Stocks a/c XX4417 | Deposit of ₹25,017 is being processed', text: deposit('25017', '281.63', '5531907', '4417', '9918'), fields: fields(2_501_700, 28_163, '5531907', '9918') },
    { from: 'transactions@transactions.indmoney.com', subject: 'Your US Stocks a/c XX417 | Deposit of ₹3,107.50 is being processed', text: deposit('3,107.50', '34.91', '6620413', '417', '2287'), fields: fields(310_750, 3491, '6620413', '2287') },
  ],
}
