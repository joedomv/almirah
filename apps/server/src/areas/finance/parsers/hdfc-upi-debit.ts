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

// The same alert as Gmail gives it when the mail has no text part: HTML only. Made up, with the same wording.
const inHtml = (amount: string, account: string, vpa: string, description: string, date: string, reference: string) =>
  `<html><head><title>HDFC Bank InstaAlerts</title><style>td { font-family: Arial }</style></head><body><table><tr><td><img src="https://example.invalid/logo.png" alt="HDFC Bank"></td></tr><tr><td>Dear Customer,<br><br>Greetings from HDFC Bank!<br><br>Rs.${amount} is debited from your account ending ${account} towards VPA ${vpa} (${description}) on ${date}. UPI transaction reference no.: ${reference}.<br><br>If you did not authorize this transaction, please report it immediately at:<br>a. When in India (Toll free): 1800&nbsp;258&nbsp;6161<br>b. When abroad: 9122 61606160<br>c. Or SMS 'BLOCK UPI' to 7300000001.<br><br>Warm regards,<br>HDFC Bank</td></tr></table></body></html>`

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
  // The alert's whole body, start to end, so a mail that quotes one is not read as one. Every open part is bounded.
  pattern: new RegExp(
    [
      String.raw`^(?:HDFC BANK )?Dear Customer, Greetings from HDFC Bank! `,
      String.raw`Rs\.? ?(?<amount>[\d,.]{1,20}) is debited from your account ending (?<account>\d{4}) `,
      String.raw`towards VPA \S{1,100} \((?<description>[^()]{1,100})\) on (?<date>\d{2}-\d{2}-\d{2})\. `,
      String.raw`UPI transaction reference no\.: (?<reference>\d{1,20})\. `,
      String.raw`If you did not authorize this transaction, please report it immediately at: [^©]{0,400}? Warm regards, HDFC Bank`,
      String.raw`(?: For more details on Service charges and Fees, click here\. © HDFC Bank)?$`,
    ].join(''),
  ),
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
    {
      // Sent as HTML only, with the amount and the account in their own tags.
      from: 'alerts@hdfcbank.bank.in',
      subject: '❗  You have done a UPI txn. Check details!',
      html: inHtml('<span style="font-weight:bold">350.00</span>', '<b>9914</b>', '****9876@okaxis', 'SAMPLE CAFE', '04-12-26', '100000000003'),
      fields: fields(35_000, 'SAMPLE CAFE', '2026-12-04', '100000000003'),
    },
  ],
  mustNotRead: [
    {
      // A reminder from the same sender that quotes an alert: not an alert itself.
      from: 'alerts@hdfcbank.bank.in',
      text: `Dear Customer, here is a summary of your recent UPI activity. ${alert('200.00', '******1234@ibl', 'RAVI KUMAR', '05-12-26', '100000000001')} Explore offers on your HDFC Bank Card.`,
      subject: 'Your UPI activity this week',
    },
  ],
}
