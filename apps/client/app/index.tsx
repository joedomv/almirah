import { FinanceCard } from '../areas/finance/FinanceCard'
import { useMe } from '../core/shell/session'
import { Screen } from '../core/ui'

// Home shows one summary card for each Area (APP-9). The Areas are listed here and nowhere in `core/` (ADR 0009).
export default function Home() {
  const { almirah } = useMe()
  return (
    // A Limited Member is not given the Almirah's record (HH-21), so not its name either.
    <Screen title={almirah.name || 'Almirah'}>
      <FinanceCard />
    </Screen>
  )
}
