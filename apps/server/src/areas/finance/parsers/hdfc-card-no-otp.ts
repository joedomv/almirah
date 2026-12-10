import type { Rule } from '../../../core/core.ts'
import { dated, minorUnits, type AlertFields } from './alert.ts'
import { HDFC, HDFC_CARD_HELP, hdfcCardHelp, hdfcLayout, inHdfcLayout } from './banks.ts'

// The real wording, seen 2026-12-06; every amount, merchant, card, time and authorization code here is made up.
const alert = (id: string, amount: string, merchant: string, date: string, code: string) =>
  inHdfcLayout(
    `Dear Customer, Thank you for using your HDFC Bank Card *XX${id}* for *Rs. ${amount}* at *${merchant}* on *${date} 16:45:45*. *Authorization code:* ${code} Please note that this transaction was conducted *without OTP/PIN.*${hdfcCardHelp(id)}`,
  )

// Titled "…without OTP", yet a card spend: read from its body (CAP-18, acceptance 4).
const SUBJECT = 'A charge just happened on your Credit Card without OTP'

const fields = (id: string, amountMinor: number, description: string, date: string, reference: string): AlertFields => ({
  institution: 'HDFC Bank',
  identifier: { type: 'card', value: id },
  accountKind: 'credit_card',
  direction: 'debit',
  amountMinor,
  currency: 'INR',
  date,
  description,
  reference,
})

/** HDFC Bank: a card spend made without an OTP or PIN, such as a recurring charge. Its authorization code is its reference. */
export const hdfcCardNoOtp: Rule<AlertFields> = {
  id: 'hdfc.card-no-otp',
  kind: 'finance.alert.hdfc.card-no-otp',
  from: HDFC,
  pattern: hdfcLayout(
    [
      String.raw`Dear Customer, Thank you for using your HDFC Bank Card XX(?<card>\d{4}) for Rs\.? ?(?<amount>[\d,.]{1,20}) `,
      String.raw`at (?<description>[^©]{1,100}?) on (?<day>\d{2})-(?<month>\d{2})-(?<year>\d{4}) \d{2}:\d{2}:\d{2} ?\. `,
      String.raw`Authorization code: (?<reference>\w{1,20}) Please note that this transaction was conducted without OTP/PIN\.`,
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
    reference: g.reference!,
  }),
  fixtures: [
    { from: 'HDFC Bank InstaAlerts <alerts@hdfcbank.bank.in>', subject: SUBJECT, text: alert('7302', '1499.5', 'OFFICESUITE', '03-12-2026', '012345'), fields: fields('7302', 149_950, 'OFFICESUITE', '2026-12-03', '012345') },
    { from: 'alerts@hdfcbank.net', subject: SUBJECT, text: alert('4410', '12,000', 'SAMPLE STREAMING CO', '30-11-2026', 'A1B2C3'), fields: fields('4410', 1_200_000, 'SAMPLE STREAMING CO', '2026-11-30', 'A1B2C3') },
    {
      // A merchant whose name reads like an OTP: still a card spend, read by this rule, never set aside as an OTP (CAP-18).
      from: 'alerts@hdfcbank.bank.in',
      subject: SUBJECT,
      text: alert('7302', '250.00', 'OTP IS 123456', '01-12-2026', 'Z9Y8X7'),
      fields: fields('7302', 25_000, 'OTP IS 123456', '2026-12-01', 'Z9Y8X7'),
    },
  ],
  mustNotRead: [
    {
      from: 'alerts@hdfcbank.bank.in',
      subject: 'Charges made without OTP this month',
      text: `Dear Customer, these charges were made without OTP. ${alert('7302', '1499.5', 'OFFICESUITE', '03-12-2026', '012345')}`,
    },
  ],
}
