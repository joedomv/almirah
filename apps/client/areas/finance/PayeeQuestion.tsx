import { useCallback, useState } from 'react'
import { View } from 'react-native'
import { api, refusal } from '../../core/api'
import { Body, Button, Choice, Problem, useNewest, useSubmit } from '../../core/ui'
import type { Category } from './CategoryPicker'
import { money } from './money'

/** One person the Spender is asked about: their open payments, and the Categories they most likely were (CAT-13). */
export interface Question {
  payee: { id: string; name: string }
  payments: { id: string; date: string; amountMinor: number; currency: string }[]
  likeliest: { id: string; name: string }[]
}

/**
 * A date's "what was this for?" item in Notifications (CAT-15): its date and count, and its questions once it is opened, read
 * only then (review finding 10). After an answer, or a refusal because it was answered meanwhile, the questions and the list
 * are loaded again (review finding 8).
 */
export function PayeeQuestionItem({ itemId, date, count, onChanged }: { itemId: string; date: string; count: number; onChanged: () => void }) {
  const [opened, setOpened] = useState<{ questions: Question[]; categories: Category[] }>()
  const [problem, setProblem] = useState<string | null>(null)
  const newest = useNewest()
  const load = useCallback(() => {
    const answer = api()
      .api.finance.review[':id'].questions.$get({ param: { id: itemId } })
      .then(async (res) => {
        if (!res.ok) throw new Error()
        return res.json()
      })
    newest(answer, setOpened, () => setProblem('Its questions could not be loaded.'))
  }, [itemId, newest])
  const changed = () => {
    load()
    onChanged()
  }
  return (
    <>
      <Body>{`${count} ${count === 1 ? 'payment' : 'payments'} to people on ${date}: what ${count === 1 ? 'was it' : 'were they'} for?`}</Body>
      {opened ? <PayeeQuestions itemId={itemId} questions={opened.questions} categories={opened.categories} onAnswered={changed} /> : <Button label={`Answer what the payments of ${date} were for`} onPress={load} worksOffline />}
      <Problem>{problem}</Problem>
    </>
  )
}

/**
 * "What was this for?" (CAT-13 to CAT-15): one item for a day's payments to people, a question for each person. Each answer
 * is one tap, after choosing whether it is always so for that person or for these payments alone (CAT-14).
 */
export function PayeeQuestions({ itemId, questions, categories, onAnswered }: { itemId: string; questions: Question[]; categories: Category[]; onAnswered: () => void }) {
  // Said here, not on the person's question: reloaded, that question may be gone (review finding 8).
  const [refused, setRefused] = useState<string | null>(null)
  const answered = (problem: string | null) => {
    setRefused(problem)
    onAnswered()
  }
  return (
    <>
      <Body>What were these payments to people for?</Body>
      <Problem>{refused}</Problem>
      {questions.length === 0 && <Body>Nothing is left to ask here: someone has said what these payments were for.</Body>}
      {questions.map((question) => (
        <PersonQuestion key={question.payee.id} itemId={itemId} question={question} categories={categories} onAnswered={answered} />
      ))}
    </>
  )
}

const ALWAYS = 'always'
const JUST_THESE = 'just'

/** One person's question. `onAnswered` is told of an answer, or of a refusal because it was answered or changed meanwhile, with what the server said. */
function PersonQuestion({ itemId, question, categories, onAnswered }: { itemId: string; question: Question; categories: Category[]; onAnswered: (refused: string | null) => void }) {
  const { payee, payments, likeliest } = question
  const [scope, setScope] = useState<typeof ALWAYS | typeof JUST_THESE>(JUST_THESE)
  const [picking, setPicking] = useState(false)
  const [picked, setPicked] = useState('')
  const { busy, problem, submit } = useSubmit()
  const answer = (categoryId: string) =>
    submit(async () => {
      if (!categoryId) return 'Choose a Category.'
      // Exactly the payments shown (review finding 3).
      const res = await api()
        .api.finance.review[':id'].$post({ param: { id: itemId }, json: { payeeId: payee.id, paymentIds: payments.map((p) => p.id), categoryId, always: scope === ALWAYS } })
      if (!res.ok) {
        const said = (await refusal(res)) ?? 'The server refused. Try again.'
        // Answered or changed meanwhile: what it still asks is shown again.
        if (res.status !== 404 && res.status !== 409) return said
        onAnswered(said)
        return null
      }
      onAnswered(null)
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
        <Button label={`${payee.name}: Pick another`} onPress={() => setPicking(true)} disabled={busy} worksOffline />
      )}
      <Problem>{problem}</Problem>
    </View>
  )
}
