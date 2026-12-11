import { useCallback, useEffect, useState } from 'react'
import { api, refusal } from '../../core/api'
import type { ReviewView } from '../../core/review/Review'
import { Body, Button, Choice, Problem, useNewest, useSubmit } from '../../core/ui'
import { CategoryPicker, type Category } from './CategoryPicker'
import { money } from './money'
import { PayeeQuestionItem } from './PayeeQuestion'
import { identifierText } from './ProposedAccounts'

interface Loaded {
  kind: string
  /** What the alert or statement row read; null for an item about a whole statement. */
  fields: { institution: string; identifier: { type: string; value: string } | null; direction: string; amountMinor: number | null; currency: string; date: string | null; description: string | null } | null
  accounts: { id: string; name: string }[]
  candidates: { id: string; accountId: string; accountName: string | null; date: string; amountMinor: number; currency: string; description: string | null }[]
  /** CAT-10: the Transaction whose Category was suggested, and the list. */
  transaction?: { payee: string | null; category: { id: string; name: string } | null }
  categories?: Category[]
  /** CAT-24: the Cycles a payment could pay. */
  cycles?: { id: string; bill: string; dueOn: string; expectedMinor: number }[]
  /** CAT-15: a "what was this for?" item's date, and how many payments it asks about. */
  date?: string
  count?: number
  /** TXN-27: the statement's Document, as far as the Viewer may see it, and why it could not be loaded. */
  document?: { name: string } | null
  reason?: string | null
  /** TXN-24: the Account whose balance does not add up, and by how much. */
  statement?: { accountName: string | null; from?: string | null; to: string | null; closingMinor?: number; expectedMinor?: number; gapMinor?: number; currency?: string | null; uncovered?: { from: string; to: string } | null } | null
}

// "A payment of its own", among the Transactions a suspected duplicate may be; "Not a Transfer", among a Transfer's other sides.
const OWN = 'own'

/** How each kind that picks a Transaction asks, and saves, its answer. */
const picking: Record<string, { ask: string; save: string }> = {
  'finance.duplicate': { ask: 'Which payment is it?', save: 'Save which payment it is' },
  'finance.transfer': { ask: 'Which is its other side?', save: 'Save its other side' },
  'finance.refund': { ask: 'Which purchase does it refund?', save: 'Save what it refunds' },
  'finance.bill-payment': { ask: 'Which Bill did it pay?', save: 'Save which Bill it paid' },
}

/** What each kind asks (TXN-8, TXN-9, TXN-12, TXN-18, TXN-22). */
const questions: Record<string, string> = {
  'finance.no-account': 'The alert names no account. Which Account is it about?',
  'finance.two-accounts': 'The account it names matches more than one of your Accounts. Which one is it?',
  'finance.duplicate': 'It may be a payment that is already recorded. Which is it?',
  'finance.transfer': 'It may be one side of a Transfer between two of your Accounts. Which is the other side?',
  'finance.refund': 'It comes from someone this Account has paid, but it is more than was paid, or long after. Does it refund one of these?',
  'finance.bill-payment': 'It could pay more than one Bill. Which did it pay?',
  'finance.unreadable': 'Its amount or date could not be read, so it cannot become a Transaction.',
}

