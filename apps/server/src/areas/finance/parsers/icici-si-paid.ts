import type { Rule } from '../../../core/core.ts'
import { dated, minorUnits, type AlertFields } from './alert.ts'
import { ICICI, inIciciNoticeLayout } from './banks.ts'

// The real wording, seen 2026-12-06; every amount, merchant, standing instruction id, date and card here is made up.
const alert = (id: string, amount: string, merchant: string, date: string) =>
  inIciciNoticeLayout(
    `We have successfully processed your payment of INR ${amount} towards ${merchant}, with Standing Instruction Qw3rTy7UiO, on ${date}, through your ICICI Bank Credit Card ${id}. [Click here](https://example.invalid/si) to manage your Standing Instructions.`,
  )

const SUBJECT = 'Transaction Success notification for Standing Instruction on your ICICI Bank Credit Card'

const fields = (id: string, amountMinor: number, description: string, date: string): AlertFields => ({
  institution: 'ICICI Bank',
  identifier: { type: 'card', value: id },
  accountKind: 'credit_card',
  direction: 'debit',
  amountMinor,
  currency: 'INR',
  date,
  description,
  reference: null,
  instruction: 'Qw3rTy7UiO',
})

/**
 * ICICI Bank: a payment made from a credit card by standing instruction. The instruction's id names every payment made
 * under it, not this one, so it is no reference (TXN-10).
 */
export const iciciSiPaid: Rule<AlertFields> = {
  id: 'icici.si-paid',
  kind: 'finance.alert.icici.si-paid',
  from: ICICI,
  pattern: new RegExp(
    [
      String.raw`^We have successfully processed your payment of INR (?<amount>[\d,.]{1,20}) towards (?<description>[^©]{1,100}?), `,
      String.raw`with Standing Instruction (?<instruction>\w{1,40}), on (?<day>\d{2})/(?<month>\d{2})/(?<year>\d{4}), through your ICICI Bank Credit Card (?<card>\d{4})\. `,
      String.raw`Click here to manage your Standing Instructions\. Sincerely, Team ICICI Bank$`,
    ].join(''),
  ),
  fields: (g) => ({
    institution: 'ICICI Bank',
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
    { from: 'ICICI Bank <cards@icici.bank.in>', subject: SUBJECT, text: alert('5521', '274.55', 'Shopmart', '29/11/2026'), fields: fields('5521', 27_455, 'Shopmart', '2026-11-29') },
    // A merchant with a comma in its name.
    { from: 'cards@icicibank.com', subject: SUBJECT, text: alert('6632', '1,499.00', 'Sample Music, Inc', '02/12/2026'), fields: fields('6632', 149_900, 'Sample Music, Inc', '2026-12-02') },
  ],
  mustNotRead: [
    {
      from: 'cards@icici.bank.in',
      subject: 'Your Standing Instructions',
      text: `Dear Customer, a recent notice: ${alert('5521', '274.55', 'Shopmart', '29/11/2026')} Thank you.`,
    },
  ],
}
