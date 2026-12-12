import { settled } from '../../core/core.ts'
import type { Writer } from '../../core/visibility/visibility.ts'
import { PAYS_NONE, payableCycles, settleCycle } from './bills.ts'
import { categoriesOf, categoryName } from './catalogue.ts'
import { absorb, candidates, categorised, classify, disagree, join, link, made, memberSet, place, reviewKinds, type Readable } from './merging.ts'
import { corrected, refusal, setByMember } from './payees.ts'
import type { AlertFields } from './parsers/alert.ts'
import { rememberPartial } from './proposed.ts'
import { askedAbout, dayOf, questionsOf, summaryOf } from './questions.ts'
import { purchasesFor, refunds } from './refunds.ts'
import type { Tables } from './schema/tables.ts'
import { alwaysSays, rowDecided, siblingsTaken, uncovered } from './statements/reading.ts'
import { STATEMENT_PRIVATE, STATEMENT_UNREAD } from './statements/statements.ts'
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
export async function reviewView(write: Writer<Tables>, id: string, today: string) {
  const about = (await gapOf(write, id)) ?? (await heldOf(write, id))
  if (about) return about
  const item = await itemOf(write, id)
  if (!item) return undefined
  const { kind, fields, readable } = item
  const accounts = kind === 'finance.no-account' || kind === 'finance.two-accounts' ? await eligible(write, item.person_id, fields).execute() : []
  const found = kind === 'finance.duplicate' && readable && item.account_id ? (await candidates(write, item.account_id, readable.fields, [...(item.behind ? [item.behind] : []), ...(await siblingsTaken(write, item.capture_id))])).all : []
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
  // CAT-13: a date's questions are listed by date and count; they are read when the item is opened (`questionsView`).
  const day = kind === 'finance.payee-question' ? await dayOf(write, item.id) : undefined
  const asked = day === undefined ? undefined : await summaryOf(write, today, day)
  return {
    id: item.id,
    kind,
    fields,
    ...(suggested && { transaction: suggested, categories: await categoriesOf(write) }),
    ...asked,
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
 * TXN-24: an Account whose balance does not add up: the statement's closing balance, what the Transactions make it, the gap,
 * and the days no statement covers. Only read, then dismissed.
 */
async function gapOf(write: Writer<Tables>, id: string) {
  const item = await write
    .selectFrom('review_item')
    .innerJoin('statement', 'statement.capture_id', 'review_item.capture_id')
    .innerJoin('capture', 'capture.id', 'review_item.capture_id')
    .leftJoin('document', 'document.id', 'capture.document_id')
    .innerJoin('account', 'account.id', 'statement.account_id')
    .select(['review_item.id', 'review_item.kind', 'document.name as document_name', 'statement.from_date', 'statement.to_date', 'statement.closing_minor', 'statement.gap_minor', 'account.id as account_id', 'account.name as account_name', 'account.currency'])
    .where('review_item.id', '=', id)
    .where('review_item.kind', '=', 'finance.balance-gap')
    .executeTakeFirst()
  if (!item || item.gap_minor === null) return undefined
  const statement = { accountId: item.account_id, accountName: item.account_name, from: item.from_date, to: item.to_date, closingMinor: item.closing_minor, expectedMinor: item.closing_minor - item.gap_minor, gapMinor: item.gap_minor, currency: item.currency, uncovered: await uncovered(write, item.account_id, item.from_date, item.to_date) }
  return { id: item.id, kind: item.kind, fields: null, document: item.document_name === null ? null : { name: item.document_name }, reason: null, statement, accounts: [], cycles: [], candidates: [] }
}

/**
 * The words the statements job's items show its Owner (#56's kinds): why a statement could not be read, in its reader's words
 * naming the page and the check (review finding 10); and for a Private one held back, the Account it is for, which they see,
 * so they may place it there always (TXN-25).
 */
async function heldOf(write: Writer<Tables>, id: string) {
  const item = await write
    .selectFrom('review_item')
    .innerJoin('capture', 'capture.id', 'review_item.capture_id')
    .leftJoin('document', 'document.id', 'capture.document_id')
    .select(['review_item.id', 'review_item.kind', 'capture.fields', 'capture.source', 'document.name as document_name'])
    .where('review_item.id', '=', id)
    .where('review_item.kind', 'in', [STATEMENT_UNREAD, STATEMENT_PRIVATE])
    .executeTakeFirst()
  if (!item) return undefined
  const saved: unknown = item.fields ? JSON.parse(item.fields) : null
  const note = (key: string) => {
    const value: unknown = typeof saved === 'object' && saved !== null ? Reflect.get(saved, key) : null
    return typeof value === 'string' ? value : null
  }
  const account = note('account') ? await write.selectFrom('account').select(['id', 'name']).where('id', '=', note('account')!).executeTakeFirst() : undefined
  return { id: item.id, kind: item.kind, source: item.source, fields: null, document: item.document_name === null ? null : { name: item.document_name }, reason: note('unread'), account: account ?? null, always: note('reader') ? alwaysSays(note('reader')!) : null, accounts: [], cycles: [], candidates: [] }
}

/** CAT-13: an opened question item: each person paid that date, their payments and the likeliest Categories; and the list. */
export async function questionsView(write: Writer<Tables>, id: string, today: string) {
  const day = await dayOf(write, id)
  if (day === undefined) return undefined
  return { questions: await questionsOf(write, today, day), categories: await categoriesOf(write) }
}

/**
 * A Member's decision (APP-14): the Account an alert is about (TXN-8, TXN-9); or the Transaction a suspected duplicate is,
 * null for a payment of its own (TXN-12); or the Category a large Transaction is, perhaps always for its Payee (CAT-10, CAT-9);
 * or the Cycle a payment paid, null for none (CAT-24); or what the payments to a person it was shown were for, perhaps always (CAT-14).
 */
export type Decision = { accountId: string } | { transactionId: string | null } | { categoryId: string; always?: boolean; payeeId?: undefined } | { payeeId: string; paymentIds: string[]; categoryId: string; always?: boolean } | { cycleId: string | null }

type Outcome = { refused: 400 | 403 | 404 | 409; error: string } | { ok: 'merged' | 'review' }

/** Carries out a Member's decision on a Finance Review item. Choosing an Account may raise a new item, for a suspected duplicate there. */
export async function decide(write: Writer<Tables>, id: string, decision: Decision, linker: Linker, today: string): Promise<Outcome> {
  if (await gapOf(write, id)) return { refused: 400, error: 'This item only tells you something: dismiss it once you have looked.' }
  const item = await itemOf(write, id)
  if (!item) return { refused: 404, error: 'There is no Review item of yours with that id.' }
  const { readable } = item
  if (!readable) return { refused: 400, error: "This alert's amount or date could not be read, so it can only be dismissed." }
  if (item.kind === 'finance.transfer') return decideTransfer(write, item, decision, linker)
  if (item.kind === 'finance.refund') return decideRefund(write, item, decision)
  if (item.kind === 'finance.category') return decideCategory(write, item, decision)
  if (item.kind === 'finance.bill-payment') return decideCycle(write, item, decision)
  if (item.kind === 'finance.payee-question') return decideQuestion(write, item, decision, today)
  if ('cycleId' in decision) return { refused: 400, error: 'Only a payment that could pay several Cycles is decided with cycleId.' }
  if ('categoryId' in decision) return { refused: 400, error: 'Only a suggested Category, or what a payment was for, is decided with categoryId.' }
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
  const { all } = await candidates(write, account.id, readable.fields, [...(item.behind ? [item.behind] : []), ...(await siblingsTaken(write, item.capture_id))])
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
  // A statement row placed: its statement's balance is checked once none of its rows waits (TXN-24).
  if (readable.fields.statement) await rowDecided(write, readable.id)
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
  await setByMember(write, [item.behind], decision.categoryId)
  // Answers this item too.
  await corrected(write, [item.behind], decision.always === true ? decision.categoryId : undefined)
  return { ok: 'merged' }
}

/**
 * CAT-14: the Spender says what the payments to one person they were shown were for: just these, or always for this person,
 * which sets their Payee's rule. Exactly those payments are answered, and only while each is still asked about in this item
 * (review finding 3): one merged away, set by a Member or newly ruled is refused, and nothing changes. The answer is a
 * Member's Category (TXN-14), as `PATCH /transactions` sets one; the rule and its catch-up are worked out once.
 */
async function decideQuestion(write: Writer<Tables>, item: { id: string }, decision: Decision, today: string): Promise<Outcome> {
  if (!('paymentIds' in decision)) return { refused: 400, error: 'Say who it is about, as payeeId, the payments you were shown, as paymentIds, and what they were for, as categoryId.' }
  const day = await dayOf(write, item.id)
  const asked = day === undefined ? undefined : await askedAbout(write, today, day, decision.payeeId)
  if (!asked || decision.paymentIds.some((id) => !asked.includes(id))) return { refused: 409, error: 'Those payments are no longer all asked about. Look at them again.' }
  const refused = await refusal(write, decision.paymentIds[0]!, { categoryId: decision.categoryId })
  if (refused) return { refused: 400, error: refused }
  await setByMember(write, decision.paymentIds, decision.categoryId)
  await corrected(write, decision.paymentIds, decision.always === true ? decision.categoryId : undefined)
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
