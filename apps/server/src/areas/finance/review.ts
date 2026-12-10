import { settled } from '../../core/core.ts'
import type { Writer } from '../../core/visibility/visibility.ts'
import { PAYS_NONE, payableCycles, settleCycle } from './bills.ts'
import { categoriesOf, categoryName } from './catalogue.ts'
import { absorb, candidates, categorised, classify, disagree, join, link, made, memberSet, place, reviewKinds, type Readable } from './merging.ts'
import { corrected, refusal } from './payees.ts'
import type { AlertFields } from './parsers/alert.ts'
import { rememberPartial } from './proposed.ts'
import { answeredFor, questioned, questionsOf } from './questions.ts'
import { purchasesFor, refunds } from './refunds.ts'
import type { Tables } from './schema/tables.ts'
import { intoAccounts, linkByMember, otherSides, ruledOut, sideOf, type Linker } from './transfers.ts'

// Finance's Review items (APP-14): the view a Member decides one from, and their decision.

/**
 * The Accounts a Review decision may put an alert in: those its institution and identifier name among the inbox's Member's
 * own and the Almirah's, confirmed (TXN-8); with a partial identifier, any of those at its institution (TXN-3); with no
 * identifier, any of those (TXN-9).
 */
const eligible = (write: Writer<Tables>, personId: string | null, fields: AlertFields) => {
  const { identifier } = fields
  return write
    .selectFrom('account')
    .select(['account.id', 'account.name', 'account.owner_id'])
    .where('account.proposed_for', 'is', null)
    .where((eb) => eb.or([eb('account.owner_id', '=', personId), eb('account.owner_id', 'is', null)]))
    .$if(identifier !== null, (query) => query.where('account.institution', '=', fields.institution))
    .$if(identifier !== null && !identifier.partial, (query) =>
      query.where('account.id', 'in', write.selectFrom('account_identifier').select('account_id').where('type', '=', identifier!.type).where('value', '=', identifier!.value)),
    )
    .orderBy('account.id')
}

/**
 * A Finance Review item the Viewer may decide, with its Capture's fields, the Account a suspected duplicate is about, and
 * the Transaction its Capture is behind, if any. Undefined when the Viewer has no such item.
 */
async function itemOf(write: Writer<Tables>, id: string) {
  const item = await write
    .selectFrom('review_item')
    .innerJoin('capture', 'capture.id', 'review_item.capture_id')
    .leftJoin('capture_account', 'capture_account.capture_id', 'capture.id')
    .leftJoin('transaction_capture', 'transaction_capture.capture_id', 'capture.id')
    .select(['review_item.id', 'review_item.capture_id', 'review_item.kind', 'capture.fields', 'capture.person_id', 'capture_account.id as about', 'capture_account.account_id', 'transaction_capture.transaction_id as behind'])
    .where('review_item.id', '=', id)
    .executeTakeFirst()
  const kind = reviewKinds.find((known) => known === item?.kind)
  if (!item || !kind || item.fields === null) return undefined
  const fields: AlertFields = JSON.parse(item.fields)
  const { amountMinor, date } = fields
  // A Capture that can become a Transaction: every kind but `finance.unreadable`.
  const readable: Readable | undefined = amountMinor === null || date === null ? undefined : { id: item.capture_id, personId: item.person_id, fields: { ...fields, amountMinor, date } }
  return { ...item, kind, fields, readable }
}

/** The Account a suspected duplicate is about, as the Viewer sees it. */
const accountOf = (write: Writer<Tables>, id: string | null) => write.selectFrom('account').select(['id', 'owner_id']).where('id', '=', id ?? '').executeTakeFirst()

/**
 * What a Member is shown to decide an item (APP-14): the alert as read; the Accounts it may go to (TXN-8, TXN-9); and, for
 * a suspected duplicate, the Transactions on its Account it may be (TXN-12).
 */
