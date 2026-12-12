import { Link } from 'expo-router'
import { useCallback, useEffect, useState } from 'react'
import { Text, View } from 'react-native'
import { api, refusal } from '../api'
import { Body, Button, Field, Problem, Screen, size, Toggle, useNewest, useSubmit } from '../ui'

interface Linked {
  table: string
  id: string
  title: string
  path: string
}
interface Answered {
  conversationId: string
  answer: string
  links: Linked[]
  steps: { tool: string; input: unknown; result: unknown }[]
}
interface Conversation {
  id: string
  title: string
  messages: { question: string; answer: string; links: Linked[] }[]
}

/** Questions to start from (ask.md, Screens). */
const SUGGESTED = ['How much did we spend this month?', 'What did we spend most on this month?', 'Who spent the most last month?']

const kinds: Record<string, string> = { account: 'Account', transaction: 'Transaction', bill: 'Bill', holding: 'Holding' }

/** "notListed" as words: "not listed". */
const words = (key: string) => key.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' ').toLowerCase()

/** A tool's input or result as labelled plain text a screen reader reads well (review finding 15). */
function plain(value: unknown): string {
  if (Array.isArray(value)) return value.map(plain).join('; ')
  if (value && typeof value === 'object') {
    const record: Record<string, unknown> = { ...value }
    const { name, ...rest } = record
    const fields = Object.entries(rest).map(([key, item]) => `${words(key)} ${plain(item)}`)
    return typeof name === 'string' ? `${name}: ${fields.join(', ')}` : fields.join(', ')
  }
  return String(value)
}

function Heading({ children }: { children: string }) {
  return (
    <Text accessibilityRole="header" aria-level={2} style={{ fontSize: size(1.25), fontWeight: 'bold' }}>
      {children}
    </Text>
  )
}

/** The records an answer used (ASK-12), each a link the screen reader names. */
function Links({ links, label }: { links: Linked[]; label: string }) {
  if (links.length === 0) return null
  return (
    <View role="list" aria-label={label} style={{ gap: 4 }}>
      {links.map((link) => (
        <View role="listitem" key={`${link.table}:${link.id}`}>
          <Link href={link.path} accessibilityLabel={`${kinds[link.table] ?? 'Record'}: ${link.title}`}>
            <Body>{`${kinds[link.table] ?? 'Record'}: ${link.title}`}</Body>
          </Link>
        </View>
      ))}
    </View>
  )
}

/**
 * Ask (ASK-1, ASK-12, ASK-13, ASK-17, ASK-18): a question in words, the answer with the records it used and "How I got
 * this", and past conversations, each deletable. `about` is the record "Ask about this" opened it on (ASK-2). With AI off,
 * the screen says so and sends nothing. Every state is said in words (APP-23).
 */
