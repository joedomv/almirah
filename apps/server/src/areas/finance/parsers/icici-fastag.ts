import type { Rule } from '../../../core/core.ts'
import { balanceOf, dated, minorUnits, type AlertFields } from './alert.ts'
import { ICICI } from './banks.ts'

// The real wording and layout, seen 2026-12-06; every amount, tag number, vehicle, date, time and toll plaza here is made up.
const alert = (id: string, amount: string, date: string, plaza: string, balance: string) =>
  `| |\n\n| |\n| Transaction of |\n| ₹ ${amount} |\n| |\n\n| |\n| ICICI Bank FASTag ${id} |\n\n| |\n| Linked to vehicle: XX00XX0000 |\n\n| |\n| On: ${date} |\n\n| | |\n| At: 11:05:31 a.m |\n\n| |\n| Toll Plaza: ${plaza} |\n\n| |\n| Available balance: ₹ ${balance} |\n\n| |\n| To recharge your FASTag, [click here](https://example.invalid/fastag) |\n| Or through UPI: netc.<vehicle registration number>@icici |`

const SUBJECT = 'ICICI Bank FASTag transaction alert'

const fields = (id: string, amountMinor: number, date: string, description: string, balanceMinor: number): AlertFields => ({
  institution: 'ICICI Bank',
  identifier: { type: 'tag', value: id },
  accountKind: 'wallet',
  direction: 'debit',
  amountMinor,
  currency: 'INR',
  date,
  description,
  reference: null,
  balanceMinor,
})

/** ICICI Bank: a toll paid from a FASTag, whose prepaid balance is a wallet. The tag number is its identifier (TXN-3). */
export const iciciFastag: Rule<AlertFields> = {
  id: 'icici.fastag',
  kind: 'finance.alert.icici.fastag',
  from: ICICI,
  // The balance after the toll is not the amount: only the one after "Transaction of" is read.
  pattern: new RegExp(
    [
      String.raw`^Transaction of ₹ ?(?<amount>[\d,.]{1,20}) ICICI Bank FASTag (?<tag>\d{1,20}) Linked to vehicle: \w{1,20} `,
      String.raw`On: (?<month>[A-Za-z]{3}) (?<day>\d{1,2}), (?<year>\d{4}) At: \d{2}:\d{2}:\d{2} [ap]\.m\.? `,
      String.raw`Toll Plaza: (?<description>[^©]{1,100}?) Available balance: ₹ ?(?<balance>[\d,.]{1,20}) `,
      String.raw`To recharge your FASTag, click here Or through UPI: netc\.<vehicle registration number>@icici$`,
    ].join(''),
  ),
  fields: (g) => ({
    institution: 'ICICI Bank',
    identifier: { type: 'tag', value: g.tag! },
    accountKind: 'wallet',
    direction: 'debit',
    amountMinor: minorUnits(g.amount!),
    currency: 'INR',
    date: dated(g.day!, g.month!, g.year!),
    description: g.description!,
    reference: null,
    // TXN-23: the wallet's balance after the toll, kept as a Balance snapshot.
    ...balanceOf(g.balance!),
  }),
  fixtures: [
    { from: 'ICICI Bank <services@icici.bank.in>', subject: SUBJECT, text: alert('12345678', '100.00', 'Nov 28, 2026', 'Sample Toll Plaza', '558.00'), fields: fields('12345678', 10_000, '2026-11-28', 'Sample Toll Plaza', 55_800) },
    { from: 'services@icicibank.com', subject: SUBJECT, text: alert('87654321', '1,045.00', 'Dec 02, 2026', 'Made-up Expressway Plaza', '2,310.50'), fields: fields('87654321', 104_500, '2026-12-02', 'Made-up Expressway Plaza', 231_050) },
  ],
  mustNotRead: [
    {
      from: 'services@icici.bank.in',
      subject: 'Your FASTag statement',
      text: `Your FASTag trips this month: ${alert('12345678', '100.00', 'Nov 28, 2026', 'Sample Toll Plaza', '558.00')} Drive safe.`,
    },
  ],
}
