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
  /** In the Home currency, at the day's price and rate; or as its statement states (`from-statement`); null when not valued. */
  valueMinor: number | null
  valuedOn: string | null
  tag: 'no-current-price' | 'from-statement' | 'not-valued' | 'too-large' | null
  investedMinor: number | null
  currency: string
}
interface Loaded {
  currency: string
  stale: number
  groups: { assetClass: string; valueMinor: number; holdings: Holding[] }[]
  asVisibleToYou: boolean
}

// HLD-1: each group in words, named for what the Instruments are, not what they invest in: a fund of shares is a fund here
// (#56 review finding 13). Exposure by asset class needs public classifications (#57).
const classNames: Record<string, string> = { equity: 'Shares', mutual_fund: 'Funds and ETFs', bond: 'Government bonds', other: 'Other securities' }

/** A Holding's value in words, its state said, never shown by colour alone (HLD-13, HLD-30, APP-23). */
function valueOf(holding: Holding, currency: string) {
  if (holding.tag === 'too-large') return 'Too large to value exactly: left out of the totals.'
  if (holding.valueMinor === null) return 'Not valued: left out of the totals.'
  const value = money(holding.valueMinor, currency)
  if (holding.tag === 'no-current-price') return `No current price: ${value} is its last known value, at the price of ${holding.valuedOn}, which is old.`
  if (holding.tag === 'from-statement') return `${value}, valued from the statement of ${holding.valuedOn}.`
  return `${value}, at the price of ${holding.valuedOn}.`
}

/** One Holding in words: its units, where, its folio, its value and what it is from, and what its statement says was invested. */
const said = (holding: Holding, currency: string) =>
  [
    `${holding.name}: ${holding.units} units in ${holding.account}${holding.folio ? `, folio ${holding.folio}` : ''}.`,
    valueOf(holding, currency),
    ...(holding.investedMinor === null ? [] : [`Invested: ${money(holding.investedMinor, holding.currency)}.`]),
  ].join(' ')

/**
 * Finance → Investments (spec, Screens): the Holdings of each Account's latest statement, by asset class, each valued at the
 * day's price in the Home currency, or as its statement states where no feed prices it (HLD-16, HLD-30). Every state is said
 * in words (APP-23).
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
      {loaded && loaded.stale > 0 && <Body>{`Includes ${loaded.stale} holding${loaded.stale === 1 ? '' : 's'} without a current price.`}</Body>}
      {loaded && loaded.groups.length > 0 && <Body>Returns are not available: a depository CAS does not list the purchases they are worked out from.</Body>}
      {loaded?.groups.map((group) => {
        const name = classNames[group.assetClass] ?? group.assetClass
        return (
          <View key={group.assetClass} style={{ gap: 4 }}>
            <Text accessibilityRole="header" aria-level={2} style={{ fontSize: size(1.25), fontWeight: 'bold' }}>
              {`${name}: ${money(group.valueMinor, loaded.currency)}`}
            </Text>
            <View role="list" aria-label={name} style={{ gap: 4 }}>
              {group.holdings.map((holding) => (
                <View role="listitem" key={holding.id}>
                  <Body>{said(holding, loaded.currency)}</Body>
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
