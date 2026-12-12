import { Link } from 'expo-router'
import { useEffect, useState } from 'react'
import { Text, View } from 'react-native'
import { api } from '../../core/api'
import { AsVisibleToYou, Body, Problem, size, useNewest } from '../../core/ui'
import { useBillsDue } from './Bills'
import { money } from './money'

interface NetWorth {
  currency: string
  totalMinor: number
  stale: number
  unvalued: number
  /** Review finding 3: Holdings in the total worked out from emails no one has checked. */
  unchecked: number
  trend: { day: string; valueMinor: number }[]
  asVisibleToYou: boolean
  hasAccounts: boolean
}

/** How many of the trend's last days the card shows. */
const TREND_DAYS = 90

/** HLD-34: the change over the trend in words, so no one needs the picture: "Up INR 1,000.00 since 2026-09-11, from …". */
function changeOf(trend: NetWorth['trend'], currency: string) {
  const first = trend[0]
  const last = trend.at(-1)
  if (!first || !last || first === last) return undefined
  const change = last.valueMinor - first.valueMinor
  const direction = change > 0 ? `Up ${money(change, currency)}` : change < 0 ? `Down ${money(-change, currency)}` : 'No change'
  return { since: first.day, words: `${direction} since ${first.day}, from ${money(first.valueMinor, currency)}.` }
}

/** The trend as bars, lowest to highest, read by a screen reader as its words. Height alone, no colour, carries it (APP-23). */
function Trend({ trend, label }: { trend: NetWorth['trend']; label: string }) {
  const values = trend.map((point) => point.valueMinor)
  const [low, high] = [Math.min(...values), Math.max(...values)]
  return (
    <View role="img" aria-label={label} style={{ flexDirection: 'row', alignItems: 'flex-end', height: size(3), gap: 1 }}>
      {trend.map((point) => (
        <View key={point.day} style={{ flex: 1, height: `${high === low ? 100 : 10 + (90 * (point.valueMinor - low)) / (high - low)}%`, backgroundColor: 'gray' }} />
      ))}
    </View>
  )
}

/** Finance's summary card on Home (APP-9): net worth in the Home currency and its trend (HLD-19, HLD-34), spending, Bills due. */
export function FinanceCard({ personId }: { personId?: string | undefined }) {
  const [worth, setWorth] = useState<NetWorth>()
  const [spent, setSpent] = useState<{ totalMinor: number; currency: string; asVisibleToYou: boolean }>()
  const [problem, setProblem] = useState<string | null>(null)
  const newestWorth = useNewest()
  const newestSpent = useNewest()
  const due = useBillsDue(personId)
  // APP-31: until the Viewer sees any Account, the card says how to begin, and shows no figures at all. Net worth says
  // whether there is one, whatever the scope (#55 review finding 12).
  const anyAccount = worth?.hasAccounts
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
          {worth && <NetWorthSummary worth={worth} />}
          <AsVisibleToYou when={worth?.asVisibleToYou === true} />
          {spent && <Body>{`Spent this month: ${money(spent.totalMinor, spent.currency)}`}</Body>}
          <AsVisibleToYou when={spent?.asVisibleToYou === true} />
          {due && <Body>{due.count === 1 ? '1 Bill due' : `${due.count} Bills due`}</Body>}
          <AsVisibleToYou when={due?.asVisibleToYou === true} />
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
      <Link href="/investments" accessibilityLabel="Investments">
        <Body>Investments</Body>
      </Link>
    </View>
  )
}

function NetWorthSummary({ worth }: { worth: NetWorth }) {
  // Nothing dated tells any Account's value yet: no figure, rather than a zero (APP-31).
  if (worth.totalMinor === 0 && worth.unvalued === 0 && worth.trend.length <= 1) return <Body>No Accounts with a value yet.</Body>
  const shown = worth.trend.slice(-TREND_DAYS)
  const change = changeOf(shown, worth.currency)
  return (
    <>
      <Text style={{ fontSize: size(1.5), fontWeight: 'bold' }}>{`Net worth: ${money(worth.totalMinor, worth.currency)}`}</Text>
      {change && <Trend trend={shown} label={`Net worth since ${change.since}. ${change.words}`} />}
      {change && <Body>{change.words}</Body>}
      {worth.unchecked > 0 && <Body>{`Includes ${worth.unchecked} holding${worth.unchecked === 1 ? '' : 's'} worked out from emails; not checked.`}</Body>}
      {worth.stale > 0 && <Body>{`Includes ${worth.stale} holding${worth.stale === 1 ? '' : 's'} without a current price.`}</Body>}
      {worth.unvalued > 0 && <Body>{`${worth.unvalued} holding or Account could not be valued and ${worth.unvalued === 1 ? 'is' : 'are'} left out.`}</Body>}
    </>
  )
}
