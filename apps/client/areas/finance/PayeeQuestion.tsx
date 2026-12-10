import { useState } from 'react'
import { View } from 'react-native'
import { api, refusal } from '../../core/api'
import { Body, Button, Choice, Problem, useSubmit } from '../../core/ui'
import type { Category } from './CategoryPicker'
import { money } from './money'

/** One person the Spender is asked about: their open payments, and the Categories they most likely were (CAT-13). */
export interface Question {
  payee: { id: string; name: string }
  payments: { id: string; date: string; amountMinor: number; currency: string }[]
  likeliest: { id: string; name: string }[]
}

/**
 * "What was this for?" (CAT-13 to CAT-15): one item for a day's payments to people, a question for each person. Each answer
 * is one tap, after choosing whether it is always so for that person or for these payments alone (CAT-14).
 */
export function PayeeQuestions({ itemId, questions, categories, onAnswered }: { itemId: string; questions: Question[]; categories: Category[]; onAnswered: () => void }) {
  return (
    <>
      <Body>What were these payments to people for?</Body>
      {questions.length === 0 && <Body>Nothing is left to ask here: someone has said what these payments were for.</Body>}
      {questions.map((question) => (
        <PersonQuestion key={question.payee.id} itemId={itemId} question={question} categories={categories} onAnswered={onAnswered} />
      ))}
    </>
  )
}

const ALWAYS = 'always'
const JUST_THESE = 'just'

function PersonQuestion({ itemId, question, categories, onAnswered }: { itemId: string; question: Question; categories: Category[]; onAnswered: () => void }) {
  const { payee, payments, likeliest } = question
  const [scope, setScope] = useState<typeof ALWAYS | typeof JUST_THESE>(JUST_THESE)
  const [picking, setPicking] = useState(false)
  const [picked, setPicked] = useState('')
  const { busy, problem, submit } = useSubmit()
  const answer = (categoryId: string) =>
    submit(async () => {
      if (!categoryId) return 'Choose a Category.'
      const res = await api()
        .api.finance.review[':id'].$post({ param: { id: itemId }, json: { payeeId: payee.id, categoryId, always: scope === ALWAYS } })
      if (!res.ok) return (await refusal(res)) ?? 'The server refused. Try again.'
      onAnswered()
      return null
    })
  return (
    <View style={{ gap: 8 }}>
      <Body>{`To ${payee.name}: ${payments.map((p) => `${money(p.amountMinor, p.currency)} on ${p.date}`).join(', ')}.`}</Body>
      <Choice
        label={`${payee.name}: for which payments?`}
        options={[
          { value: JUST_THESE, label: payments.length > 1 ? 'Just these payments' : 'Just this payment' },
          { value: ALWAYS, label: `Always for ${payee.name}` },
        ]}
        value={scope}
        onChange={setScope}
      />
      {likeliest.map((category) => (
        <Button key={category.id} label={`${payee.name}: ${category.name}`} onPress={() => answer(category.id)} disabled={busy} />
      ))}
      {picking ? (
        <>
          <Choice label={`${payee.name}: which Category?`} options={categories.filter((c) => c.parentId !== null).map((c) => ({ value: c.id, label: c.name }))} value={picked} onChange={setPicked} />
          <Button label={`${payee.name}: Save this Category`} onPress={() => answer(picked)} disabled={busy} />
        </>
      ) : (
        <Button label={`${payee.name}: Pick another`} onPress={() => setPicking(true)} disabled={busy} />
      )}
      <Problem>{problem}</Problem>
    </View>
  )
}
