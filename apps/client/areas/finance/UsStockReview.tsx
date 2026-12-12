import { useEffect, useState } from 'react'
import { api, refusal } from '../../core/api'
import type { ReviewView } from '../../core/review/Review'
import { Body, Button, Field, Problem, useNewest, useSubmit } from '../../core/ui'
import { money } from './money'

/** HLD-7: what each US stock item says, when it only tells. */
const says: Record<string, string> = {
  'finance.us-account': 'A US stock email could go to more than one US stocks Account of yours, so nothing was taken from it.',
  'finance.us-deposit': 'A deposit to your US stocks Account names a savings payment that was not found, so it is not linked as a Transfer.',
  'finance.us-unreadable': "A US stock email's amount or date could not be read, so nothing was taken from it.",
}

interface Asked {
  /** The Account others see that a waiting trade would go on (review finding 1). */
  account: { id: string; name: string } | null
  company: string
  units: string
  amountMinor: number | null
  currency: string
}

/** HLD-7: a buy email names a company, not a ticker: the Member says which ticker, once for that name. Nothing is guessed. */
export const UsStockReview: ReviewView = ({ item, onDecided }) => {
  const [asked, setAsked] = useState<Asked>()
  const [ticker, setTicker] = useState('')
  const { busy, problem, submit } = useSubmit()
  const newest = useNewest()
  const question = item.kind === 'finance.us-ticker' || item.kind === 'finance.us-shared'
  useEffect(() => {
    if (!question) return
    const answer = api()
      .api.finance.investments.review[':id'].$get({ param: { id: item.id } })
      .then(async (res) => {
        if (!res.ok) throw new Error()
        return res.json()
      })
    newest(answer, setAsked, () => setAsked(undefined))
  }, [item.id, question, newest])
  if (!question) return <Body>{says[item.kind] ?? 'A US stock email could not be used.'}</Body>
  if (!asked) return <Body>Loading what the email says…</Body>
  const answer = (json: { ticker: string } | { place: true }) =>
    submit(async () => {
      const res = await api().api.finance.investments.review[':id'].$post({ param: { id: item.id }, json })
      if (!res.ok) return (await refusal(res)) ?? 'The server refused. Try again.'
      onDecided()
      return null
    })
  if (item.kind === 'finance.us-shared' && asked.account) {
    const { name } = asked.account
    return (
      <>
        <Body>{`A US stock email of yours would go on ${name}, which others see, so nothing was placed. Placing it there shows it to everyone who sees that Account.`}</Body>
        <Button label={`Place it on ${name}`} onPress={() => answer({ place: true })} disabled={busy} />
        <Problem>{problem}</Problem>
      </>
    )
  }
  const paid = asked.amountMinor === null ? '' : ` for ${money(asked.amountMinor, asked.currency)}`
  return (
    <>
      <Body>{`A US stock buy names ${asked.company}: ${asked.units} shares${paid}. Which ticker is it? Your answer is kept for that name, so its later buys go by themselves; a ticker is never guessed from a name.`}</Body>
      <Field label={`Ticker of ${asked.company}`} value={ticker} onChangeText={setTicker} autoCapitalize="characters" />
      <Button label="Save the ticker" onPress={() => answer({ ticker: ticker.trim().toUpperCase() })} disabled={busy} />
      <Problem>{problem}</Problem>
    </>
  )
}
