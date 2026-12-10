import type { Rule } from '../../../core/core.ts'
import { dated, minorUnits, type AlertFields } from './alert.ts'
import { ICICI } from './banks.ts'

// The real wording, as noted from the owner's inbox; every amount, account, date and payer here is made up.
const alert = (amount: string, date: string, info: string) => `Your ICICI Bank Account XX123 has been credited with INR ${amount} on ${date}. Info: ${info}.`

const SUBJECT = 'Transaction alert for your ICICI Bank account'

const fields = (amountMinor: number, date: string, description: string): AlertFields => ({
  institution: 'ICICI Bank',
  identifier: { type: 'account', value: '123' },
  accountKind: 'savings',
  direction: 'credit',
  amountMinor,
  currency: 'INR',
  date,
  description,
  reference: null,
})

/** ICICI Bank: money credited to a savings account. ICICI names the account by its last three digits, so that is its identifier. */
export const iciciAccountCredit: Rule<AlertFields> = {
  id: 'icici.account-credit',
  kind: 'finance.alert.icici.account-credit',
  from: ICICI,
  pattern: new RegExp(
    [
      String.raw`^(?:Dear Customer, )?Your ICICI Bank Account XX(?<account>\d{3,4}) has been credited with INR (?<amount>[\d,.]{1,20}) `,
      String.raw`on (?<day>\d{2})-(?<month>[A-Za-z]{3})-(?<year>\d{2})\. Info: (?<description>[^©]{1,100}?)\.`,
      // shortcut: only the start of this alert was noted from a real mail, so what follows is any short text; write it out once a whole one is seen.
      String.raw`(?: [^©]{0,600})?$`,
    ].join(''),
  ),
  fields: (g) => ({
    institution: 'ICICI Bank',
    identifier: { type: 'account', value: g.account! },
    accountKind: 'savings',
    direction: 'credit',
    amountMinor: minorUnits(g.amount!),
    currency: 'INR',
    date: dated(g.day!, g.month!, g.year!),
    description: g.description!,
    reference: null,
  }),
  fixtures: [
    { from: 'ICICI Bank <customernotification@icici.bank.in>', subject: SUBJECT, text: alert('1,234', '30-Sep-26', 'NEFT-SAMPLE PAYER'), fields: fields(123_400, '2026-09-30', 'NEFT-SAMPLE PAYER') },
    {
      // With a closing the owner's note did not record: what follows the Info is not read.
      from: 'customernotification@icici.bank.in',
      subject: SUBJECT,
      text: `Dear Customer,\n\n${alert('25,000.00', '02-Dec-26', 'IMPS-SAMPLE EMPLOYER')} The Available Balance in your Account is INR 1,10,000.00.\n\nSincerely,\nTeam ICICI Bank`,
      fields: fields(2_500_000, '2026-12-02', 'IMPS-SAMPLE EMPLOYER'),
    },
  ],
  mustNotRead: [
    {
      from: 'customernotification@icici.bank.in',
      subject: 'Your ICICI Bank account this month',
      text: `Dear Customer, here is a recent credit. ${alert('1,234', '30-Sep-26', 'NEFT-SAMPLE PAYER')}`,
    },
  ],
}
