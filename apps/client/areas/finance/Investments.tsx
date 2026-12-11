import { useCallback, useEffect, useState } from 'react'
import { Text, View } from 'react-native'
import { api, refusal } from '../../core/api'
import { AsVisibleToYou, Body, Button, Field, Problem, Screen, size, useNewest, useSubmit } from '../../core/ui'
import { money, toMinor } from './money'
import { OpeningPosition } from './OpeningPosition'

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
  /** HLD-17: worked out from its Transactions; units of no known cost counted, and no gain or XIRR while there are any. */
  returns: { costMinor: number | null; unknownUnits: string | null; gainMinor: number | null; xirr: number | null; derived: boolean }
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

/** HLD-17: its cost and return in words; never a return from part of its history. */
function returnOf({ returns }: Holding, currency: string) {
  if (returns.costMinor === null) return 'Its Transactions add up to more units than it holds, so its cost is not known.'
  const cost = money(returns.costMinor, currency)
  if (returns.unknownUnits !== null) return `Cost not known for ${returns.unknownUnits} units${returns.costMinor > 0 ? ` (${cost} for the rest)` : ''}, so no return is shown.`
  if (returns.gainMinor === null) return `Cost: ${cost}.`
  const xirr = returns.xirr === null ? 'XIRR cannot be worked out.' : `XIRR: ${(returns.xirr * 100).toFixed(2)}% a year.`
  return `Cost: ${cost}. Gain: ${money(returns.gainMinor, currency)}. ${xirr}`
}

/** One Holding in words: its units, where, its folio, its value and what it is from, what its statement says was invested, its return. */
const said = (holding: Holding, currency: string) =>
  [
    `${holding.name}: ${holding.units} units in ${holding.account}${holding.folio ? `, folio ${holding.folio}` : ''}.`,
    valueOf(holding, currency),
    ...(holding.investedMinor === null ? [] : [`Invested: ${money(holding.investedMinor, holding.currency)}.`]),
    returnOf(holding, currency),
    ...(holding.returns.derived ? ["Its dollar cost is worked out from the rupees paid, at each day's rate."] : []),
  ].join(' ')

/** HLD-17: a Member's cost for the units held before the oldest Transaction, in the Holding's own currency, on a day. */
function CostForm({ holding, onSaved }: { holding: Holding; onSaved: () => void }) {
  const [amount, setAmount] = useState('')
  const [day, setDay] = useState('')
  const { busy, problem, submit } = useSubmit()
  const save = () =>
    submit(async () => {
      const amountMinor = toMinor(amount)
      if (amountMinor === null || amountMinor <= 0) return 'Give the cost as an amount, such as 42,000.00.'
      const res = await api().api.finance.holdings[':id'].cost.$put({ param: { id: holding.id }, json: { onDate: day.trim(), amountMinor } })
      if (!res.ok) return (await refusal(res)) ?? 'The server refused. Try again.'
      onSaved()
      return null
    })
  return (
    <View style={{ gap: 4 }}>
      <Field label={`Cost of the ${holding.returns.unknownUnits} units, in ${holding.currency}`} value={amount} onChangeText={setAmount} />
      <Field label="Bought on, as YYYY-MM-DD" value={day} onChangeText={setDay} />
      <Button label="Save the cost" onPress={save} disabled={busy} />
      <Problem>{problem}</Problem>
    </View>
  )
}

/**
 * Finance → Investments (spec, Screens): the Holdings of each Account's latest statement, by asset class, each valued at the
 * day's price in the Home currency, or as its statement states where no feed prices it (HLD-16, HLD-30). Every state is said
 * in words (APP-23).
 */
export function Investments() {
  const [loaded, setLoaded] = useState<Loaded>()
  const [problem, setProblem] = useState<string | null>(null)
  const [costing, setCosting] = useState<string | null>(null)
  const newest = useNewest()

  const load = useCallback(() => {
    const answer = api()
      .api.finance.holdings.$get({ query: {} })
      .then(async (res) => {
        if (!res.ok) throw new Error()
        return res.json()
      })
    newest(answer, setLoaded, () => setProblem('The Holdings could not be loaded.'))
  }, [newest])
  useEffect(load, [load])

  return (
    <Screen title="Investments">
      {!loaded && !problem && <Body>Loading Holdings…</Body>}
      {loaded && loaded.groups.length === 0 && <Body>No Holdings yet. They come from a depository CAS: upload one in Manage → Documents, or let Gmail bring it.</Body>}
      {loaded && loaded.stale > 0 && <Body>{`Includes ${loaded.stale} holding${loaded.stale === 1 ? '' : 's'} without a current price.`}</Body>}
      {loaded?.groups.map((group) => {
        const name = classNames[group.assetClass] ?? group.assetClass
        return (
          <View key={group.assetClass} style={{ gap: 4 }}>
            <Text accessibilityRole="header" aria-level={2} style={{ fontSize: size(1.25), fontWeight: 'bold' }}>
              {`${name}: ${money(group.valueMinor, loaded.currency)}`}
            </Text>
            <View role="list" aria-label={name} style={{ gap: 4 }}>
              {group.holdings.map((holding) => (
                <View role="listitem" key={holding.id} style={{ gap: 4 }}>
                  <Body>{said(holding, loaded.currency)}</Body>
                  {holding.returns.unknownUnits !== null && costing !== holding.id && (
                    <Button label={`Give the cost of the ${holding.returns.unknownUnits} units of ${holding.name} held before`} onPress={() => setCosting(holding.id)} />
                  )}
                  {costing === holding.id && (
                    <CostForm
                      holding={holding}
                      onSaved={() => {
                        setCosting(null)
                        load()
                      }}
                    />
                  )}
                </View>
              ))}
            </View>
          </View>
        )
      })}
      <OpeningPosition onSaved={load} />
      <AsVisibleToYou when={loaded?.asVisibleToYou === true} />
      <Problem>{problem}</Problem>
    </Screen>
  )
}
