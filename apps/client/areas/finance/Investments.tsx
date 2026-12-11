import { useEffect, useState } from 'react'
import { Text, View } from 'react-native'
import { api } from '../../core/api'
import { AsVisibleToYou, Body, Problem, Screen, size, useNewest } from '../../core/ui'
import { money } from './money'

interface Holding {
  id: string
  name: string
  units: string
  folio: string | null
  account: string
  onDate: string
  valueMinor: number | null
  investedMinor: number | null
  currency: string
}
interface Loaded {
  groups: { assetClass: string; valueMinor: number; holdings: Holding[] }[]
  asVisibleToYou: boolean
}

// HLD-1: each group in words, named for what the Instruments are, not what they invest in: a fund of shares is a fund here
// (#56 review finding 13). Exposure by asset class needs public classifications (#57).
const classNames: Record<string, string> = { equity: 'Shares', mutual_fund: 'Funds and ETFs', bond: 'Government bonds', other: 'Other securities' }

/** One Holding in words: its units, where, its folio, and the value its statement states, as of when (HLD-30). */
const said = (holding: Holding) =>
  [
    `${holding.name}: ${holding.units} units in ${holding.account}${holding.folio ? `, folio ${holding.folio}` : ''}.`,
    holding.valueMinor === null ? 'Not valued.' : `${money(holding.valueMinor, holding.currency)}, valued from the statement of ${holding.onDate}.`,
    ...(holding.investedMinor === null ? [] : [`Invested: ${money(holding.investedMinor, holding.currency)}.`]),
  ].join(' ')

/**
 * Finance → Investments (spec, Screens): the Holdings of each Account's latest statement, by asset class, each valued as
 * its statement states until prices are fetched (#57). Every state is said in words (APP-23).
 */
export function Investments() {
  const [loaded, setLoaded] = useState<Loaded>()
  const [problem, setProblem] = useState<string | null>(null)
  const newest = useNewest()

  useEffect(() => {
    const answer = api()
      .api.finance.holdings.$get({ query: {} })
      .then(async (res) => {
        if (!res.ok) throw new Error()
        return res.json()
      })
    newest(answer, setLoaded, () => setProblem('The Holdings could not be loaded.'))
  }, [newest])

  return (
    <Screen title="Investments">
      {!loaded && !problem && <Body>Loading Holdings…</Body>}
      {loaded && loaded.groups.length === 0 && <Body>No Holdings yet. They come from a depository CAS: upload one in Manage → Documents, or let Gmail bring it.</Body>}
      {loaded && loaded.groups.length > 0 && <Body>Returns are not available: a depository CAS does not list the purchases they are worked out from.</Body>}
      {loaded?.groups.map((group) => {
        const name = classNames[group.assetClass] ?? group.assetClass
        return (
          <View key={group.assetClass} style={{ gap: 4 }}>
            {/* shortcut: one currency per class (INR) until prices and exchange rates arrive (#57). */}
            <Text accessibilityRole="header" aria-level={2} style={{ fontSize: size(1.25), fontWeight: 'bold' }}>
              {`${name}: ${money(group.valueMinor, group.holdings[0]?.currency ?? 'INR')}`}
            </Text>
            <View role="list" aria-label={name} style={{ gap: 4 }}>
              {group.holdings.map((holding) => (
                <View role="listitem" key={holding.id}>
                  <Body>{said(holding)}</Body>
                </View>
              ))}
            </View>
          </View>
        )
      })}
      <AsVisibleToYou when={loaded?.asVisibleToYou === true} />
      <Problem>{problem}</Problem>
    </Screen>
  )
}
