import type { Rule } from '../../../core/core.ts'
import { dated, minorUnits, type AlertFields } from './alert.ts'
import { HDFC, HDFC_CARD_HELP, hdfcCardHelp, hdfcLayout, inHdfcLayout } from './banks.ts'

// The real wording, seen 2026-12-06; every amount, merchant, card and time here is made up.
const alert = (amount: string, card: string, merchant: string, date: string) =>
  inHdfcLayout(
    `Dear Customer, Greetings from HDFC Bank. We would like to inform you that *Rs. ${amount}* has been debited from your HDFC Bank Credit Card ending *${card}* towards *${merchant}* on *${date} at 22:14:12*. To check your available balance, outstanding amount, or view recent transactions, you may use: * *Mycards:*https://example.invalid/mycards*${hdfcCardHelp(card)}`,
  )

const SUBJECT = 'A payment was made using your Credit Card'

/** HDFC Bank: a credit card spend. The alert carries no reference. */
export const hdfcCardDebit: Rule<AlertFields> = {
  id: 'hdfc.card-debit',
  kind: 'finance.alert.hdfc.card-debit',
  from: HDFC,
  pattern: hdfcLayout(
    [
      String.raw`Dear Customer, Greetings from HDFC Bank\. We would like to inform you that `,
      String.raw`Rs\.? ?(?<amount>[\d,.]{1,20}) has been debited from your HDFC Bank Credit Card ending (?<card>\d{4}) `,
      String.raw`towards (?<description>[^©]{1,100}?) on (?<day>\d{1,2}) (?<month>[A-Za-z]{3}), (?<year>\d{4}) at \d{2}:\d{2}:\d{2} ?\. `,
      String.raw`To check your available balance, outstanding amount, or view recent transactions, you may use: [^©]{0,200}?`,
      HDFC_CARD_HELP,
    ].join(''),
  ),
  fields: (g) => ({
    institution: 'HDFC Bank',
    identifier: { type: 'card', value: g.card! },
    accountKind: 'credit_card',
    direction: 'debit',
    amountMinor: minorUnits(g.amount!),
    currency: 'INR',
    date: dated(g.day!, g.month!, g.year!),
    description: g.description!,
    reference: null,
  }),
  fixtures: [
    {
      from: 'HDFC Bank InstaAlerts <alerts@hdfcbank.bank.in>',
      subject: SUBJECT,
      text: alert('4821.37', '7302', 'CLOUDHOST SERVICES C', '03 Dec, 2026'),
      fields: { institution: 'HDFC Bank', identifier: { type: 'card', value: '7302' }, accountKind: 'credit_card', direction: 'debit', amountMinor: 482_137, currency: 'INR', date: '2026-12-03', description: 'CLOUDHOST SERVICES C', reference: null },
    },
    {
      // A merchant name with a full stop in it, and a day that is written with one digit.
      from: 'alerts@hdfcbank.net',
      subject: SUBJECT,
      text: alert('1,05,000.00', '4410', 'SAMPLE.IN RETAIL', '7 Nov, 2026'),
      fields: { institution: 'HDFC Bank', identifier: { type: 'card', value: '4410' }, accountKind: 'credit_card', direction: 'debit', amountMinor: 10_500_000, currency: 'INR', date: '2026-11-07', description: 'SAMPLE.IN RETAIL', reference: null },
    },
    {
      // A day that does not exist: read, with no date, so the Capture goes to Review (CAP-16).
      from: 'alerts@hdfcbank.bank.in',
      subject: SUBJECT,
      text: alert('4821.37', '7302', 'CLOUDHOST SERVICES C', '31 Nov, 2026'),
      fields: { institution: 'HDFC Bank', identifier: { type: 'card', value: '7302' }, accountKind: 'credit_card', direction: 'debit', amountMinor: 482_137, currency: 'INR', date: null, description: 'CLOUDHOST SERVICES C', reference: null },
    },
  ],
  mustNotRead: [
    {
      from: 'alerts@hdfcbank.bank.in',
      subject: 'Your card statement is ready',
      text: `Dear Customer, your statement is ready. Your last alert: ${alert('4821.37', '7302', 'CLOUDHOST SERVICES C', '03 Dec, 2026')}`,
    },
  ],
}
