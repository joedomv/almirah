import { useEffect, useState } from 'react'
import { api, refusal } from '../../core/api'
import type { ReviewView } from '../../core/review/Review'
import { Body, Button, Choice, Problem, useNewest, useSubmit } from '../../core/ui'
import { money } from './money'
import { identifierText } from './ProposedAccounts'

interface Loaded {
  kind: string
  fields: { institution: string; identifier: { type: string; value: string } | null; direction: string; amountMinor: number | null; currency: string; date: string | null; description: string | null }
  accounts: { id: string; name: string }[]
  candidates: { id: string; accountId: string; date: string; amountMinor: number; currency: string; description: string | null }[]
}

// "A payment of its own", among the Transactions a suspected duplicate may be.
const OWN = 'own'

/** What each kind asks (TXN-8, TXN-9, TXN-12). */
const questions: Record<string, string> = {
  'finance.no-account': 'The alert names no account. Which Account is it about?',
  'finance.two-accounts': 'The account it names matches more than one of your Accounts. Which one is it?',
  'finance.duplicate': 'It may be a payment that is already recorded. Which is it?',
  'finance.unreadable': 'Its amount or date could not be read, so it cannot become a Transaction.',
}

/** Finance's view of one of its Review items (APP-14): the alert as read, and the decision it needs. */
export const FinanceReview: ReviewView = ({ item, onDecided }) => {
  const [loaded, setLoaded] = useState<Loaded>()
  const [choice, setChoice] = useState<string>()
  const [problem, setProblem] = useState<string | null>(null)
  const newest = useNewest()
  const { busy, problem: refused, submit } = useSubmit()

  useEffect(() => {
    const answer = api()
      .api.finance.review[':id'].$get({ param: { id: item.id } })
      .then(async (res) => {
        if (!res.ok) throw new Error()
        return res.json()
      })
    newest(answer, setLoaded, () => setProblem('This item could not be loaded.'))
  }, [item.id, newest])

  if (!loaded) return <Problem>{problem}</Problem>
  const { fields, kind } = loaded
  const amount = fields.amountMinor === null ? 'an amount that could not be read' : money(fields.amountMinor, fields.currency)
  const where = fields.identifier ? ` from ${fields.institution} ${identifierText(fields.identifier)}` : ` from ${fields.institution}`
  const said = `An alert${where}: ${fields.direction === 'debit' ? 'paid' : 'received'} ${amount}${fields.description ? ` (${fields.description})` : ''}${fields.date ? ` on ${fields.date}` : ''}.`

  const duplicate = kind === 'finance.duplicate'
  const options = duplicate
    ? [...loaded.candidates.map((t) => ({ value: t.id, label: `${t.date}. ${t.description ?? 'No description'}. ${money(t.amountMinor, t.currency)}` })), { value: OWN, label: 'A payment of its own' }]
    : loaded.accounts.map((account) => ({ value: account.id, label: account.name }))
  const decide = () =>
    submit(async () => {
      if (choice === undefined) return duplicate ? 'Choose which payment it is.' : 'Choose an Account.'
      const accountId = duplicate ? (loaded.candidates.find((t) => t.id === choice) ?? loaded.candidates[0])?.accountId : choice
      if (!accountId) return 'There is no Account to put it in.'
      const json = duplicate ? { accountId, transactionId: choice === OWN ? null : choice } : { accountId }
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
          <Choice label={duplicate ? `Which payment is it? ${said}` : `Which Account? ${said}`} options={options} value={choice ?? ''} onChange={setChoice} />
          <Problem>{refused}</Problem>
          <Button label={duplicate ? 'Save which payment it is' : 'Put it in this Account'} onPress={decide} disabled={busy} />
        </>
      )}
    </>
  )
}
