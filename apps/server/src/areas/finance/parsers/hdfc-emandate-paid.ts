import type { Rule } from '../../../core/core.ts'
import { dated, minorUnits, type AlertFields } from './alert.ts'
import { HDFC, hdfcLayout, inHdfcLayout } from './banks.ts'

// The real wording, seen 2026-12-06; every biller, amount, card, date and mandate id here is made up.
const alert = (id: string, biller: string, amount: string, date: string) =>
  inHdfcLayout(
    `Dear Customer, Greetings from HDFC Bank! Your ${biller} bill, set up through E-mandate (Auto payment), has been successfully paid using your HDFC Bank Credit Card ending ${id}. Transaction Details: Amount: INR ${amount} Date: ${date} Mandate ID: AbCdEfGh1J To manage your e-Mandates, please visit: https://example.invalid/mandate For queries/to Block and Reissue, Call 18002586161/SMS BLOCK CC ${id} to 7308080808 through your registered Mobile Number. Thank you for banking with us. Warm regards, HDFC Bank`,
  )

const SUBJECT = 'View: Account update for your HDFC Bank A/c'

const fields = (id: string, description: string, amountMinor: number, date: string): AlertFields => ({
  institution: 'HDFC Bank',
  identifier: { type: 'card', value: id },
  accountKind: 'credit_card',
  direction: 'debit',
  amountMinor,
  currency: 'INR',
  date,
  description,
  reference: null,
  instruction: 'AbCdEfGh1J',
})

/**
 * HDFC Bank: a bill paid from a credit card by e-mandate. HDFC also sends a card alert for the same payment. The mandate id
 * names every payment made under the mandate, not this one, so it is no reference (TXN-10).
 */
export const hdfcEmandatePaid: Rule<AlertFields> = {
  id: 'hdfc.emandate-paid',
  kind: 'finance.alert.hdfc.emandate-paid',
  from: HDFC,
  pattern: hdfcLayout(
    [
      String.raw`Dear Customer, Greetings from HDFC Bank! Your (?<description>[^©]{1,100}?) bill, set up through E-mandate \(Auto payment\), `,
      String.raw`has been successfully paid using your HDFC Bank Credit Card ending (?<card>\d{4})\. `,
      String.raw`Transaction Details: Amount: INR (?<amount>[\d,.]{1,20}) Date: (?<day>\d{2})/(?<month>\d{2})/(?<year>\d{4}) Mandate ID: (?<instruction>\w{1,40}) `,
      String.raw`To manage your e-Mandates, please visit: [^©]{0,400}? Thank you for banking with us\. Warm regards, HDFC Bank`,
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
    reference: null,
    instruction: g.instruction!,
  }),
  fixtures: [
    { from: 'HDFC Bank InstaAlerts <alerts@hdfcbank.bank.in>', subject: SUBJECT, text: alert('7302', 'CLOUDHOST SERVICES', '4821.37', '03/12/2026'), fields: fields('7302', 'CLOUDHOST SERVICES', 482_137, '2026-12-03') },
    { from: 'alerts@hdfcbank.net', subject: SUBJECT, text: alert('4410', 'SAMPLE MOBILE POSTPAID', '1,299.00', '28/11/2026'), fields: fields('4410', 'SAMPLE MOBILE POSTPAID', 129_900, '2026-11-28') },
  ],
  mustNotRead: [
    {
      from: 'alerts@hdfcbank.bank.in',
      subject: 'Your e-mandates this month',
      text: `Dear Customer, here are your e-mandate payments. ${alert('7302', 'CLOUDHOST SERVICES', '4821.37', '03/12/2026')} Manage them online.`,
    },
  ],
}
