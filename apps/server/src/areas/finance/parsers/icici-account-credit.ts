import type { Rule } from '../../../core/core.ts'
import { dated, minorUnits, type AlertFields } from './alert.ts'
import { ICICI } from './banks.ts'

// The real wording and layout, seen in the owner's inbox; every amount, account, date and Info here is made up.
const message = (account: string, amount: string, date: string, info: string) =>
  `Dear Customer, Greetings from ICICI Bank. Your ICICI Bank Account XX${account} has been credited with INR ${amount} on ${date}. Info: ${info}. NEVER SHARE your Card number, CVV, PIN, OTP, Internet Banking User ID, Password or URN with anyone, even if the caller claims to be a bank employee. Sharing these details can lead to unauthorised access to your account. Looking forward to more opportunities to be of service to you.`

// Gmail's plain text: the message, then the sign-off and the footer, each in a cell of its own.
const alert = (...parts: Parameters<typeof message>) =>
  `| |\n\n| |\n| ${message(...parts)} |\n| |\n| Sincerely, Team ICICI Bank |\n| This is an auto-generated e-mail. Please do not reply. |`

const SUBJECT = 'Transaction alert for your ICICI Bank account'

const fields = (account: string, amountMinor: number, date: string, description: string): AlertFields => ({
  institution: 'ICICI Bank',
  identifier: { type: 'account', value: account, partial: true },
  accountKind: 'savings',
  direction: 'credit',
  amountMinor,
  currency: 'INR',
  date,
  description,
  reference: null,
})

/**
 * ICICI Bank: money credited to a savings account. ICICI shows only the account's last three digits, fewer than an
 * identifier has, so the identifier is partial: a Member picks the Account the first time (TXN-3, TXN-9).
 */
export const iciciAccountCredit: Rule<AlertFields> = {
  id: 'icici.account-credit',
  kind: 'finance.alert.icici.account-credit',
  from: ICICI,
  // Info runs to the safety notice, so a full stop inside it (a payer's "PVT. LTD") is kept.
  pattern: new RegExp(
    [
      String.raw`^Dear Customer, Greetings from ICICI Bank\. Your ICICI Bank Account XX(?<account>\d{3}) has been credited with INR (?<amount>[\d,.]{1,20}) `,
      String.raw`on (?<day>\d{2})-(?<month>[A-Za-z]{3})-(?<year>\d{2})\. Info: (?<description>[^©]{1,100}?)\. `,
      String.raw`NEVER SHARE your Card number, CVV, PIN, OTP, Internet Banking User ID, Password or URN with anyone, even if the caller claims to be a bank employee\. `,
      String.raw`Sharing these details can lead to unauthorised access to your account\. Looking forward to more opportunities to be of service to you\. `,
      String.raw`Sincerely, Team ICICI Bank This is an auto-generated e-mail\. Please do not reply\.$`,
    ].join(''),
  ),
  fields: (g) => ({
    institution: 'ICICI Bank',
    identifier: { type: 'account', value: g.account!, partial: true },
    accountKind: 'savings',
    direction: 'credit',
    amountMinor: minorUnits(g.amount!),
    currency: 'INR',
    date: dated(g.day!, g.month!, g.year!),
    description: g.description!,
    reference: null,
  }),
  fixtures: [
    {
      // Interest, as the real mail had it: an amount with no grouping and no decimals, and full stops inside the Info.
      from: 'ICICI Bank <customernotification@icici.bank.in>',
      subject: SUBJECT,
      text: alert('123', '1234', '30-Sep-26', 'XX123:Int.Pd:30-06-2026 to 29-09-2026'),
      fields: fields('123', 123_400, '2026-09-30', 'XX123:Int.Pd:30-06-2026 to 29-09-2026'),
    },
    {
      // A payer whose name has a full stop in it, and an amount grouped the Indian way with paise.
      from: 'customernotification@icicibank.com',
      subject: SUBJECT,
      text: alert('456', '1,25,000.50', '02-Dec-26', 'NEFT-SAMPLE PVT. LTD'),
      fields: fields('456', 12_500_050, '2026-12-02', 'NEFT-SAMPLE PVT. LTD'),
    },
  ],
  mustNotRead: [
    {
      from: 'customernotification@icici.bank.in',
      subject: 'Your ICICI Bank account this month',
      text: `Dear Customer, here is a recent credit. ${alert('123', '1234', '30-Sep-26', 'NEFT-SAMPLE PAYER')}`,
    },
    {
      // The alert copied with a line after it, as a reminder or a statement might: not the alert's own body.
      from: 'customernotification@icici.bank.in',
      subject: 'Transaction alert for your ICICI Bank account',
      text: `${alert('123', '1234', '30-Sep-26', 'NEFT-SAMPLE PAYER')}\n\nThis is a copy for your records.`,
    },
  ],
}
