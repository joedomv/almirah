import type { Rule } from '../../../core/core.ts'
import { dayFirst, minorUnits, type AlertFields } from './alert.ts'

const HDFC = /@hdfcbank\.(bank\.in|net|com)$/

// Gmail's plain text of an HDFC alert: the message sits in a table, between a logo link and a footer.
const inHdfcLayout = (message: string) =>
  ` HDFC BANK\n\n| |\n| [](https://example.invalid/t/abc%2Fdef) |\n\n| |\n| |\n| ${message} |\n| |\n| For more details on Service charges and Fees, [* click here.*](https://example.invalid/t/xyz) |\n| © HDFC Bank |`

// The real wording, seen 2026-12-06; every amount, name, account, VPA, reference and phone number here is made up.
const alert = (amount: string, vpa: string, description: string, date: string, reference: string) =>
  inHdfcLayout(
    `Dear Customer, Greetings from HDFC Bank! Rs.${amount} is debited from your account ending 9914 towards VPA ${vpa} (${description}) on ${date}. UPI transaction reference no.: ${reference}. If you did not authorize this transaction, please report it immediately at: a. When in India (Toll free): 1800 258 6161 b. When abroad: 9122 61606160 c. Or SMS 'BLOCK UPI' to 7300000001. Warm regards, HDFC Bank`,
  )

const fields = (amountMinor: number, description: string, date: string, reference: string): AlertFields => ({
  institution: 'HDFC Bank',
  identifier: { type: 'account', value: '9914' },
  accountKind: 'savings',
  direction: 'debit',
  amountMinor,
  currency: 'INR',
  date,
  description,
  reference,
})

/** HDFC Bank: money paid by UPI from a savings or current account. */
export const hdfcUpiDebit: Rule<AlertFields> = {
  id: 'hdfc.upi-debit',
  kind: 'finance.alert.hdfc.upi-debit',
  from: HDFC,
  pattern:
    /Rs\.? ?(?<amount>[\d,]+(?:\.\d+)?) is debited from your account ending (?<account>\d{4}) towards VPA \S+ \((?<description>.+?)\) on (?<date>\d{2}-\d{2}-\d{2})\. UPI transaction reference no\.: (?<reference>\d+)\./,
  fields: (g) => ({
    institution: 'HDFC Bank',
    identifier: { type: 'account', value: g.account! },
    accountKind: 'savings',
    direction: 'debit',
    amountMinor: minorUnits(g.amount!),
    currency: 'INR',
    date: dayFirst(g.date!),
    description: g.description!,
    reference: g.reference!,
  }),
  fixtures: [
    {
      from: 'HDFC Bank InstaAlerts <alerts@hdfcbank.bank.in>',
      subject: '❗  You have done a UPI txn. Check details!',
      text: alert('200.00', '******1234@ibl', 'RAVI KUMAR', '05-12-26', '100000000001'),
      fields: fields(20_000, 'RAVI KUMAR', '2026-12-05', '100000000001'),
    },
    {
      from: 'alerts@hdfcbank.net',
      subject: '❗  You have done a UPI txn. Check details!',
      text: alert('1,420.50', '******5678@ptsbi', 'MEENA DEVI STORES', '03-12-26', '100000000002'),
      fields: fields(142_050, 'MEENA DEVI STORES', '2026-12-03', '100000000002'),
    },
  ],
}