export async function reviewView(write: Writer<Tables>, id: string) {
  const item = await itemOf(write, id)
  if (!item) return undefined
  const { kind, fields, readable } = item
  const accounts = kind === 'finance.no-account' || kind === 'finance.two-accounts' ? await eligible(write, item.person_id, fields).execute() : []
  const found = kind === 'finance.duplicate' && readable && item.account_id ? (await candidates(write, item.account_id, readable.fields, item.behind ? [item.behind] : [])).all : []
  const side = kind === 'finance.transfer' && item.behind ? await sideOf(write, item.behind) : undefined
  const credit = kind === 'finance.refund' && item.behind ? await creditOf(write, item.behind) : undefined
  const purchases = credit ? await purchasesFor(write, credit) : []
  const otherSidesOf = side ? await otherSides(write, side) : []
  // TXN-19: the Accounts its counterparty says it may have gone into.
  const into = side ? await intoAccounts(write, side) : []
  // CAT-10: the Transaction whose Category was suggested, and the list to choose from.
  const suggested = kind === 'finance.category' && item.behind ? await suggestedOf(write, item.behind) : undefined
  // CAT-24: the Cycles its payment could have paid.
  const cycles = kind === 'finance.bill-payment' && item.behind ? await payableCycles(write, item.behind) : []
  // CAT-13: what the people paid that day were paid for.
  const questions = kind === 'finance.payee-question' ? await questionsOf(write, item.capture_id) : undefined
  return {
    id: item.id,
    kind,
    fields,
    ...(suggested && { transaction: suggested, categories: await categoriesOf(write) }),
    ...(questions && { questions, categories: await categoriesOf(write) }),
    accounts: [...accounts, ...into].map(({ id, name }) => ({ id, name })),
    cycles,
    candidates: [
      ...found.map((t) => ({ id: t.id, accountId: t.account_id, date: t.on_date, amountMinor: t.amount_minor, currency: t.currency, direction: t.direction, description: t.description, accountName: null })),
      ...otherSidesOf.map((t) => ({ id: t.id, accountId: t.account_id, date: t.on_date, amountMinor: t.amount_minor, currency: t.currency, direction: t.direction, description: t.description, accountName: t.account_name })),
      ...purchases.map((t) => ({ id: t.id, accountId: t.account_id, date: t.on_date, amountMinor: t.amount_minor, currency: t.currency, direction: t.direction, description: t.description, accountName: null })),
    ],
  }
}

/**
 * A Member's decision (APP-14): the Account an alert is about (TXN-8, TXN-9); or the Transaction a suspected duplicate is,
 * null for a payment of its own (TXN-12); or the Category a large Transaction is, perhaps always for its Payee (CAT-10, CAT-9);
 * or the Cycle a payment paid, null for none (CAT-24); or what the payments to a person were for, perhaps always (CAT-14).
 */
export type Decision = { accountId: string } | { transactionId: string | null } | { categoryId: string; always?: boolean; payeeId?: string } | { cycleId: string | null }

type Outcome = { refused: 400 | 403 | 404 | 409; error: string } | { ok: 'merged' | 'review' }

/** Carries out a Member's decision on a Finance Review item. Choosing an Account may raise a new item, for a suspected duplicate there. */
export async function decide(write: Writer<Tables>, id: string, decision: Decision, linker: Linker): Promise<Outcome> {
  const item = await itemOf(write, id)
  if (!item) return { refused: 404, error: 'There is no Review item of yours with that id.' }
  const { readable } = item
  if (!readable) return { refused: 400, error: "This alert's amount or date could not be read, so it can only be dismissed." }
  if (item.kind === 'finance.transfer') return decideTransfer(write, item, decision, linker)
  if (item.kind === 'finance.refund') return decideRefund(write, item, decision)
  if (item.kind === 'finance.category') return decideCategory(write, item, decision)
  if (item.kind === 'finance.bill-payment') return decideCycle(write, item, decision)
  if (item.kind === 'finance.payee-question') return decideQuestion(write, item, decision)
  if ('cycleId' in decision) return { refused: 400, error: 'Only a payment that could pay several Cycles is decided with cycleId.' }
  if ('categoryId' in decision) return { refused: 400, error: 'Only a suggested Category is decided with categoryId.' }
  if (item.kind !== 'finance.duplicate') {
    if (!('accountId' in decision)) return { refused: 400, error: 'Say which Account it is about, as accountId.' }
    const account = await eligible(write, item.person_id, item.fields).where('account.id', '=', decision.accountId).executeTakeFirst()
    if (!account) return { refused: 400, error: 'That is not an Account this alert can go to.' }
    await rememberPartial(write, account.id, item.fields)
    const status = await place(write, readable, account)
    await settled(write, item, status)
    return { ok: status }
  }
  if (!('transactionId' in decision)) return { refused: 400, error: 'Say which Transaction it is, as transactionId, or null for a payment of its own.' }
  const account = await accountOf(write, item.account_id)
  if (!account || !item.about) return { refused: 404, error: 'There is no Review item of yours with that id.' }
  const { transactionId } = decision
  const { all } = await candidates(write, account.id, readable.fields, item.behind ? [item.behind] : [])
  const chosen = all.find((t) => t.id === transactionId)
  if (transactionId !== null && !chosen) return { refused: 400, error: 'That Transaction is not one this alert could be.' }
  let status: 'merged' | 'review' = 'merged'
  if (item.behind) {
    // Its Capture is behind a Transaction already, one moved in from a proposed Account (TXN-8): that Transaction is the one
    // payment with the chosen one, or stays a payment of its own.
    const behind = await write.selectFrom('transaction').select(['id', 'reference', 'spender_id', 'notes', 'refund_of', 'payee_id', 'category_id', 'member_set']).where('id', '=', item.behind).executeTakeFirstOrThrow()
    if (chosen && disagree(behind, chosen)) return { refused: 400, error: 'A Member set the Spender, notes, Payee, Category or the purchase it refunds differently on the two: make them agree first.' }
    if (chosen) await absorb(write, behind, chosen)
    else status = await classify(write, behind.id)
  } else if (chosen) status = await join(write, readable, account, chosen.id)
  else {
    // A payment of its own is a new Transaction, classified as any is: a Transfer or a refund, or Review (TXN-18, TXN-22).
    const own = await made(write, readable, account)
    await link(write, readable.id, own)
    status = await classify(write, own, readable)
  }
  await write.delete('capture_account', item.about)
  // The Capture keeps the status its new placement gave it: 'review' when a new item now waits for it.
  await settled(write, item, status)
  return { ok: status }
}

