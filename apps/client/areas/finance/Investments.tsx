import { Link } from 'expo-router'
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
  /** HLD-17: worked out from its Transactions; each figure, or why it is not shown, in words. */
  returns: {
    units: 'statement' | 'confirmed' | 'unchecked'
    cost: { minor: number; unknownUnits: string | null } | { not: string }
    gain: { minor: number } | { not: string }
    xirr: { rate: number; excluding: string | null } | { not: string }
    opening: { units: string; before: string | null } | null
    derived: boolean
    /** The day the INDmoney Cross-check began to disagree with these units (#59 review finding 10). */
    disagreesSince?: string | null
  }
}
interface Loaded {
  currency: string
  stale: number
  /** Review finding 3: Holdings worked out from emails no one has checked. */
  unchecked: number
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
  // Review finding 3: units worked out from emails are said to be so, before any figure built on them.
  const unchecked = returns.units !== 'unchecked' ? [] : returns.disagreesSince ? [`Worked out from emails; INDmoney disagrees since ${returns.disagreesSince}.`] : ['Worked out from emails; not checked.']
  if ('not' in returns.cost) return [...unchecked, returns.cost.not].join(' ')
  const cost = money(returns.cost.minor, currency)
  if (returns.cost.unknownUnits !== null) return [...unchecked, `Cost not known for ${returns.cost.unknownUnits} units${returns.cost.minor > 0 ? ` (${cost} for the rest)` : ''}, so no return is shown.`].join(' ')
  if ('not' in returns.gain) return [...unchecked, `Cost: ${cost}.`].join(' ')
  const gain = `Gain: ${money(returns.gain.minor, currency)}, unrealised${returns.units === 'unchecked' ? ', from recorded trades' : ''}.`
  const xirr = 'not' in returns.xirr ? `XIRR: ${returns.xirr.not}` : `XIRR${returns.xirr.excluding ? `, excluding ${returns.xirr.excluding}` : ''}: ${(returns.xirr.rate * 100).toFixed(2)}% a year.`
  return [...unchecked, `Cost: ${cost}.`, gain, xirr].join(' ')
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

/** Review finding 5: the lot a Member can give a cost for: the units held before the first Transaction, while its cost is not known. */
const lotOf = (holding: Holding) => (holding.returns.opening && 'minor' in holding.returns.cost && holding.returns.cost.unknownUnits !== null ? holding.returns.opening : null)

/** Review findings 3, 14: one plain control, with the units shown, to say emails worked them out right as of the Holding's day. */
function Confirm({ holding, onSaved }: { holding: Holding; onSaved: () => void }) {
  const { busy, problem, submit } = useSubmit()
  const confirm = () =>
    submit(async () => {
      const res = await api().api.finance.holdings[':id'].confirm.$post({ param: { id: holding.id }, json: { units: holding.units, onDate: holding.onDate } })
      if (!res.ok) return (await refusal(res)) ?? 'The server refused. Try again.'
      onSaved()
      return null
    })
  return (
    <>
      <Button label={`These ${holding.units} units of ${holding.name} are right as of ${holding.onDate}`} onPress={confirm} disabled={busy} />
      <Problem>{problem}</Problem>
    </>
  )
}

/** HLD-17: a Member's cost for the units held before the oldest Transaction, in the Holding's own currency, on a day. */
function CostForm({ holding, lot, onSaved }: { holding: Holding; lot: { units: string; before: string | null }; onSaved: () => void }) {
  const [amount, setAmount] = useState('')
  const [day, setDay] = useState('')
  const { busy, problem, submit } = useSubmit()
  const save = () =>
    submit(async () => {
      const amountMinor = toMinor(amount)
      if (amountMinor === null || amountMinor <= 0) return 'Give the cost as an amount, such as 42,000.00.'
      const res = await api().api.finance.holdings[':id'].cost.$put({ param: { id: holding.id }, json: { units: lot.units, onDate: day.trim(), amountMinor } })
      if (!res.ok) return (await refusal(res)) ?? 'The server refused. Try again.'
      onSaved()
      return null
    })
  return (
    <View style={{ gap: 4 }}>
      <Field label={`Cost of the ${lot.units} units held before${lot.before ? ` ${lot.before}` : ''}, in ${holding.currency}`} value={amount} onChangeText={setAmount} />
      <Field label={`Bought on, as YYYY-MM-DD${lot.before ? `, no later than ${lot.before}` : ''}`} value={day} onChangeText={setDay} />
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
      {loaded && loaded.unchecked > 0 && <Body>{`Includes ${loaded.unchecked} holding${loaded.unchecked === 1 ? '' : 's'} worked out from emails; not checked.`}</Body>}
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
                  <Link href={{ pathname: '/ask', params: { table: 'holding', id: holding.id } }} accessibilityLabel={`Ask about ${holding.name}`}>
                    <Body>Ask about this</Body>
                  </Link>
                  {holding.returns.units === 'unchecked' && <Confirm holding={holding} onSaved={load} />}
                  {lotOf(holding) && costing !== holding.id && (
                    <Button label={`Give the cost of the ${lotOf(holding)!.units} units of ${holding.name} held before${lotOf(holding)!.before ? ` ${lotOf(holding)!.before}` : ''}`} onPress={() => setCosting(holding.id)} />
                  )}
                  {costing === holding.id && lotOf(holding) && (
                    <CostForm
                      holding={holding}
                      lot={lotOf(holding)!}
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
