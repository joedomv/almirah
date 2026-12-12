import { useEffect, useState } from 'react'
import { Text, View } from 'react-native'
import { api, refusal } from '../../core/api'
import { Body, Button, Field, Problem, size, useNewest, useSubmit } from '../../core/ui'
import { toMinor } from './money'

/**
 * HLD-7: US stocks held before INDmoney's emails begin, entered by hand on a US stocks Account (INDmoney's holdings
 * spreadsheet is not read). Shown only when the Member sees such an Account. The cost may be left out and given later.
 */
export function OpeningPosition({ onSaved }: { onSaved: () => void }) {
  const [accounts, setAccounts] = useState<{ id: string; name: string }[]>([])
  const [ticker, setTicker] = useState('')
  const [units, setUnits] = useState('')
  const [day, setDay] = useState('')
  const [cost, setCost] = useState('')
  const { busy, problem, submit } = useSubmit()
  const newest = useNewest()
  useEffect(() => {
    const answer = api()
      .api.finance.accounts.$get()
      .then(async (res) => {
        if (!res.ok) throw new Error()
        return (await res.json()).accounts.filter((account) => account.kind === 'investment' && account.currency === 'USD')
      })
    newest(answer, setAccounts, () => setAccounts([]))
  }, [newest])
  const account = accounts[0]
  if (!account) return null
  const save = () =>
    submit(async () => {
      const amountMinor = cost.trim() ? toMinor(cost) : undefined
      if (amountMinor === null || (amountMinor !== undefined && amountMinor <= 0)) return 'Give the cost in dollars, such as 150.00, or leave it empty.'
      const res = await api().api.finance.holdings.opening.$post({ json: { accountId: account.id, ticker: ticker.trim().toUpperCase(), units: units.trim(), onDate: day.trim(), amountMinor: amountMinor ?? null } })
      if (!res.ok) return (await refusal(res)) ?? 'The server refused. Try again.'
      setTicker('')
      setUnits('')
      setDay('')
      setCost('')
      onSaved()
      return null
    })
  return (
    <View style={{ gap: 4 }}>
      <Text accessibilityRole="header" aria-level={2} style={{ fontSize: size(1.25), fontWeight: 'bold' }}>
        {`US stocks held before, in ${account.name}`}
      </Text>
      <Body>US stocks come from INDmoney&apos;s emails. Enter what you held before they begin; leave the cost empty if you do not know it.</Body>
      <Field label="Ticker" value={ticker} onChangeText={setTicker} />
      <Field label="Number of shares" value={units} onChangeText={setUnits} />
      <Field label="Held on, as YYYY-MM-DD" value={day} onChangeText={setDay} />
      <Field label="Their cost in USD, if known" value={cost} onChangeText={setCost} />
      <Button label="Add the opening position" onPress={save} disabled={busy} />
      <Problem>{problem}</Problem>
    </View>
  )
}
