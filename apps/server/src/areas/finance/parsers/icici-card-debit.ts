import type { Rule } from '../../../core/core.ts'
import { dated, minorUnits, type AlertFields } from './alert.ts'
import { ICICI } from './banks.ts'

// The real wording, seen 2026-12-06; every amount, limit, merchant, card, date and phone number here is made up.
const message = (id: string, amount: string, date: string, merchant: string, available: string, total: string) =>
  `Dear Customer, Your ICICI Bank Credit Card XX${id} has been used for a transaction of INR ${amount} on ${date} at 03:52:29. Info: ${merchant}. The Available Credit Limit on your card is INR ${available} and Total Credit Limit is INR ${total}. The above limits are a total of the limits of all the Credit Cards issued to the primary card holder, including any supplementary cards. In case you have not done this transaction, to report it please call on 18002662 or SMS BLOCK space ${id} to 9215676766 from your registered mobile number. Sincerely, Team ICICI Bank`

// Gmail's plain text of the alert: the message in a table, under the bank's name.
const alert = (...parts: Parameters<typeof message>) => ` ICICI Bank Online\n\n| |\n| ${message(...parts)} |\n| This is an auto-generated e-mail. Please do not reply. |`

// The same alert sent as HTML only. Made up, with the same wording.
const inHtml = (...parts: Parameters<typeof message>) =>
  `<html><head><style>td { font-family: Arial }</style></head><body><table><tr><td><img src="https://example.invalid/icici.png" alt="ICICI Bank Online"></td></tr><tr><td>${message(...parts)}</td></tr><tr><td>This is an auto-generated e-mail. Please do not reply.</td></tr></table></body></html>`

const SUBJECT = 'Transaction alert for your ICICI Bank Credit Card'

const fields = (id: string, amountMinor: number, date: string, description: string): AlertFields => ({
  institution: 'ICICI Bank',
  identifier: { type: 'card', value: id },
  accountKind: 'credit_card',
  direction: 'debit',
  amountMinor,
  currency: 'INR',
  date,
  description,
  reference: null,
})

/** ICICI Bank: a credit card spend. The alert also quotes the card's credit limits, which are not the amount. */
export const iciciCardDebit: Rule<AlertFields> = {
  id: 'icici.card-debit',
  kind: 'finance.alert.icici.card-debit',
  from: ICICI,
  // The transaction's amount is the one after "used for a transaction of"; the limits come later and are only skipped.
  pattern: new RegExp(
    [
      String.raw`^(?:ICICI Bank Online )?Dear Customer, Your ICICI Bank Credit Card XX(?<card>\d{4}) has been used for a transaction of `,
      String.raw`INR (?<amount>[\d,.]{1,20}) on (?<month>[A-Za-z]{3}) (?<day>\d{1,2}), (?<year>\d{4}) at \d{2}:\d{2}:\d{2}\. `,
      String.raw`Info: (?<description>[^©]{1,100}?)\. The Available Credit Limit on your card is INR [\d,.]{1,20} and Total Credit Limit is INR [\d,.]{1,20}\. `,
      String.raw`The above limits are a total of the limits of all the Credit Cards issued to the primary card holder, including any supplementary cards\. `,
      String.raw`In case you have not done this transaction, [^©]{0,300}? Sincerely, Team ICICI Bank`,
      String.raw`(?: This is an auto-generated e-mail\. Please do not reply\.)?$`,
    ].join(''),
  ),
  fields: (g) => ({
    institution: 'ICICI Bank',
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
      from: 'ICICI Bank <credit_cards@icici.bank.in>',
      subject: SUBJECT,
      text: alert('5521', '5,568.00', 'Dec 04, 2026', 'SHOPMART PAY IN E COMMERCE', '2,11,432.10', '2,50,000.00'),
      fields: fields('5521', 556_800, '2026-12-04', 'SHOPMART PAY IN E COMMERCE'),
    },
    {
      // The amount is the transaction's, never a limit, even when a limit is the smaller number; a merchant may have a full stop.
      from: 'credit_cards@icicibank.com',
      subject: SUBJECT,
      text: alert('6632', '1,20,000.00', 'Nov 30, 2026', 'SAMPLE.COM TRAVEL', '9,500.25', '1,50,000.00'),
      fields: fields('6632', 12_000_000, '2026-11-30', 'SAMPLE.COM TRAVEL'),
    },
    {
      from: 'credit_cards@icici.bank.in',
      subject: SUBJECT,
      html: inHtml('5521', '<b>799.00</b>', 'Dec 01, 2026', 'SAMPLE BOOKS', '2,10,633.10', '2,50,000.00'),
      fields: fields('5521', 79_900, '2026-12-01', 'SAMPLE BOOKS'),
    },
  ],
  mustNotRead: [
    {
      from: 'credit_cards@icici.bank.in',
      subject: 'Your ICICI Bank Credit Card summary',
      text: `Dear Customer, your recent card activity: ${alert('5521', '5,568.00', 'Dec 04, 2026', 'SHOPMART PAY IN E COMMERCE', '2,11,432.10', '2,50,000.00')} Pay your bill on time.`,
    },
  ],
}
