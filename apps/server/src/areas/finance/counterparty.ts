/**
 * Who a Transaction's money went to or came from, as Finance compares it: the other side's name as the alert wrote it,
 * without case or extra spaces. Null when the alert names nobody.
 * Transfers use it to match the name an alert writes against an Account's identifiers or Owner; refunds compare Payees (CAT-1).
 */
export const counterpartyOf = (description: string | null) => description?.replace(/\s+/g, ' ').trim().toUpperCase() || null
