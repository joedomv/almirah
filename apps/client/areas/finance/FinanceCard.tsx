import { Link } from 'expo-router'
import { useEffect, useState } from 'react'
import { Text, View } from 'react-native'
import { api } from '../../core/api'
import { AsVisibleToYou, Body, Problem, size, useNewest } from '../../core/ui'
import { useBillsDue } from './Bills'
import { money } from './money'

interface NetWorth {
  totals: { currency: string; amountMinor: number }[]
  asVisibleToYou: boolean
}

/**
 * Finance's summary card on Home (APP-9).
 * shortcut: net worth is one total for each currency until exchange rates (#57).
 */
export function FinanceCard({ personId }: { personId?: string | undefined }) {
  const [worth, setWorth] = useState<NetWorth>()
  const [spent, setSpent] = useState<{ totalMinor: number; currency: string; asVisibleToYou: boolean }>()
  const [problem, setProblem] = useState<string | null>(null)
  const newestWorth = useNewest()
  const newestSpent = useNewest()
  const due = useBillsDue(personId)
  // APP-31: until the Viewer sees any Account, the card says how to begin, and shows no figures at all.
  const [anyAccount, setAnyAccount] = useState<boolean>()
  useEffect(() => {
    api()
      .api.finance.accounts.$get()
      .then(async (res) => {
        if (!res.ok) throw new Error()
        setAnyAccount((await res.json()).accounts.length > 0)
      })
      .catch(() => setProblem('Accounts could not be loaded.'))
  }, [])
  useEffect(() => {
    // Another scope: the last one's figures go at once, and only this one's are shown (APP-8).
    setSpent(undefined)
    setWorth(undefined)
    setProblem(null)
    const scope = personId === undefined ? {} : { persons: personId }
    // This month, as the server counts it, in the Almirah's time zone (OPS-6).
    const spending = api()
      .api.finance.spending.$get({ query: { by: 'account', ...scope } })
      .then(async (res) => {
        if (!res.ok) throw new Error()
        return res.json()
      })
    newestSpent(spending, setSpent, () => setProblem('Spending could not be loaded.'))
    const netWorth = api()
      .api.finance['net-worth'].$get({ query: scope })
      .then(async (res) => {
        if (!res.ok) throw new Error()
        return res.json()
      })
    newestWorth(netWorth, setWorth, () => setProblem('Net worth could not be loaded.'))
  }, [personId, newestSpent, newestWorth])

  return (
    <View style={{ borderWidth: 1, borderRadius: 8, padding: 16, gap: 8 }}>
      <Text accessibilityRole="header" aria-level={2} style={{ fontSize: size(1.25), fontWeight: 'bold' }}>
        Finance
      </Text>
      {anyAccount === false && (
        <>
          <Body>Connect Gmail to begin.</Body>
          <Body>Accounts are proposed from your bank alert emails, for you to confirm. Net worth, spending and Bills appear here once there are Accounts. Accounts with no alerts, such as cash, can be added in Manage → Accounts.</Body>
          <Link href="/manage/sources" accessibilityLabel="Connect Gmail">
            <Body>Connect Gmail</Body>
          </Link>
        </>
      )}
      {anyAccount && (
        <>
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
          {due !== undefined && <Body>{due === 1 ? '1 Bill due' : `${due} Bills due`}</Body>}
        </>
      )}
      <Problem>{problem}</Problem>
      <Link href="/manage/accounts" accessibilityLabel="Accounts">
        <Body>Accounts</Body>
      </Link>
      <Link href="/spending" accessibilityLabel="Spending">
        <Body>Spending</Body>
      </Link>
      <Link href="/bills" accessibilityLabel="Bills">
        <Body>Bills</Body>
      </Link>
    </View>
  )
}
