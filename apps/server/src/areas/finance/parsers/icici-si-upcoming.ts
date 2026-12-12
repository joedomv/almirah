import type { Rule } from '../../../core/core.ts'
import { dated, minorUnits, type AlertFields } from './alert.ts'
import { ICICI, inIciciNoticeLayout } from './banks.ts'

// The real wording, seen 2026-12-06; every amount, merchant, standing instruction id, date and card here is made up.
const alert = (id: string, amount: string, merchant: string, date: string) =>
  inIciciNoticeLayout(
    `Your payment of INR ${amount} towards ${merchant} through Standing Instruction Qw3rTy7UiO is due on ${date} and will be debited from your ICICI Bank Credit Card ${id}. [Click here](https://example.invalid/si) to cancel this Debit or your Standing Instruction.`,
  )

const SUBJECT = 'Upcoming payment notification: Standing Instructions on your ICICI Bank Credit Card'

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
 * ICICI Bank: a standing instruction's payment that is due, not yet made. Its kind is an upcoming one: a Capture that waits
 * for its Bill (#52) and never makes a Transaction (CAP-19). `date` is the day it is due.
 */
export const iciciSiUpcoming: Rule<AlertFields> = {
  id: 'icici.si-upcoming',
  kind: 'finance.upcoming.icici.si',
  from: ICICI,
  pattern: new RegExp(
    [
      String.raw`^Your payment of INR (?<amount>[\d,.]{1,20}) towards (?<description>[^©]{1,100}?) through Standing Instruction (?<instruction>\w{1,40}) `,
      String.raw`is due on (?<day>\d{2})/(?<month>\d{2})/(?<year>\d{4}) and will be debited from your ICICI Bank Credit Card (?<card>\d{4})\. `,
      String.raw`Click here to cancel this Debit or your Standing Instruction\. Sincerely, Team ICICI Bank$`,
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
    { from: 'cards@icicibank.com', subject: SUBJECT, text: alert('6632', '1,499.00', 'Sample Music', '02/12/2026'), fields: fields('6632', 149_900, 'Sample Music', '2026-12-02') },
  ],
  mustNotRead: [
    {
      from: 'cards@icici.bank.in',
      subject: 'Your Standing Instructions',
      text: `Dear Customer, coming up: ${alert('5521', '274.55', 'Shopmart', '29/11/2026')} Thank you.`,
    },
  ],
}
