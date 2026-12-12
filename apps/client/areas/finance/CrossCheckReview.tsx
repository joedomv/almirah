import { useEffect, useState } from 'react'
import { View } from 'react-native'
import { api, refusal } from '../../core/api'
import type { ReviewView } from '../../core/review/Review'
import { Body, Button, Choice, Problem, useNewest, useSubmit } from '../../core/ui'
import { money } from './money'

interface Check {
  id: string
  name: string
  assetType: string
  theirs: { units: string | null; valueMinor: number }
  ours: { units: string | null; valueMinor: number | null } | null
  itemId: string | null
}
interface Found {
  checks: Check[]
  /** `for`: the asset type a Holding can be (`US_STOCK`, `IND_STOCK`, `MF`), or `balance` for a retirement Account. */
  choices: { id: string; name: string; for: string }[]
}

const NOT_HELD = 'not held'
const BALANCES = ['EPF', 'NPS', 'PPF']
/** One side's figures, in words. */
const figures = (side: { units: string | null; valueMinor: number | null }) => [side.units !== null && `${side.units} units`, side.valueMinor !== null && `worth ${money(side.valueMinor, 'INR')}`].filter(Boolean).join(', ')

/**
 * HLD-25, HLD-28: what the INDmoney Cross-check found, for the Member alone. A difference shows both sides' figures and
 * changes nothing; a holding that matched nothing, or several, is matched by the Member to one of their own Holdings (or
 * retirement Accounts), or said to be not in the Almirah, and the answer is kept for INDmoney's code.
 */
export const CrossCheckReview: ReviewView = ({ item, onDecided }) => {
  const [found, setFound] = useState<Found>()
  const [chosen, setChosen] = useState('')
  const { busy, problem, setProblem, submit } = useSubmit()
  const newest = useNewest()
  useEffect(() => {
    const answer = api()
      .api.finance['cross-checks'].$get()
      .then(async (res) => {
        if (!res.ok) throw new Error()
        return res.json()
      })
    newest(answer, setFound, () => setProblem('What INDmoney said could not be loaded.'))
  }, [newest, setProblem])

  const check = found?.checks.find((one) => one.itemId === item.id)
  if (!found || !check) return <Problem>{problem}</Problem>
  if (item.kind === 'finance.cross-check')
    return <Body>{`INDmoney and the Almirah differ on ${check.name}. INDmoney: ${figures(check.theirs)}. The Almirah: ${check.ours ? figures(check.ours) : 'nothing'}. Nothing was changed: check the statement or your trades.`}</Body>

  // Only what this code can be: an Account for EPF, NPS and PPF; else a Holding of the same kind and market (review finding 11).
  const kind = BALANCES.includes(check.assetType) ? 'balance' : check.assetType
  const options = [...found.choices.filter((choice) => choice.for === kind).map((choice) => ({ value: choice.id, label: choice.name })), { value: NOT_HELD, label: 'Not in the Almirah: leave it unchecked' }]
  const save = () =>
    submit(async () => {
      const res = await api().api.finance['cross-checks'][':id'].$post({ param: { id: check.id }, json: { targetId: chosen === NOT_HELD ? null : chosen } })
      if (!res.ok) return (await refusal(res)) ?? 'The match could not be saved. Try again.'
      onDecided()
      return null
    })
  return (
    <View style={{ gap: 8 }}>
      <Body>{`${check.name}, which INDmoney lists with ${figures(check.theirs)}, could not be matched to one of yours, or matched more than one. Say which it is; INDmoney's later checks use your answer.`}</Body>
      <Choice label={kind === 'balance' ? `Which of your Accounts is ${check.name}?` : `Which of your Holdings is ${check.name}?`} options={options} value={chosen} onChange={setChosen} />
      <Button label="Save this match" onPress={save} disabled={busy || !chosen} />
      <Problem>{problem}</Problem>
    </View>
  )
}
