import { answerOf, masked, type ModelRun } from '../../core/core.ts'
import type { Writer } from '../../core/visibility/visibility.ts'
import { categoriesOf, merge } from './catalogue.ts'
import { categorised } from './merging.ts'
import type { Tables } from './schema/tables.ts'

// The Categorise job (CAT-2, CAT-7, CAT-8; ADR 0014): the model step, hourly, for raw names code could not place.

const SYSTEM = [
  'You name the other party of a payment from an Indian bank account or card, given only the raw name the bank wrote.',
  'Answer with one JSON object and nothing else: {"payee": the business as people call it, in plain words, "category": the one category from the list that fits, written exactly as listed, or null when none clearly does}.',
].join(' ')

/** A Payee name a model may give: letters, digits and plain punctuation, one line, at most 60 characters. */
const PAYEE_NAME = /^[\p{L}\p{N}][\p{L}\p{N} &.'()+/-]{0,59}$/u
const PAGE = 20

/**
 * One run, as one Member (`core.modelJob`). For each raw name waiting (a business Payee code named, with no rule), the model
 * is sent the raw name, masked, and the Category list: nothing about the Transaction, the Account or the Member. Its reply
 * is untrusted: only a Payee name and a Category on the list are taken (`suggest`). Then every Transaction this Member sees
 * whose Category lags its Payee's rule or suggestion is categorised again (CAT-9).
 */
export async function categoriseRun({ scoped, names, ask }: ModelRun<Tables>) {
  // A Limited Member sees no Category list: the Full Members' runs do this part.
  const categories = (await categoriesOf(scoped)).filter((category) => category.parentId !== null)
  for (let page = await waiting(scoped); categories.length && page.length; page = await waiting(scoped)) {
    for (const alias of page) {
      const reply = await ask(SYSTEM, `Categories:\n${categories.map((category) => category.name).join('\n')}\n\nRaw name: ${masked(alias.raw, names)}`)
      const answer = reply.complete ? answerOf(reply.text, ['payee', 'category']) : undefined
      await scoped.transaction(async (write) => {
        // Still waiting, and no Member has named its Payee or set its rule meanwhile.
        const still = (await waiting(write)).find((row) => row.id === alias.id)
        if (!still) return
        await write.update('payee_alias', alias.id, { asked: 1 })
        if (answer) await suggest(write, still, answer, categories)
      })
    }
  }
  for (const { id } of await lagging(scoped)) await scoped.transaction((write) => categorised(write, id))
}

/** Raw names waiting for the model: a business Payee that code named and no Member has given a rule. */
const waiting = (read: Pick<Writer<Tables>, 'selectFrom'>) =>
  read
    .selectFrom('payee_alias')
    .innerJoin('payee', 'payee.id', 'payee_alias.payee_id')
    .select(['payee_alias.id', 'payee_alias.raw', 'payee_alias.payee_id'])
    .where('payee_alias.asked', '=', 0)
    .where('payee.kind', '=', 'business')
    .where('payee.named_by', '=', 'code')
    .where('payee.category_id', 'is', null)
    .orderBy('payee_alias.id')
    .limit(PAGE)
    .execute()

/**
 * What a reply may change (ADR 0006): the Payee's name, or which existing business Payee it is; and its suggested Category,
 * only one on the list. Anything else in a reply was refused by `answerOf` already.
 */
async function suggest(write: Writer<Tables>, alias: { id: string; payee_id: string }, answer: Record<string, string | null>, categories: { id: string; name: string }[]) {
  let payeeId = alias.payee_id
  const name = answer.payee?.trim()
  if (name && PAYEE_NAME.test(name)) {
    await write.update('payee_alias', alias.id, { decided_by: 'model' })
    const same = await write.selectFrom('payee').select(['id', 'kind']).where('name', '=', name).where('id', '!=', payeeId).orderBy('id').executeTakeFirst()
    if (same?.kind === 'business' && (await merge(write, payeeId, same.id)) === true) payeeId = same.id
    else if (!same) await write.update('payee', payeeId, { name, named_by: 'model' })
  }
  const category = categories.find((known) => known.name === answer.category?.trim())
  const payee = await write.selectFrom('payee').select('category_id').where('id', '=', payeeId).executeTakeFirstOrThrow()
  if (category && !payee.category_id) await write.update('payee', payeeId, { suggested_id: category.id })
  for (const { id } of await write.selectFrom('transaction').select('id').where('payee_id', '=', payeeId).execute()) await categorised(write, id)
}

/**
 * Transactions whose Category lags their Payee: a rule it does not carry (CAT-9), or a suggestion while it has none (CAT-8).
 * Not one whose Category a Member set (TXN-14), a refund (it takes its purchase's), or a Transfer (CAT-6).
 */
const lagging = (read: Pick<Writer<Tables>, 'selectFrom'>) =>
  read
    .selectFrom('transaction')
    .innerJoin('payee', 'payee.id', 'transaction.payee_id')
    .select('transaction.id')
    .where((eb) =>
      eb.or([
        eb.and([eb('payee.category_id', 'is not', null), eb('transaction.category_id', 'is not', eb.ref('payee.category_id'))]),
        eb.and([eb('payee.suggested_id', 'is not', null), eb('transaction.category_id', 'is', null), eb('payee.kind', '=', 'business')]),
      ]),
    )
    .where('transaction.member_set', 'not like', '%"category_id"%')
    .where('transaction.refund_of', 'is', null)
    .where('transaction.id', 'not in', read.selectFrom('transfer').select('debit_id'))
    .where('transaction.id', 'not in', read.selectFrom('transfer').select('credit_id').where('credit_id', 'is not', null))
    .limit(500)
    .execute()
