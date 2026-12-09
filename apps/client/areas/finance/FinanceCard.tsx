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
 * shortcut: net worth only, one total for each currency; spending this month and Bills due arrive with their tickets, and one Home-currency total with exchange rates.
 */
export function FinanceCard() {
  const [worth, setWorth] = useState<NetWorth>()
  const [problem, setProblem] = useState<string | null>(null)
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
      <Problem>{problem}</Problem>
      <Link href="/manage/accounts" accessibilityLabel="Accounts">
        <Body>Accounts</Body>
      </Link>
    </View>
  )
}
