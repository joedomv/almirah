import { useEffect, useState } from 'react'
import { Text, View } from 'react-native'
import { api } from '../../core/api'
import { Body, Lock, Problem, Screen, size, useNewest } from '../../core/ui'
import { money } from './money'
import { identifierText } from './ProposedAccounts'

interface Loaded {
  account: { name: string; private: boolean; currency: string; balanceMinor: number | null; identifiers: { type: string; value: string }[] } | undefined
  people: { id: string; name: string }[]
  transactions: { id: string; date: string; amountMinor: number; currency: string; direction: string; description: string | null; spenderId: string | null; status: string }[]
}

const capitalised = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

/** One Account: its identifiers and its Transactions, newest first (TXN-3, TXN-16). Every state is said in words (APP-23). */
export function Account({ id }: { id: string }) {
  const [loaded, setLoaded] = useState<Loaded>()
  const [problem, setProblem] = useState<string | null>(null)
  const newest = useNewest()

  useEffect(() => {
    // Another Account: the last one's details go at once, and its answer, should it come late, is dropped.
    setLoaded(undefined)
    setProblem(null)
    const answer = Promise.all([api().api.finance.accounts.$get(), api().api.people.$get(), api().api.finance.transactions.$get({ query: { accountId: id } })]).then(async ([a, p, t]) => {
      if (!a.ok || !p.ok || !t.ok) throw new Error()
      return { account: (await a.json()).accounts.find((account) => account.id === id), people: (await p.json()).people, transactions: (await t.json()).transactions }
    })
    newest(answer, setLoaded, () => setProblem('The Account could not be loaded.'))
  }, [id, newest])

  const { account, people = [], transactions = [] } = loaded ?? {}
  const spender = (personId: string | null) => people.find((person) => person.id === personId)?.name ?? 'someone'

  return (
    <Screen title={account?.name ?? 'Account'}>
      {account && (
        <Body>
          {account.private && <Lock />}
          {account.balanceMinor === null ? 'No balance yet' : `Balance ${money(account.balanceMinor, account.currency)}`}
        </Body>
      )}
      {account?.identifiers.map((identifier) => <Body key={`${identifier.type} ${identifier.value}`}>{capitalised(identifierText(identifier))}</Body>)}
      <Text accessibilityRole="header" aria-level={2} style={{ fontSize: size(1.25), fontWeight: 'bold' }}>
        Transactions
      </Text>
      {loaded && transactions.length === 0 && <Body>No Transactions yet.</Body>}
      <View role="list" aria-label="Transactions" style={{ gap: 8 }}>
        {transactions.map((t) => (
          <View role="listitem" key={t.id}>
            <Body>
              {t.date}. {t.description ?? 'No description'}. {t.direction === 'debit' ? 'Paid' : 'Received'} {money(t.amountMinor, t.currency)}. Spender: {spender(t.spenderId)}.{' '}
              {t.status === 'provisional' ? 'Provisional, from an alert.' : 'Confirmed by a statement.'}
            </Body>
          </View>
        ))}
      </View>
      <Problem>{problem}</Problem>
    </Screen>
  )
}