/** Finance's view of one of its Review items (APP-14): the alert as read, and the decision it needs. */
export const FinanceReview: ReviewView = ({ item, onDecided }) => {
  const [loaded, setLoaded] = useState<Loaded>()
  const [choice, setChoice] = useState<string>()
  const [problem, setProblem] = useState<string | null>(null)
  const newest = useNewest()
  const { busy, problem: refused, submit } = useSubmit()

  const load = useCallback(() => {
    const answer = api()
      .api.finance.review[':id'].$get({ param: { id: item.id } })
      .then(async (res) => {
        if (!res.ok) throw new Error()
        return res.json()
      })
    newest(answer, setLoaded, () => setProblem('This item could not be loaded.'))
  }, [item.id, newest])
  useEffect(load, [load])

  if (!loaded) return <Problem>{problem}</Problem>
  const { fields, kind } = loaded
  // TXN-24, TXN-27: about a whole statement; only read, then dismissed.
  // TXN-25: a Private statement for an Account others see waits for its Owner to place it there, or leave it unread.
  if (kind === 'finance.statement-shared' && loaded.statement) {
    const { accountName, from, to } = loaded.statement
    const place = (yes: boolean) =>
      submit(async () => {
        const res = await api().api.finance.review[':id'].$post({ param: { id: item.id }, json: { place: yes } })
        if (!res.ok) return (await refusal(res)) ?? 'The server refused. Try again.'
        onDecided()
        return null
      })
    return (
      <>
        <Body>{`${loaded.document?.name ?? 'A statement'} is Private, and ${accountName ?? 'the Account'}, the Account it is for (${from} to ${to}), is seen by others. Placing it there shows its rows to everyone who sees that Account.`}</Body>
        <Problem>{refused}</Problem>
        <Button label={`Place it on ${accountName ?? 'the Account'}`} onPress={() => place(true)} disabled={busy} />
        <Button label="Leave it unread" onPress={() => place(false)} disabled={busy} />
      </>
    )
  }
  if (kind === 'finance.balance-gap' && loaded.statement?.gapMinor !== undefined) {
    const { accountName, to, closingMinor = 0, expectedMinor = 0, gapMinor, currency, uncovered } = loaded.statement
    const inIts = (minor: number) => money(minor, currency ?? 'INR')
    return <Body>{`${accountName ?? 'An Account'}: the balance doesn't add up. Its statement to ${to} closes at ${inIts(closingMinor)}; the last statement and the Transactions since make it ${inIts(expectedMinor)}, a gap of ${inIts(Math.abs(gapMinor))}.${uncovered ? ` No statement covers ${uncovered.from} to ${uncovered.to}, so the gap may lie there.` : ''}`}</Body>
  }
  if (kind === 'finance.statement-unreadable') return <Body>{`${loaded.document?.name ?? 'A Document'} could not be loaded as a statement: ${loaded.reason ?? ''} It is kept in Documents.`}</Body>
  if (!fields) return <Problem>This item could not be shown.</Problem>
  if (kind === 'finance.payee-question' && loaded.date !== undefined) {
    // One person answered, the others still asked: the item stays, with what it still asks (CAT-15).
    const changed = () => {
      load()
      onDecided()
    }
    return <PayeeQuestionItem itemId={item.id} date={loaded.date} count={loaded.count ?? 0} onChanged={changed} />
  }
  if (kind === 'finance.category' && loaded.transaction) {
    const { payee, category } = loaded.transaction
    // CAT-10: keep the suggestion or choose another, perhaps always for its Payee (CAT-9).
    const save = async (categoryId: string, always: boolean) => {
      const res = await api().api.finance.review[':id'].$post({ param: { id: item.id }, json: { categoryId, always } })
      if (!res.ok) return (await refusal(res)) ?? 'The server refused. Try again.'
      onDecided()
      return null
    }
    return (
      <>
        <Body>{`A payment${payee ? ` to ${payee}` : ''} of ${money(fields.amountMinor ?? 0, fields.currency)}${fields.date ? ` on ${fields.date}` : ''}.`}</Body>
        <Body>{`Its Category, ${category?.name ?? 'none'}, was suggested, and it is a large amount. Which Category is it?`}</Body>
        <CategoryPicker label="Which Category is it?" categories={loaded.categories ?? []} current={category?.id ?? null} payee={payee} save={save} />
      </>
    )
  }
  const amount = fields.amountMinor === null ? 'an amount that could not be read' : money(fields.amountMinor, fields.currency)
  const where = fields.identifier ? ` from ${fields.institution} ${identifierText(fields.identifier)}` : ` from ${fields.institution}`
  const said = `An alert${where}: ${fields.direction === 'debit' ? 'paid' : 'received'} ${amount}${fields.description ? ` (${fields.description})` : ''}${fields.date ? ` on ${fields.date}` : ''}.`

  const duplicate = kind === 'finance.duplicate'
  const transfer = kind === 'finance.transfer'
  const refund = kind === 'finance.refund'
  const billPayment = kind === 'finance.bill-payment'
  const cycles = (loaded.cycles ?? []).map((cycle) => ({ value: cycle.id, label: `${cycle.bill}, due ${cycle.dueOn}, ${money(cycle.expectedMinor, fields.currency)}` }))
  const transactions = loaded.candidates.map((t) => ({ value: t.id, label: `${t.accountName ? `${t.accountName}: ` : ''}${t.date}. ${t.description ?? 'No description'}. ${money(t.amountMinor, t.currency)}` }))
  const accounts = loaded.accounts.map((account) => ({ value: account.id, label: account.name }))
  // A Transfer's other side is a Transaction, or for a payment its counterparty recognises, the Account it went into (TXN-19).
  const options = duplicate
    ? [...transactions, { value: OWN, label: 'A payment of its own' }]
    : transfer
      ? [...transactions, ...accounts, { value: OWN, label: 'Not a Transfer' }]
      : refund
        ? [...transactions, { value: OWN, label: 'Not a refund' }]
        : billPayment
          ? [...cycles, { value: OWN, label: 'None of these' }]
          : accounts
  const decide = () =>
    submit(async () => {
      if (choice === undefined) return kind in picking ? 'Choose which it is.' : 'Choose an Account.'
      // A suspected duplicate is about one Account already: the server knows which (TXN-12).
      const isAccount = accounts.some((account) => account.value === choice)
      const picked = choice === OWN ? null : choice
      const json = billPayment ? { cycleId: picked } : !isAccount ? { transactionId: picked } : { accountId: choice }
      const res = await api().api.finance.review[':id'].$post({ param: { id: item.id }, json })
      if (!res.ok) return (await refusal(res)) ?? 'The server refused. Try again.'
      onDecided()
      return null
    })

  return (
    <>
      <Body>{said}</Body>
      <Body>{questions[kind] ?? ''}</Body>
      {kind !== 'finance.unreadable' && (
        <>
          <Choice label={`${picking[kind]?.ask ?? 'Which Account?'} ${said}`} options={options} value={choice ?? ''} onChange={setChoice} />
          <Problem>{refused}</Problem>
          <Button label={picking[kind]?.save ?? 'Put it in this Account'} onPress={decide} disabled={busy} />
        </>
      )}
    </>
  )
}

// CAT-13: a question is answered, never dismissed: it would only be asked again.
FinanceReview.answersOnly = ['finance.payee-question']
