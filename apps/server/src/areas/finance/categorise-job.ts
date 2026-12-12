import { answerOf, holdsSecret, masked, type ModelRun } from '../../core/core.ts'
import { Refused, type Writer } from '../../core/visibility/visibility.ts'
import { categoriesOf } from './catalogue.ts'
import { categorise, named, onSide } from './categorising.ts'
import { categorised } from './merging.ts'
import { questioned } from './questions.ts'
import type { Tables } from './schema/tables.ts'

// The Categorise job (CAT-2, CAT-7, CAT-8; ADR 0014): what code can settle, then the model step, hourly.

const SYSTEM = [
  'You name the other party of a payment from an Indian bank account or card, given only the raw name the bank wrote.',
  'Answer with one JSON object and nothing else: {"payee": the business as people call it, in plain words, "category": the one category from the list that fits, written exactly as listed, or null when none clearly does}.',
].join(' ')

/** A Payee name a model may give: letters, digits and plain punctuation, one line, at most 60 characters. */
const PAYEE_NAME = /^[\p{L}\p{N}][\p{L}\p{N} &.'()+/-]{0,59}$/u
const PAGE = 20
/** Transactions with no Payee named by code each run, per Member: an upgrade's backlog goes a page an hour (review finding 12). */
const CATCH_UP = 200

/**
 * One run, as one Member (`core.modelJob`). Code first, whatever the model does (review finding 10): Transactions with no
 * Payee are named and categorised (review finding 12), and those whose Category lags their Payee's rule or suggestion are
 * categorised again (CAT-9). Then each raw name waiting for the model is claimed and sent, masked and without numbers, to a
 * model it may go to (`waiting`); nothing about the Transaction, the Account or the Member goes. The reply is untrusted
 * (`answered`). When the model cannot be asked, `ask` throws and the rest waits for the next run.
 */
export const categoriseRun = (today: () => string) => async ({ scoped, names, localOnly, ask }: ModelRun<Tables>) => {
  for (const { id } of await nameless(scoped)) {
    await scoped.transaction(async (write) => {
      await named(write, id)
      await categorised(write, id)
    })
  }
  for (const { id } of await lagging(scoped)) await scoped.transaction((write) => categorised(write, id))
  // CAT-13: the Member's own questions, once, for what other Members changed or saw first since their last write (no model).
  await scoped.transaction((write) => questioned(write, today()))
  const categories = (await categoriesOf(scoped)).filter((category) => category.parentId !== null)
  for (let page = await waiting(scoped, localOnly); page.length; page = await waiting(scoped, localOnly)) {
    for (const alias of page) {
      // A name holding a code or a sign-in link goes only to a local model (review finding 2, as #45's mail does).
      if (!localOnly && holdsSecret(alias.raw)) {
        await scoped.update('payee_alias', alias.id, { waiting: 'local' })
        continue
      }
      // Claimed before the call (review finding 7): off the queue, and back on only if no model answered.
      await scoped.update('payee_alias', alias.id, { waiting: null })
      let reply: Awaited<ReturnType<typeof ask>>
      try {
        // A name admitted because the job was local-only stays local, whatever the setting is when it is sent.
        reply = await ask(SYSTEM, `Categories:\n${categories.map((category) => category.name).join('\n')}\n\nRaw name: ${masked(withoutNumbers(alias.raw), names)}`, alias.waiting === 'local' || holdsSecret(alias.raw))
      } catch (e) {
        await scoped.update('payee_alias', alias.id, { waiting: alias.waiting })
        throw e
      }
      const answer = reply.complete ? answerOf(reply.text, ['payee', 'category']) : undefined
      if (answer) await scoped.transaction((write) => answered(write, alias, answer))
    }
  }
}

/** A raw name without its numbers: phone numbers and references go whole, never their last digits (review finding 2). */
const withoutNumbers = (raw: string) =>
  raw
    .split(' ')
    .filter((word) => !/(?:\d\D*){4}/.test(word))
    .join(' ')

/**
 * Raw names waiting for the model, and that it may be sent: those for any model, and for a local one when the job's setting
 * is local-only (ASK-21). Only a business's: never a person's or a name that may be one, to any model (CAT-12, review finding 5);
 * not one whose Payee a Member has named or given a rule.
 */
const waiting = (read: Pick<Writer<Tables>, 'selectFrom'>, localOnly: boolean) =>
  read
    .selectFrom('payee_alias')
    .innerJoin('payee', 'payee.id', 'payee_alias.payee_id')
    .select(['payee_alias.id', 'payee_alias.raw', 'payee_alias.payee_id', 'payee_alias.waiting'])
    .where('payee_alias.waiting', 'in', localOnly ? ['any', 'local'] : ['any'])
    .where('payee.kind', '=', 'business')
    .where('payee.named_by', '=', 'code')
    .where('payee.category_id', 'is', null)
    .orderBy('payee_alias.id')
    .limit(PAGE)
    .execute()

/**
 * What a reply may change (ADR 0006, review findings 7 and 8), checked again here, in the write: nothing unless the raw name
 * still belongs to the Payee it was asked about, and that Payee still has no rule and no Member's name.
 * - It names an established business Payee on the same side, exactly: the raw name, and the payments that carry it, go to
 *   that Payee and take its Category. The reply's Category is not written there, and its history is not touched.
 * - Otherwise, for a Payee code made for this raw name alone and not yet suggested for: it takes the reply's name, and its
 *   Category if it is still on the list, as a suggestion (CAT-8).
 */
async function answered(write: Writer<Tables>, alias: { id: string; payee_id: string }, answer: Record<string, string | null>) {
  const now = await write
    .selectFrom('payee_alias')
    .innerJoin('payee', 'payee.id', 'payee_alias.payee_id')
    .select(['payee_alias.payee_id', 'payee.kind', 'payee.category_id', 'payee.suggested_id', 'payee.named_by', 'payee.owner_id', 'payee.private'])
    .where('payee_alias.id', '=', alias.id)
    .executeTakeFirst()
  // Made a person, or a name that may be one, meanwhile: no reply is applied to it (review finding 5).
  if (!now || now.payee_id !== alias.payee_id || now.kind !== 'business' || now.category_id || now.named_by !== 'code') return
  const name = answer.payee?.trim()
  const valid = name !== undefined && PAYEE_NAME.test(name)
  const established = valid
    ? await write.selectFrom('payee').select('id').where('name', '=', name).where('kind', '=', 'business').where('id', '!=', alias.payee_id).where(onSide(now)).orderBy('id').executeTakeFirst()
    : undefined
  if (established) return attach(write, alias, established.id)
  const others = await write.selectFrom('payee_alias').select('id').where('payee_id', '=', alias.payee_id).where('id', '!=', alias.id).executeTakeFirst()
  if (others || now.suggested_id) return
  if (valid) {
    await write.update('payee', alias.payee_id, { name, named_by: 'model' })
    await write.update('payee_alias', alias.id, { decided_by: 'model' })
  }
  // Only a Category still on the list (it may have been deleted while the model was asked).
  const category = (await categoriesOf(write)).find((known) => known.parentId !== null && known.name === answer.category?.trim())
  if (category) await write.update('payee', alias.payee_id, { suggested_id: category.id })
  for (const { id } of await write.selectFrom('transaction').select('id').where('payee_id', '=', alias.payee_id).execute()) await categorised(write, id)
}

/** The raw name goes to the Payee the model named, with the payments that carry it (not one a Member set). Its old Payee goes, if nothing else names it. */
async function attach(write: Writer<Tables>, alias: { id: string; payee_id: string }, payeeId: string) {
  await write.update('payee_alias', alias.id, { payee_id: payeeId, decided_by: 'model' })
  for (const t of await write.selectFrom('transaction').select(['id', 'member_set']).where('alias_id', '=', alias.id).where('payee_id', '=', alias.payee_id).execute()) {
    if (JSON.parse(t.member_set).includes('payee_id')) continue
    await write.update('transaction', t.id, { payee_id: payeeId })
    await categorise(write, t.id)
  }
  if (await write.selectFrom('payee_alias').select('id').where('payee_id', '=', alias.payee_id).executeTakeFirst()) return
  try {
    await write.delete('payee', alias.payee_id)
  } catch (e) {
    // A Transaction still names it.
    if (!(e instanceof Refused)) throw e
  }
}

/** Transactions with a raw name and no Payee, none set by a Member: those an upgrade left (review finding 12). */
const nameless = (read: Pick<Writer<Tables>, 'selectFrom'>) =>
  read
    .selectFrom('transaction')
    .select('id')
    .where('payee_id', 'is', null)
    .where('description', 'is not', null)
    .where('member_set', 'not like', '%"payee_id"%')
    .orderBy('id')
    .limit(CATCH_UP)
    .execute()

/**
 * Transactions whose Category lags their Payee: a rule it does not carry, or carries as a suggestion (CAT-9, review finding
 * 11), or a suggestion while it has none (CAT-8). Not one whose Category a Member set (TXN-14), a refund (it follows its
 * purchase), a Transfer (CAT-6), or a payment to a person, or a name that may be one, that paid a Bill's Cycle, as the rule
 * left it when it was set (review finding 4).
 */
const lagging = (read: Pick<Writer<Tables>, 'selectFrom'>) =>
  read
    .selectFrom('transaction')
    .innerJoin('payee', 'payee.id', 'transaction.payee_id')
    .select('transaction.id')
    .where((eb) =>
      eb.or([
        eb.and([eb('payee.category_id', 'is not', null), eb.or([eb('transaction.category_id', 'is not', eb.ref('payee.category_id')), eb('transaction.category_suggested', '=', 1)])]),
        eb.and([eb('payee.suggested_id', 'is not', null), eb('transaction.category_id', 'is', null), eb('payee.kind', '=', 'business')]),
      ]),
    )
    .where('transaction.member_set', 'not like', '%"category_id"%')
    .where('transaction.refund_of', 'is', null)
    .where((eb) => eb.or([eb('payee.kind', '=', 'business'), eb('transaction.id', 'not in', read.selectFrom('cycle').select('transaction_id').where('transaction_id', 'is not', null))]))
    .where('transaction.id', 'not in', read.selectFrom('transfer').select('debit_id'))
    .where('transaction.id', 'not in', read.selectFrom('transfer').select('credit_id').where('credit_id', 'is not', null))
    .limit(500)
    .execute()
