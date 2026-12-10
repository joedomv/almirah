import type { Rule } from '../../../core/core.ts'
import { dated, minorUnits, type AlertFields } from './alert.ts'
import { HDFC } from './banks.ts'

// The real wording and layout, seen 2026-12-06, plain text; every amount, biller, account, UMRN and date here is made up.
const alert = (id: string, amount: string, biller: string, date: string) =>
  `Dear Customer,\n\nRs.${amount} has been debited from HDFC Bank Account Number XXXXXXXXXX${id} towards ${biller} with UMRN HDFC0000000000012345 on ${date}.\n\nAssuring you of our best services at all times.\n\nIf you have not done above transaction, please immediately call on 18002586161 to report such transaction.\n\nWarm Regards,\nHDFC Bank.`

const SUBJECT = 'Account update for your HDFC Bank A / c'

const fields = (id: string, amountMinor: number, description: string, date: string): AlertFields => ({
  institution: 'HDFC Bank',
  identifier: { type: 'account', value: id },
  accountKind: 'savings',
  direction: 'debit',
  amountMinor,
  currency: 'INR',
  date,
  description,
  reference: null,
  instruction: 'HDFC0000000000012345',
})

/**
 * HDFC Bank: a NACH debit from a savings or current account, such as an investment or a loan's instalment. The UMRN names
 * the mandate, not this payment, so it is no reference (TXN-10).
 */
export const hdfcNachDebit: Rule<AlertFields> = {
  id: 'hdfc.nach-debit',
  kind: 'finance.alert.hdfc.nach-debit',
  from: HDFC,
  pattern: new RegExp(
    [
      String.raw`^Dear Customer, Rs\.? ?(?<amount>[\d,.]{1,20}) has been debited from HDFC Bank Account Number X{0,16}(?<account>\d{4}) `,
      String.raw`towards (?<description>[^©]{1,100}?) with UMRN (?<instruction>\w{1,40}) on (?<day>\d{2})-(?<month>[A-Za-z]{3})-(?<year>\d{4})\. `,
      String.raw`Assuring you of our best services at all times\. If you have not done above transaction, please immediately call on \d{1,15} to report such transaction\. `,
      String.raw`Warm Regards, HDFC Bank\.$`,
    ].join(''),
  ),
  fields: (g) => ({
    institution: 'HDFC Bank',
    identifier: { type: 'account', value: g.account! },
    accountKind: 'savings',
    direction: 'debit',
    amountMinor: minorUnits(g.amount!),
    currency: 'INR',
    date: dated(g.day!, g.month!, g.year!),
    description: g.description!,
    reference: null,
    instruction: g.instruction!,
  }),
  fixtures: [
    { from: 'HDFC Bank InstaAlerts <alerts@hdfcbank.bank.in>', subject: SUBJECT, text: alert('9914', '50000.00', 'Sample Clearing Corp Ltd/0012345678', '06-Dec-2026'), fields: fields('9914', 5_000_000, 'Sample Clearing Corp Ltd/0012345678', '2026-12-06') },
    { from: 'alerts@hdfcbank.net', subject: SUBJECT, text: alert('2207', '2,500.00', 'Sample Mutual Fund', '01-Nov-2026'), fields: fields('2207', 250_000, 'Sample Mutual Fund', '2026-11-01') },
  ],
  mustNotRead: [
    {
      from: 'alerts@hdfcbank.bank.in',
      subject: 'Your NACH mandates',
      text: `Dear Customer, your mandate was used:\n\n${alert('9914', '50000.00', 'Sample Clearing Corp Ltd/0012345678', '06-Dec-2026')}\n\nView all mandates online.`,
    },
  ],
}
