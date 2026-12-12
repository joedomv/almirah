import type { Rule } from '../../../core/core.ts'
import { dated, minorUnits, type AlertFields } from './alert.ts'
import { ICICI } from './banks.ts'

// The real wording and layout, seen 2026-12-06; every amount, card number and date here is made up.
const alert = (id: string, sent: string, amount: string, date: string) =>
  `| |\n| Dear Customer, | * ${sent}* |\n| | |\n\n| Greetings from ICICI Bank! We have received payment of INR ${amount} on your ICICI Bank Credit Card account 4000 XXXX XXXX ${id} on ${date}. Looking forward to more opportunities to be of service to you. Thank you. Sincerely, ICICI Bank Credit Cards Team. |`

const SUBJECT = 'Payment received on your ICICI Bank Credit Card.'

const fields = (id: string, amountMinor: number, date: string): AlertFields => ({
  institution: 'ICICI Bank',
  identifier: { type: 'card', value: id },
  accountKind: 'credit_card',
  direction: 'credit',
  amountMinor,
  currency: 'INR',
  date,
  description: null,
  reference: null,
})

/**
 * ICICI Bank: a payment received on a credit card, a credit on the card's Account. The bank account it was paid from sends
 * its own alert; pairing the two as a Transfer is #44's.
 */
export const iciciCardPayment: Rule<AlertFields> = {
  id: 'icici.card-payment',
  kind: 'finance.alert.icici.card-payment',
  from: ICICI,
  // The day the mail was sent heads it; the day the payment was received is the one after the card number.
  pattern: new RegExp(
    [
      String.raw`^Dear Customer, [A-Za-z]{3} \d{1,2}, ?\d{4} Greetings from ICICI Bank! `,
      String.raw`We have received payment of INR (?<amount>[\d,.]{1,20}) on your ICICI Bank Credit Card account \d{4} X{4} X{4} (?<card>\d{4}) `,
      String.raw`on (?<day>\d{2})-(?<month>[A-Za-z]{3})-(?<year>\d{4})\. `,
      String.raw`Looking forward to more opportunities to be of service to you\. Thank you\. Sincerely, ICICI Bank Credit Cards Team\.$`,
    ].join(''),
  ),
  fields: (g) => ({
    institution: 'ICICI Bank',
    identifier: { type: 'card', value: g.card! },
    accountKind: 'credit_card',
    direction: 'credit',
    amountMinor: minorUnits(g.amount!),
    currency: 'INR',
    date: dated(g.day!, g.month!, g.year!),
    description: null,
    reference: null,
  }),
  fixtures: [
    { from: 'ICICI Bank <credit_cards@icici.bank.in>', subject: SUBJECT, text: alert('5521', 'Nov 22,2026', '28,750.40', '22-Nov-2026'), fields: fields('5521', 2_875_040, '2026-11-22') },
    { from: 'credit_cards@icicibank.com', subject: SUBJECT, text: alert('6632', 'Dec 1,2026', '500', '30-Nov-2026'), fields: fields('6632', 50_000, '2026-11-30') },
  ],
  mustNotRead: [
    {
      from: 'credit_cards@icici.bank.in',
      subject: 'Your ICICI Bank Credit Card statement',
      text: `Dear Customer, payments this month: ${alert('5521', 'Nov 22,2026', '28,750.40', '22-Nov-2026')} Your statement is attached.`,
    },
  ],
}
