import type { Rule } from '../../../core/core.ts'
import { balanceOf, dated, minorUnits, type AlertFields } from './alert.ts'
import { IDFC, IDFC_GREETING } from './banks.ts'

// The real wording and layout, seen 2026-12-06; every name, amount, account, date, reference, payer and balance here is made up.
const alert = (id: string, amount: string, date: string, how: string, reference: string, payer: string) =>
  `     \n\nDear RAVI KUMAR,\n\nGreetings from IDFC FIRST Bank.\n\nYour A/C XXXXXXX${id} has been credited with INR ${amount} on ${date}\n12:56:32 vide ${how} payment reference ${reference} received from ${payer}.\n\nNew balance is INR 3,400,120.75.\n\n        Always You First,\n          IDFC FIRST Bank`

const SUBJECT = 'Transaction alert from IDFC FIRST Bank'

const fields = (id: string, amountMinor: number, date: string, reference: string, description: string): AlertFields => ({
  institution: 'IDFC FIRST Bank',
  identifier: { type: 'account', value: id },
  accountKind: 'savings',
  direction: 'credit',
  amountMinor,
  currency: 'INR',
  date,
  description,
  reference,
  balanceMinor: 340_012_075,
})

/** IDFC FIRST Bank: money credited to a savings account. Its payment reference is its reference. */
export const idfcAccountCredit: Rule<AlertFields> = {
  id: 'idfc.account-credit',
  kind: 'finance.alert.idfc.account-credit',
  from: IDFC,
  pattern: new RegExp(
    [
      IDFC_GREETING + String.raw`Your A/C X{0,16}(?<account>\d{4}) has been credited with INR (?<amount>[\d,.]{1,20}) `,
      String.raw`on (?<day>\d{2})-(?<month>\d{2})-(?<year>\d{4}) \d{2}:\d{2}:\d{2} vide \w{1,20} payment reference (?<reference>\w{1,40}) received from (?<description>[^©]{1,100}?)\. `,
      String.raw`New balance is INR (?<balance>[\d,.]{1,20})\. Always You First, IDFC FIRST Bank$`,
    ].join(''),
  ),
  fields: (g) => ({
    institution: 'IDFC FIRST Bank',
    identifier: { type: 'account', value: g.account! },
    accountKind: 'savings',
    direction: 'credit',
    amountMinor: minorUnits(g.amount!),
    currency: 'INR',
    date: dated(g.day!, g.month!, g.year!),
    description: g.description!,
    reference: g.reference!,
    // TXN-23: the balance it states, kept as a Balance snapshot.
    ...balanceOf(g.balance!),
  }),
  fixtures: [
    {
      from: 'IDFC FIRST Bank <transactionalerts@idfcfirstbank.com>',
      subject: SUBJECT,
      text: alert('8842', '1,250,000.50', '02-12-2026', 'RTGS', 'ABCDR52026120200000123', 'SAMPLE TECHNOLOGIES'),
      fields: fields('8842', 125_000_050, '2026-12-02', 'ABCDR52026120200000123', 'SAMPLE TECHNOLOGIES'),
    },
    {
      // The new balance is not the amount; a payer may have a full stop in its name.
      from: 'transactionalerts@idfcfirst.bank.in',
      subject: SUBJECT,
      text: alert('3319', '4,500.00', '30-11-2026', 'NEFT', 'SAMPN52026113000000777', 'SAMPLE PVT. LTD'),
      fields: fields('3319', 450_000, '2026-11-30', 'SAMPN52026113000000777', 'SAMPLE PVT. LTD'),
    },
  ],
  mustNotRead: [
    {
      from: 'transactionalerts@idfcfirstbank.com',
      subject: 'Your IDFC FIRST Bank account this week',
      text: `Dear RAVI KUMAR, a recent credit:\n${alert('8842', '1,250,000.50', '02-12-2026', 'RTGS', 'ABCDR52026120200000123', 'SAMPLE TECHNOLOGIES')}`,
    },
    {
      // A summary that opens with its own greeting, then copies the alert: the recipient is a name, never a sentence.
      from: 'transactionalerts@idfcfirstbank.com',
      subject: SUBJECT,
      text: `Dear Customer: here is a copy of your last alert. ${alert('8842', '1,250,000.50', '02-12-2026', 'RTGS', 'ABCDR52026120200000123', 'SAMPLE TECHNOLOGIES')}`,
    },
  ],
}
