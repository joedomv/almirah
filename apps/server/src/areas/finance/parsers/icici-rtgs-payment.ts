import type { Rule } from '../../../core/core.ts'
import { dated, minorUnits, type AlertFields } from './alert.ts'
import { ICICI } from './banks.ts'

// The real wording, as noted from the owner's inbox; every amount, payee, date, time, account and transaction id here is made up.
const alert = (amount: string, payee: string, date: string, id: string) =>
  `You have made an online RTGS payment of Rs. ${amount} towards ${payee} on ${date} at 01:53 a.m. from your ICICI Bank Savings Account XXXX1234. The Transaction ID is ${id}.`

const SUBJECT = 'RTGS transaction through ICICI Bank iMobile.'

const fields = (amountMinor: number, description: string, date: string, reference: string): AlertFields => ({
  institution: 'ICICI Bank',
  identifier: { type: 'account', value: '1234' },
  accountKind: 'savings',
  direction: 'debit',
  amountMinor,
  currency: 'INR',
  date,
  description,
  reference,
})

/** ICICI Bank: an RTGS payment made in iMobile from a savings account. Its transaction id is its reference. */
export const iciciRtgsPayment: Rule<AlertFields> = {
  id: 'icici.rtgs-payment',
  kind: 'finance.alert.icici.rtgs-payment',
  from: ICICI,
  pattern: new RegExp(
    [
      String.raw`^(?:Dear Customer, )?You have made an online RTGS payment of Rs\.? ?(?<amount>[\d,.]{1,20}) towards (?<description>[^©]{1,100}?) `,
      String.raw`on (?<month>[A-Za-z]{3}) (?<day>\d{1,2}), (?<year>\d{4}) at \d{1,2}:\d{2} [ap]\.m\. from your ICICI Bank Savings Account X{0,12}(?<account>\d{4})\. `,
      String.raw`The Transaction ID is (?<reference>\w{1,40})\.`,
      // shortcut: only the start of this alert was noted from a real mail, so what follows is any short text; write it out once a whole one is seen.
      String.raw`(?: [^©]{0,600})?$`,
    ].join(''),
  ),
  fields: (g) => ({
    institution: 'ICICI Bank',
    identifier: { type: 'account', value: g.account! },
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
      from: 'ICICI Bank <customernotification@icici.bank.in>',
      subject: SUBJECT,
      text: alert('5,00,000.00', 'SAMPLE BUILDERS', 'Aug 06, 2026', 'ICICR52026080600000123'),
      fields: fields(50_000_000, 'SAMPLE BUILDERS', '2026-08-06', 'ICICR52026080600000123'),
    },
    {
      // With a greeting and a closing the owner's note did not record: what follows the transaction id is not read.
      from: 'customernotification@icici.bank.in',
      subject: SUBJECT,
      text: `Dear Customer,\n\n${alert('2,15,000.00', 'RAVI KUMAR', 'Dec 01, 2026', 'ICICR52026120100000456')} Please call 1800 1080 if you have not made this payment.\n\nSincerely,\nTeam ICICI Bank`,
      fields: fields(21_500_000, 'RAVI KUMAR', '2026-12-01', 'ICICR52026120100000456'),
    },
  ],
  mustNotRead: [
    {
      from: 'customernotification@icici.bank.in',
      subject: 'Your payments in iMobile',
      text: `Dear Customer, your recent payment: ${alert('5,00,000.00', 'SAMPLE BUILDERS', 'Aug 06, 2026', 'ICICR52026080600000123')}`,
    },
  ],
}
