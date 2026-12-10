/**
 * Who a Transaction's money went to or came from, as Finance compares it: the other side's name as the alert wrote it,
 * without case or extra spaces. Null when the alert names nobody.
 * shortcut: Payees arrive with #50; then refunds compare the Payee instead, and Transfers keep this for a name an alert writes.
 */
export const counterpartyOf = (description: string | null) => description?.replace(/\s+/g, ' ').trim().toUpperCase() || null
