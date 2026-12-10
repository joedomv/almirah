import { useEffect, useState } from 'react'
import { Text, View } from 'react-native'
import { api } from '../../core/api'
import { AsVisibleToYou, Body, Button, Choice, Problem, Screen, size, useNewest } from '../../core/ui'
import { money } from './money'

interface Loaded {
  /** The month it is for, as the server counts months: in the Almirah's time zone (OPS-6). */
  month: string
  currency: string
  totalMinor: number
  groups: { id: string | null; name: string; amountMinor: number }[]
  unconverted: { currency: string; amountMinor: number }[]
  asVisibleToYou: boolean
}

// TXN-31: what a total can be grouped by.
const groupings = [
  { value: 'account', label: 'By Account' },
  { value: 'spender', label: 'By Spender' },
  { value: 'category', label: 'By Category' },
  { value: 'payee', label: 'By Payee' },
] as const
type Grouping = (typeof groupings)[number]['value']

// The Household scope: every Person the Viewer can see anything of (APP-8).
const HOUSEHOLD = 'household'

/** A month as `YYYY-MM`, moved by some months: counting months, never reading this device's clock. */
const moved = (month: string, by: number) => {
  const at = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1 + by, 1))
  return at.toISOString().slice(0, 7)
}

/**
 * Spending for a month (TXN-31): debits minus refunds, leaving out Transfers, over the Accounts the Viewer sees, for the
 * Household or one Person, by Account or by Spender. It opens on the month the server says it is, in the Almirah's time
 * zone, and shows a total only for what is chosen now. Every state is said in words (APP-23).
 */
export function Spending() {
  // Undefined: this month, as the server counts it.
  const [month, setMonth] = useState<string>()
  const [by, setBy] = useState<Grouping>('account')
  const [scope, setScope] = useState(HOUSEHOLD)
  const [people, setPeople] = useState<{ id: string; name: string }[]>([])
  const [loaded, setLoaded] = useState<Loaded>()
  const [problem, setProblem] = useState<string | null>(null)
  const newest = useNewest()

  useEffect(() => {
    api()
      .api.people.$get()
      .then(async (res) => {
        if (!res.ok) throw new Error()
        setPeople((await res.json()).people)
      })
      .catch(() => setProblem('The Persons could not be loaded.'))
  }, [])

  useEffect(() => {
    // What was shown is for another choice: it goes at once, and only this choice's answer, if it comes, is shown.
    setLoaded(undefined)
    setProblem(null)
    const query = { ...(month !== undefined && { month }), by, ...(scope !== HOUSEHOLD && { persons: scope }) }
    const answer = api()
      .api.finance.spending.$get({ query })
      .then(async (res) => {
        if (!res.ok) throw new Error()
        return res.json()
      })
    newest(answer, setLoaded, () => setProblem('Spending could not be loaded.'))
  }, [month, by, scope, newest])

  const scopes = [{ value: HOUSEHOLD, label: 'Household' }, ...people.map((person) => ({ value: person.id, label: person.name }))]
  return (
    <Screen title="Spending">
      <Choice label="Whose spending" options={scopes} value={scope} onChange={setScope} />
      <Choice label="Group" options={groupings} value={by} onChange={setBy} />
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <Button label="Previous month" onPress={() => loaded && setMonth(moved(loaded.month, -1))} disabled={!loaded} worksOffline />
        <Button label="Next month" onPress={() => loaded && setMonth(moved(loaded.month, 1))} disabled={!loaded} worksOffline />
      </View>
      {loaded && (
        <>
          <Text accessibilityRole="header" aria-level={2} style={{ fontSize: size(1.25), fontWeight: 'bold' }}>
            {/* Acceptance 8: with nothing spent, it says so in words, with no figure. */}
            {loaded.groups.length || loaded.unconverted.length ? `Spent in ${loaded.month}: ${money(loaded.totalMinor, loaded.currency)}` : `Spent in ${loaded.month}: nothing`}
          </Text>
          <AsVisibleToYou when={loaded.asVisibleToYou} />
          {loaded.groups.length === 0 && <Body>No spending in this month.</Body>}
          <View role="list" aria-label={`Spending ${groupings.find((g) => g.value === by)?.label.toLowerCase()}`} style={{ gap: 4 }}>
            {loaded.groups.map((group) => (
              <View role="listitem" key={group.id ?? 'none'}>
                <Body>{`${group.name}: ${money(group.amountMinor, loaded.currency)}`}</Body>
              </View>
            ))}
          </View>
          {loaded.unconverted.map((amount) => (
            <Body key={amount.currency}>{`Not in the total, as there is no exchange rate for its day yet: ${money(amount.amountMinor, amount.currency)}`}</Body>
          ))}
        </>
      )}
      <Problem>{problem}</Problem>
    </Screen>
  )
}
