import type { Rule } from '../../../core/core.ts'
import { dated, minorUnits, type AlertFields } from './alert.ts'
import { ICICI } from './banks.ts'

// The real wording and layout, seen in the owner's inbox; every amount, payee, date, time, account and transaction id here is made up.
const message = (amount: string, payee: string, date: string, account: string, id: string) =>
  `Dear Customer, You have made an online RTGS payment of Rs. ${amount} towards ${payee} on ${date} at 01:53 a.m. from your ICICI Bank Savings Account XXXX${account}. The Transaction ID is ${id}. If you have not initiated this request, please call our Customer Care. Never share your card number, OTP, CVV, user ID, password, etc. with anyone, even if the person claims to be from ICICI Bank. Bank employees will never ask you for these details.`

// Gmail's plain text: the message, then the sign-off in a cell of its own.
const alert = (...parts: Parameters<typeof message>) => `| |\n\n| |\n| ${message(...parts)} |\n| |\n| Sincerely, Team ICICI Bank |`

const SUBJECT = 'RTGS transaction through ICICI Bank iMobile.'

const fields = (amountMinor: number, description: string, date: string, account: string, reference: string): AlertFields => ({
  institution: 'ICICI Bank',
  identifier: { type: 'account', value: account },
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
      String.raw`^Dear Customer, You have made an online RTGS payment of Rs\.? ?(?<amount>[\d,.]{1,20}) towards (?<description>[^©]{1,100}?) `,
      String.raw`on (?<month>[A-Za-z]{3}) (?<day>\d{1,2}), (?<year>\d{4}) at \d{1,2}:\d{2} [ap]\.m\. from your ICICI Bank Savings Account X{0,12}(?<account>\d{4})\. `,
      String.raw`The Transaction ID is (?<reference>\w{1,40})\. If you have not initiated this request, please call our Customer Care\. `,
      String.raw`Never share your card number, OTP, CVV, user ID, password, etc\. with anyone, even if the person claims to be from ICICI Bank\. `,
      String.raw`Bank employees will never ask you for these details\. Sincerely, Team ICICI Bank$`,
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
      text: alert('5,00,000.00', 'SAMPLE NAME', 'Aug 06, 2026', '1234', 'ICICR12026080600000001'),
      fields: fields(50_000_000, 'SAMPLE NAME', '2026-08-06', '1234', 'ICICR12026080600000001'),
    },
    {
      // A payee with a full stop in its name, a day of one digit, and the time after noon.
      from: 'customernotification@icicibank.com',
      subject: SUBJECT,
      text: alert('2,15,000.50', 'SAMPLE BUILDERS PVT. LTD', 'Dec 1, 2026', '5678', 'ICICR52026120100000456').replace('01:53 a.m.', '11:20 p.m.'),
      fields: fields(21_500_050, 'SAMPLE BUILDERS PVT. LTD', '2026-12-01', '5678', 'ICICR52026120100000456'),
    },
  ],
  mustNotRead: [
    {
      from: 'customernotification@icici.bank.in',
      subject: 'Your payments in iMobile',
      text: `Dear Customer, your recent payment: ${alert('5,00,000.00', 'SAMPLE NAME', 'Aug 06, 2026', '1234', 'ICICR12026080600000001')}`,
    },
    {
      // The alert copied with a line after it, as a reminder or a statement might: not the alert's own body.
      from: 'customernotification@icici.bank.in',
      subject: SUBJECT,
      text: `${alert('5,00,000.00', 'SAMPLE NAME', 'Aug 06, 2026', '1234', 'ICICR12026080600000001')}\n\nThis is a copy for your records.`,
    },
  ],
}