/**
 * TXN-18, TXN-20: "Is this a Transfer?" The Member says which Transaction is the other side of the one an item's Capture is
 * behind, or for a debit its counterparty recognises which Account it went into (TXN-19); or that it is no Transfer with any
 * of them (null). Either way it is the Member's say (TXN-14). What their answer frees (a pair the rule had made, the
 * candidates they ruled out) is classified again.
 */
async function decideTransfer(write: Writer<Tables>, item: { id: string; capture_id: string; behind: string | null }, decision: Decision, linker: Linker): Promise<Outcome> {
  const side = item.behind ? await sideOf(write, item.behind) : undefined
  if (!side) return { refused: 404, error: 'There is no Review item of yours with that id.' }
  if ('categoryId' in decision || 'cycleId' in decision) return { refused: 400, error: 'Say which Transaction is its other side, or which Account it went into.' }
  let freed: string[]
  if ('accountId' in decision) {
    if (!(await intoAccounts(write, side)).some((account) => account.id === decision.accountId)) return { refused: 400, error: 'That is not an Account this payment could have gone into.' }
    const linked = await linkByMember(write, linker, side.id, { accountId: decision.accountId })
    if ('refused' in linked) return linked
    freed = linked.freed
  } else if (decision.transactionId !== null) {
    const chosen = (await otherSides(write, side)).find((t) => t.id === decision.transactionId)
    if (!chosen) return { refused: 400, error: 'That Transaction is not one that could be its other side.' }
    const [debit, credit] = side.direction === 'debit' ? [side, chosen] : [chosen, side]
    const linked = await linkByMember(write, linker, debit.id, { creditId: credit.id })
    if ('refused' in linked) return linked
    freed = linked.freed
  } else freed = await ruledOut(write, side.id)
  await settled(write, item, 'merged')
  for (const id of freed) await classify(write, id)
  // A Transfer has no Category; one it is not gets its Category now (CAT-6, acceptance 11).
  await categorised(write, side.id)
  return { ok: 'merged' }
}

/** The credit an item's Capture is behind, as refunds need it. */
const creditOf = (write: Writer<Tables>, id: string) => write.selectFrom('transaction').select(['id', 'account_id', 'on_date', 'payee_id']).where('id', '=', id).where('direction', '=', 'credit').executeTakeFirst()

/** TXN-22: the Member says which purchase a credit refunds, or that it refunds none (null). */
async function decideRefund(write: Writer<Tables>, item: { id: string; capture_id: string; behind: string | null }, decision: Decision): Promise<Outcome> {
  if (!('transactionId' in decision)) return { refused: 400, error: 'Say which purchase it refunds, as transactionId, or null when it refunds none.' }
  const credit = item.behind ? await creditOf(write, item.behind) : undefined
  if (!credit) return { refused: 404, error: 'There is no Review item of yours with that id.' }
  if (decision.transactionId !== null && !(await purchasesFor(write, credit)).some((t) => t.id === decision.transactionId)) return { refused: 400, error: 'That is not a purchase this credit could refund.' }
  await refunds(write, credit.id, decision.transactionId)
  // A refund takes its purchase's Category (TXN-22).
  await categorised(write, credit.id)
  await settled(write, item, 'merged')
  return { ok: 'merged' }
}