export function Ask({ about }: { about?: { table: string; id: string } }) {
  const [on, setOn] = useState<boolean>()
  const [question, setQuestion] = useState('')
  const [answered, setAnswered] = useState<Answered>()
  const [showSteps, setShowSteps] = useState(false)
  const [conversationId, setConversationId] = useState<string>()
  const [conversations, setConversations] = useState<Conversation[]>([])
  const [problem, setProblem] = useState<string | null>(null)
  const newest = useNewest()
  const { busy, problem: refused, submit } = useSubmit()

  const load = useCallback(() => {
    const answer = Promise.all([api().api.ask.ai.$get(), api().api.ask.conversations.$get()]).then(async ([ai, listed]) => {
      if (!ai.ok || !listed.ok) throw new Error()
      return { on: (await ai.json()).on, conversations: (await listed.json()).conversations }
    })
    newest(
      answer,
      (loaded) => {
        setOn(loaded.on)
        setConversations(loaded.conversations)
      },
      () => setProblem('Ask could not be loaded.'),
    )
  }, [newest])
  useEffect(load, [load])

  const ask = () =>
    submit(async () => {
      const res = await api().api.ask.$post({ json: { question, ...(conversationId && { conversationId }), ...(about && !conversationId && { about }) } })
      if (!res.ok) return (await refusal(res)) ?? 'The question could not be answered. Try again.'
      const body: Answered = await res.json()
      setAnswered(body)
      setShowSteps(false)
      setConversationId(body.conversationId)
      setQuestion('')
      load()
      return null
    })

  const switched = (value: boolean) =>
    submit(async () => {
      const res = await api().api.ask.ai.$put({ json: { on: value } })
      if (!res.ok) return (await refusal(res)) ?? 'The switch could not be saved. Try again.'
      setOn((await res.json()).on)
      return null
    })

  const remove = (id?: string) =>
    submit(async () => {
      const res = id ? await api().api.ask.conversations[':id'].$delete({ param: { id } }) : await api().api.ask.conversations.$delete()
      if (!res.ok) return (await refusal(res)) ?? 'The conversation could not be deleted. Try again.'
      if (!id || id === conversationId) {
        setConversationId(undefined)
        setAnswered(undefined)
      }
      load()
      return null
    })

  return (
    <Screen title="Ask">
      {on !== undefined && <Toggle label="Use AI for my questions" value={on} onChange={switched} disabled={busy} />}
      {on === false && <Body>AI is off for you, so Ask sends nothing. Turn it on to ask a question.</Body>}
      {on && (
        <>
          {about && !conversationId && <Body>{`Asking about this ${kinds[about.table] ?? 'record'}.`}</Body>}
          {conversationId && <Body>Your next question continues this conversation.</Body>}
          <Field label="Your question" value={question} onChangeText={setQuestion} multiline />
          <Body>{"What you type is sent to the AI model as you typed it, names included, though your Almirah's people are named by stand-ins in it."}</Body>
          <Button label={busy ? 'Asking…' : 'Ask'} onPress={ask} disabled={busy || !question.trim()} />
          {conversationId && <Button label="New conversation" onPress={() => { setConversationId(undefined); setAnswered(undefined) }} disabled={busy} />}
          {!answered && (
            <View role="list" aria-label="Suggested questions" style={{ gap: 4 }}>
              {SUGGESTED.map((suggested) => (
                <View role="listitem" key={suggested}>
                  <Button label={suggested} onPress={() => setQuestion(suggested)} disabled={busy} />
                </View>
              ))}
            </View>
          )}
        </>
      )}
      {answered && (
        <>
          <Heading>Answer</Heading>
          <Body>{answered.answer}</Body>
          <Links links={answered.links} label="Records this answer used" />
          <Button label={showSteps ? 'Hide how I got this' : 'How I got this'} onPress={() => setShowSteps(!showSteps)} worksOffline />
          {showSteps && (
            <View role="list" aria-label="How I got this" style={{ gap: 4 }}>
              {answered.steps.length === 0 && <Body>No tool was used.</Body>}
              {answered.steps.map((step, at) => (
                <View role="listitem" key={at}>
                  <Body>{`Step ${at + 1}: ${words(step.tool)}. Asked for: ${plain(step.input)}. Result: ${plain(step.result)}.`}</Body>
                </View>
              ))}
            </View>
          )}
        </>
      )}
      <Problem>{refused}</Problem>
      <Problem>{problem}</Problem>
      <Heading>Past conversations</Heading>
      {on !== undefined && conversations.length === 0 && <Body>No conversations yet.</Body>}
      <View role="list" aria-label="Past conversations" style={{ gap: 12 }}>
        {conversations.map((conversation) => (
          <View role="listitem" key={conversation.id} style={{ gap: 4 }}>
            {conversation.messages.map((message, at) => (
              <View key={at} style={{ gap: 4 }}>
                <Body>{`You asked: ${message.question}`}</Body>
                <Body>{`Answer: ${message.answer}`}</Body>
                <Links links={message.links} label={`Records used for “${message.question}”`} />
              </View>
            ))}
            {on && <Button label={`Continue “${conversation.title}”`} onPress={() => { setConversationId(conversation.id); setAnswered(undefined) }} disabled={busy} />}
            <Button label={`Delete “${conversation.title}”`} onPress={() => remove(conversation.id)} disabled={busy} />
          </View>
        ))}
      </View>
      {conversations.length > 0 && <Button label="Delete all conversations" onPress={() => remove()} disabled={busy} />}
      <Body>{"Deleting a conversation removes it from the Almirah's live database; backup Snapshots made before then still hold it until they age out."}</Body>
    </Screen>
  )
}
