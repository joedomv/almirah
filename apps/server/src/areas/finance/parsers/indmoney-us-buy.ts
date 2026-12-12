import { minorUnits } from './alert.ts'
import { INDMONEY, inIndmoneyTradeLayout, LEAD, TAIL, type UsStockFields, type UsStockRule } from './indmoney.ts'

// INDmoney's wording, seen on a whole real email: "Ticker:" holds the company's NAME, never a ticker symbol. The company,
// amounts, shares and account here are made up.
const order = (company: string, amount: string, price: string, shares: string, account: string) =>
  inIndmoneyTradeLayout(
    `Your BUY order for ${company} is successful. Your order details are as follows:`,
    `| Ticker: | ${company} |
| Amount: | $${amount} |
| Price: | $${price} |
| Shares: | ${shares} |
| Order Type: | Market |
| US a/c no. : | XX${account} |`,
    'Explore US Stock',
  )

const fields = (company: string, amountMinor: number, price: string, units: string): UsStockFields => ({ what: 'buy', amountMinor, currency: 'USD', company, price, units })

/** INDmoney: a market order that bought US stock, in dollars, naming the company. */
export const indmoneyUsBuy: UsStockRule = {
  id: 'indmoney.us-buy',
  kind: 'finance.investment.indmoney.us-buy',
  from: INDMONEY,
  pattern: new RegExp(
    LEAD +
      String.raw`Ticker: (?<company>[^$:]{1,120}?) Amount: \$(?<amount>[\d,.]{1,20}) Price: \$(?<price>\d{1,9}(?:\.\d{1,8})?) Shares: (?<shares>\d{1,9}\.\d{1,8}) Order Type: \w{1,20} US a/c no\. ?: X{0,4}\d{3,4} ` +
      TAIL,
  ),
  fields: (g) => ({ what: 'buy', amountMinor: minorUnits(g.amount!), currency: 'USD', company: g.company!.trim(), price: g.price!, units: g.shares! }),
  fixtures: [
    { from: 'INDmoney <transactions@transactions.indmoney.com>', subject: 'BUY order of Made-up Robotics Inc for $25.13 is successful', text: order('Made-up Robotics Inc', '25.13', '187.53', '0.134005', '417'), fields: fields('Made-up Robotics Inc', 2513, '187.53', '0.134005') },
    { from: 'transactions@transactions.indmoney.com', subject: 'BUY order of Example Semiconductor Corp. for $1,003.71 is successful', text: order('Example Semiconductor Corp.', '1,003.71', '93.07', '10.784463', '2981'), fields: fields('Example Semiconductor Corp.', 100_371, '93.07', '10.784463') },
  ],
  mustNotRead: [
    { from: 'transactions@transactions.indmoney.com', subject: 'Re: BUY order', text: `On Mon, Asha wrote:\n${order('Made-up Robotics Inc', '25.13', '187.53', '0.134005', '417')}` },
  ],
}
