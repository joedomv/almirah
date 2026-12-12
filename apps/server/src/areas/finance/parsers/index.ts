import type { Rule } from '../../../core/core.ts'
import type { AlertFields } from './alert.ts'
import { hdfcCardDebit } from './hdfc-card-debit.ts'
import { hdfcCardNoOtp } from './hdfc-card-no-otp.ts'
import { hdfcEmandatePaid } from './hdfc-emandate-paid.ts'
import { hdfcNachDebit } from './hdfc-nach-debit.ts'
import { hdfcUpiDebit } from './hdfc-upi-debit.ts'
import { iciciAccountCredit } from './icici-account-credit.ts'
import { iciciCardDebit } from './icici-card-debit.ts'
import { iciciCardPayment } from './icici-card-payment.ts'
import { iciciFastag } from './icici-fastag.ts'
import { iciciRtgsPayment } from './icici-rtgs-payment.ts'
import { iciciSiPaid } from './icici-si-paid.ts'
import { iciciSiUpcoming } from './icici-si-upcoming.ts'
import { idfcAccountCredit } from './idfc-account-credit.ts'
import { idfcBeneficiaryPaid } from './idfc-beneficiary-paid.ts'
import type { UsStockRule } from './indmoney.ts'
import { indmoneyUsBuy } from './indmoney-us-buy.ts'
import { indmoneyUsDeposit } from './indmoney-us-deposit.ts'
import { indmoneyUsDividends } from './indmoney-us-dividends.ts'
import { indmoneyUsSip } from './indmoney-us-sip.ts'

/** Finance's parsing rules (ADR 0013). A new rule is a file beside this one, with its fixtures, listed here. */
export const rules: readonly Rule<AlertFields>[] = [hdfcUpiDebit, hdfcCardDebit, hdfcEmandatePaid, hdfcCardNoOtp, hdfcNachDebit, iciciCardDebit, iciciSiPaid, iciciSiUpcoming, iciciFastag, iciciCardPayment, iciciAccountCredit, iciciRtgsPayment, idfcAccountCredit, idfcBeneficiaryPaid]

/** INDmoney's US stock emails (HLD-7): their own fields, routed to investment Transactions rather than an Account's. */
export const usStockRules: readonly UsStockRule[] = [indmoneyUsBuy, indmoneyUsSip, indmoneyUsDeposit, indmoneyUsDividends]
