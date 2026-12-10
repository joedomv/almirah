import type { Rule } from '../../../core/core.ts'
import { dated, minorUnits, type AlertFields } from './alert.ts'
import { IDFC, IDFC_GREETING } from './banks.ts'

// The real wording and layout, seen 2026-12-06; every name, amount, date and UTR here is made up.
const alert = (beneficiary: string, amount: string, date: string, how: string, utr: string) =>
  `     \n\nDear ,\n\nGreetings from IDFC FIRST Bank.\n\nYour beneficiary ${beneficiary} has received ₹${amount} on ${date} transferred via ${how} UTR ${utr}.\n\nThis is an auto generated e-mail. Please do not reply.`

const SUBJECT = 'Transaction alert from IDFC FIRST Bank'

const fields = (description: string, amountMinor: number, date: string, reference: string): AlertFields => ({
  institution: 'IDFC FIRST Bank',
  identifier: null,
  accountKind: 'savings',
  direction: 'debit',
  amountMinor,
  currency: 'INR',
  date,
  description,
  reference,
})

/**
 * IDFC FIRST Bank: money a beneficiary received from the Member's account. The alert names no account, so its Capture goes
 * to Review for a Member to pick one (TXN-9).
 */
export const idfcBeneficiaryPaid: Rule<AlertFields> = {
  id: 'idfc.beneficiary-paid',
  kind: 'finance.alert.idfc.beneficiary-paid',
  from: IDFC,
  pattern: new RegExp(
    [
      IDFC_GREETING + String.raw`Your beneficiary (?<description>[^©]{1,100}?) has received ₹ ?(?<amount>[\d,.]{1,20}) `,
      String.raw`on (?<day>\d{2})-(?<month>\d{2})-(?<year>\d{4}) transferred via \w{1,20} UTR (?<reference>\w{1,40})\. `,
      String.raw`This is an auto generated e-mail\. Please do not reply\.$`,
    ].join(''),
  ),
  fields: (g) => ({
    institution: 'IDFC FIRST Bank',
    identifier: null,
    accountKind: 'savings',
    direction: 'debit',
    amountMinor: minorUnits(g.amount!),
    currency: 'INR',
    date: dated(g.day!, g.month!, g.year!),
    description: g.description!,
    reference: g.reference!,
  }),
  fixtures: [
    {
      from: 'IDFC FIRST Bank <transactionalerts@idfcfirstbank.com>',
      subject: SUBJECT,
      text: alert('RAVI KUMAR', '1,000,000.00', '04-11-2026', 'RTGS', 'IDFBR62026110400000001'),
      fields: fields('RAVI KUMAR', 100_000_000, '2026-11-04', 'IDFBR62026110400000001'),
    },
    {
      from: 'transactionalerts@idfcfirst.bank.in',
      subject: SUBJECT,
      text: alert('SAMPLE LANDLORD', '35,000.00', '01-12-2026', 'IMPS', '633512345678'),
      fields: fields('SAMPLE LANDLORD', 3_500_000, '2026-12-01', '633512345678'),
    },
  ],
  mustNotRead: [
    {
      from: 'transactionalerts@idfcfirstbank.com',
      subject: 'Your transfers this month',
      text: `Dear , your transfers:\n${alert('RAVI KUMAR', '1,000,000.00', '04-11-2026', 'RTGS', 'IDFBR62026110400000001')}`,
    },
    {
      // A summary that opens with its own greeting, then copies the alert: the recipient is a name, never a sentence.
      from: 'transactionalerts@idfcfirstbank.com',
      subject: SUBJECT,
      text: `Dear Customer: here is a copy of your last alert. ${alert('RAVI KUMAR', '1,000,000.00', '04-11-2026', 'RTGS', 'IDFBR62026110400000001')}`,
    },
  ],
}
