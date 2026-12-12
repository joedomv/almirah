import { useState } from 'react'
import { ScrollView } from 'react-native'
import { FinanceCard } from '../areas/finance/FinanceCard'
import { backupCalls, modelCalls, onboardingCalls } from '../core/api'
import { BackupNotice } from '../core/manage/Backups'
import { SpendNotice } from '../core/manage/AiModels'
import { GetStarted } from '../core/shell/GetStarted'
import { ScopeChips } from '../core/shell/ScopeChips'
import { useMe } from '../core/shell/session'
import { Screen } from '../core/ui'

// Home shows the scope chips, then one summary card for each Area, each for the chosen scope (APP-8, APP-9). The Areas
// are listed here and nowhere in `core/` (ADR 0009).
export default function Home() {
  const { almirah, member } = useMe()
  const [scope, setScope] = useState<string>()
  return (
    // It scrolls: the Get started card is long, more so at a large text size (APP-23).
    <ScrollView>
      {/* A Limited Member is not given the Almirah's record (HH-21), so not its name either. */}
      <Screen title={almirah.name || 'Almirah'}>
        {/* APP-26: the backup warning, for the Full Members who can act on it. */}
        {member.role === 'full' && <BackupNotice load={backupCalls.load} />}
        {/* ASK-24: AI spending at 80% of the cap, or at it, is every Full Member's to know. */}
        {member.role === 'full' && <SpendNotice load={modelCalls.usage} />}
        {/* APP-24, APP-31: the Member's own checklist, until it is done or dismissed. */}
        <GetStarted calls={onboardingCalls} home />
        <ScopeChips value={scope} onChange={setScope} />
        <FinanceCard personId={scope} />
      </Screen>
    </ScrollView>
  )
}
