import { Link } from 'expo-router'
import { useCallback, useEffect, useState } from 'react'
import { api, refusal } from '../../core/api'
import type { ReviewView } from '../../core/review/Review'
import { Body, Button, Choice, Problem, useNewest, useSubmit } from '../../core/ui'
import { CategoryPicker, type Category } from './CategoryPicker'
import { money } from './money'
import { PayeeQuestionItem } from './PayeeQuestion'
import { identifierText } from './ProposedAccounts'
import { UsStockReview } from './UsStockReview'
import { CrossCheckReview } from './CrossCheckReview'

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

/** Finance's view of one of its Review items (APP-14): the alert as read, and the decision it needs; or a statement waiting for its Owner. */
export const FinanceReview: ReviewView = (props) =>
  props.item.kind in statements ? (
    <StatementReview {...props} />
  ) : props.item.kind.startsWith('finance.us-') ? (
    <UsStockReview {...props} />
  ) : props.item.kind.startsWith('finance.cross-check') ? (
    <CrossCheckReview {...props} />
  ) : (
    <AlertReview {...props} />
  )

/**
 * HLD-10, #56 review findings 1, 3, 7, 11: why a statement of theirs was not read, and the one thing its Owner can do about
 * it here. Dismissing leaves it unread; its Document is kept either way.
 */
const statements: Record<string, { says: string; label: string; choice: 'place' | 'retry' }> = {
  'finance.statement-unread': { says: 'A statement of yours could not be read, so nothing was taken from it. It is kept in Documents.', label: 'Read it again', choice: 'retry' },
  'finance.statement-private': {
    says: 'A Private statement of yours is for Accounts that others see, so nothing was taken from it. Placing it there shows what it holds to everyone who sees those Accounts.',
    label: 'Place it on the shared Accounts',
    choice: 'place',
  },
  'finance.statement-holder': { says: 'A statement you uploaded names someone else as its holder, so nothing was taken from it. Read it only if it is yours.', label: 'It is mine: read it', choice: 'place' },
  'finance.statement-conflict': {
    says: 'Another statement already gave these Accounts their Holdings for that day, so nothing was taken from this one. Using it replaces that day\'s Holdings.',
    label: 'Use this statement for that day',
    choice: 'place',
  },
}

/** What the server adds to a statement item: its reader's words for why it was not read, and the Account a held one is for. */
interface StatementView {
  /** `indmoney`: a value INDmoney gave, held for an Account others see (#59 review finding 3). */
  source?: string | null
  reason: string | null
  account: { id: string; name: string } | null
  always?: string | null
}

const StatementReview: ReviewView = ({ item, onDecided }) => {
  const { busy, problem, submit } = useSubmit()
  const [view, setView] = useState<StatementView>()
  const newest = useNewest()
  const { says, label, choice } = statements[item.kind]!
  useEffect(() => {
    const answer = api()
      .api.finance.review[':id'].$get({ param: { id: item.id } })
      .then(async (res) => {
        if (!res.ok) throw new Error()
        const got: unknown = await res.json()
        const field = (key: string): unknown => (typeof got === 'object' && got !== null ? Reflect.get(got, key) : null)
        const account = field('account')
        const named = typeof account === 'object' && account !== null && 'id' in account && 'name' in account && typeof account.id === 'string' && typeof account.name === 'string' ? { id: account.id, name: account.name } : null
        const text = (key: string) => (typeof field(key) === 'string' ? String(field(key)) : null)
        return { source: text('source'), reason: text('reason'), account: named, always: text('always') }
      })
    // Without them, the item still says what it is and offers its choice.
    newest(answer, setView, () => setView(undefined))
  }, [item.id, newest])
  const decide = (always: boolean) =>
    submit(async () => {
      const res = await api().api.finance.statements.review[':id'].$post({ param: { id: item.id }, json: { choice, always } })
      if (!res.ok) return (await refusal(res)) ?? 'The server refused. Try again.'
      onDecided()
      return null
    })
  // TXN-25: a Private statement for an Account others see: just this one, or always for that Account, said in words.
  const held = item.kind === 'finance.statement-private' && view?.account ? view.account : undefined
  const fromIndmoney = view?.source === 'indmoney'
  return (
    <>
      <Body>{fromIndmoney ? 'INDmoney gave a value for an Account others see, so it was not kept. Keeping it shows it to everyone who sees that Account.' : says}</Body>
      {view?.reason && <Body>{view.reason}</Body>}
      {held ? (
        <>
          <Body>{`It is for ${held.name}.${view?.always ? ` Always: ${view.always} You can turn this off on the Account.` : ''}`}</Body>
          <Button label={fromIndmoney ? 'Just this value' : 'Just this statement'} onPress={() => decide(false)} disabled={busy} />
          {view?.always && <Button label={`Always for ${held.name}`} onPress={() => decide(true)} disabled={busy} />}
        </>
      ) : (
        <Button label={label} onPress={() => decide(false)} disabled={busy} />
      )}
      <Problem>{problem}</Problem>
      {!fromIndmoney && (
        <Link href="/manage/documents" accessibilityLabel="Open Documents">
          <Body>Open Documents</Body>
        </Link>
      )}
    </>
  )
}

const AlertReview: ReviewView = ({ item, onDecided }) => {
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
  if (kind === 'finance.balance-gap' && loaded.statement?.gapMinor !== undefined) {
    const { accountName, to, closingMinor = 0, expectedMinor = 0, gapMinor, currency, uncovered } = loaded.statement
    const inIts = (minor: number) => money(minor, currency ?? 'INR')
    return <Body>{`${accountName ?? 'An Account'}: the balance doesn't add up. Its statement to ${to} closes at ${inIts(closingMinor)}; the last statement and the Transactions since make it ${inIts(expectedMinor)}, a gap of ${inIts(Math.abs(gapMinor))}.${uncovered ? ` No statement covers ${uncovered.from} to ${uncovered.to}, so the gap may lie there.` : ''}`}</Body>
  }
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
