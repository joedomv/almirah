import { Link } from 'expo-router'
import { useEffect, useState } from 'react'
import { Text, View } from 'react-native'
import { api } from '../../core/api'
import { AsVisibleToYou, Body, Problem, size } from '../../core/ui'
import { money } from './money'

interface NetWorth {
  totals: { currency: string; amountMinor: number }[]
  asVisibleToYou: boolean
}

/**
 * Finance's summary card on Home (APP-9).
 * shortcut: net worth is one total for each currency until exchange rates (#57); Bills due arrive with their ticket.
 */
export function FinanceCard() {
  const [worth, setWorth] = useState<NetWorth>()
  const [spent, setSpent] = useState<{ totalMinor: number; currency: string; asVisibleToYou: boolean }>()
  const [problem, setProblem] = useState<string | null>(null)
  useEffect(() => {
    const today = new Date().toISOString().slice(0, 10)
    api()
      .api.finance.spending.$get({ query: { from: `${today.slice(0, 8)}01`, to: today, by: 'account' } })
      .then(async (res) => {
        if (!res.ok) throw new Error()
        setSpent(await res.json())
      })
      .catch(() => setProblem('Spending could not be loaded.'))
  }, [])
  useEffect(() => {
    api()
      .api.finance['net-worth'].$get()
      .then(async (res) => {
        if (!res.ok) throw new Error()
        setWorth(await res.json())
      })
      .catch(() => setProblem('Net worth could not be loaded.'))
  }, [])

  return (
    <View style={{ borderWidth: 1, borderRadius: 8, padding: 16, gap: 8 }}>
      <Text accessibilityRole="header" aria-level={2} style={{ fontSize: size(1.25), fontWeight: 'bold' }}>
        Finance
      </Text>
      <Body>Net worth</Body>
      {worth?.totals.length === 0 && <Body>No Accounts with a balance yet.</Body>}
      <View role="list" aria-label="Net worth">
        {worth?.totals.map((total) => (
          <View role="listitem" key={total.currency}>
            <Text style={{ fontSize: size(1.5), fontWeight: 'bold' }}>{money(total.amountMinor, total.currency)}</Text>
          </View>
        ))}
      </View>
      <AsVisibleToYou when={worth?.asVisibleToYou === true} />
      {spent && <Body>{`Spent this month: ${money(spent.totalMinor, spent.currency)}`}</Body>}
      <AsVisibleToYou when={spent?.asVisibleToYou === true} />
      <Problem>{problem}</Problem>
      <Link href="/manage/accounts" accessibilityLabel="Accounts">
        <Body>Accounts</Body>
      </Link>
      <Link href="/spending" accessibilityLabel="Spending">
        <Body>Spending</Body>
      </Link>
    </View>
  )
}