/** CAT-10: a large Transaction with a suggested Category, as its Review item shows it. */
async function suggestedOf(write: Writer<Tables>, id: string) {
  const t = await write
    .selectFrom('transaction')
    .leftJoin('payee', 'payee.id', 'transaction.payee_id')
    .leftJoin('category', 'category.id', 'transaction.category_id')
    .leftJoin('category as grp', 'grp.id', 'category.parent_id')
    .select(['transaction.id', 'transaction.on_date', 'transaction.amount_minor', 'transaction.currency', 'transaction.description', 'transaction.category_id', 'transaction.category_suggested', 'payee.name as payee_name', 'category.name as category_name', 'grp.name as group_name'])
    .where('transaction.id', '=', id)
    .executeTakeFirst()
  if (!t) return undefined
  return {
    id: t.id,
    date: t.on_date,
    amountMinor: t.amount_minor,
    currency: t.currency,
    description: t.description,
    payee: t.payee_name,
    category: t.category_id && t.category_name ? { id: t.category_id, name: categoryName(t.group_name, t.category_name), suggested: t.category_suggested === 1 } : null,
  }
}

/** CAT-10: the Member says which Category it is (the suggestion, or another), perhaps always for its Payee (CAT-9). */
async function decideCategory(write: Writer<Tables>, item: { id: string; capture_id: string; behind: string | null }, decision: Decision): Promise<Outcome> {
  if (!('categoryId' in decision)) return { refused: 400, error: 'Say which Category it is, as categoryId.' }
  if (!item.behind) return { refused: 404, error: 'There is no Review item of yours with that id.' }
  const refused = await refusal(write, item.behind, decision)
  if (refused) return { refused: 400, error: refused }
  const set = new Set([...(await memberSet(write, item.behind)), 'category_id'])
  await write.update('transaction', item.behind, { category_id: decision.categoryId, category_suggested: 0, member_set: JSON.stringify([...set]) })
  // Answers this item too.
  await corrected(write, item.behind, decision.always === true)
  return { ok: 'merged' }
}

/**
 * CAT-14: the Spender says what one person's payments were for: just these payments, or always for this person, which sets
 * their Payee's rule. Either is a Member's edit of the Transactions (TXN-14), as `PATCH /transactions` makes it. An answer to
 * a question that is no longer open (a Member set the Category, a rule came, the payment was merged away) changes nothing.
 */
async function decideQuestion(write: Writer<Tables>, item: { capture_id: string }, decision: Decision): Promise<Outcome> {
  if (!('categoryId' in decision) || decision.payeeId === undefined) return { refused: 400, error: 'Say who it is about, as payeeId, and what it was for, as categoryId.' }
  const payments = await answeredFor(write, item.capture_id, decision.payeeId)
  if (!payments) {
    // It no longer asks that: what it still asks, if anything, is worked out again.
    await questioned(write)
    return { refused: 409, error: 'That was already answered, or is no longer asked.' }
  }
  const refused = await refusal(write, payments[0]!, { categoryId: decision.categoryId })
  if (refused) return { refused: 400, error: refused }
  for (const id of payments) {
    const set = new Set([...(await memberSet(write, id)), 'category_id'])
    await write.update('transaction', id, { category_id: decision.categoryId, category_suggested: 0, member_set: JSON.stringify([...set]) })
    await corrected(write, id, decision.always === true)
  }
  return { ok: 'merged' }
}

/** CAT-24, CAT-26: the Member says which of the Cycles a payment could pay it paid, or none (null). Their answer is never changed by code. */
async function decideCycle(write: Writer<Tables>, item: { id: string; capture_id: string; behind: string | null }, decision: Decision): Promise<Outcome> {
  if (!('cycleId' in decision)) return { refused: 400, error: 'Say which Cycle it paid, as cycleId, or null when it paid none.' }
  if (!item.behind) return { refused: 404, error: 'There is no Review item of yours with that id.' }
  if (decision.cycleId !== null) {
    if (!(await payableCycles(write, item.behind)).some((cycle) => cycle.id === decision.cycleId)) return { refused: 400, error: 'That is not a Cycle this payment could pay.' }
    await settleCycle(write, decision.cycleId, 'paid', item.behind)
  } else {
    // Kept on the Transaction, so matching it again asks nothing and pays nothing (review finding 8).
    const set = new Set([...(await memberSet(write, item.behind)), PAYS_NONE])
    await write.update('transaction', item.behind, { member_set: JSON.stringify([...set]) })
  }
  await settled(write, item, 'merged')
  return { ok: 'merged' }
}
