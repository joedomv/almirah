import { useState } from 'react'
import { FinanceCard } from '../areas/finance/FinanceCard'
import { backupCalls } from '../core/api'
import { BackupNotice } from '../core/manage/Backups'
import { ScopeChips } from '../core/shell/ScopeChips'
import { useMe } from '../core/shell/session'
import { Screen } from '../core/ui'

// Home shows the scope chips, then one summary card for each Area, each for the chosen scope (APP-8, APP-9). The Areas
// are listed here and nowhere in `core/` (ADR 0009).
export default function Home() {
  const { almirah, member } = useMe()
  const [scope, setScope] = useState<string>()
  return (
    // A Limited Member is not given the Almirah's record (HH-21), so not its name either.
    <Screen title={almirah.name || 'Almirah'}>
      {/* APP-26: the backup warning, for the Full Members who can act on it. */}
      {member.role === 'full' && <BackupNotice load={backupCalls.load} />}
      <ScopeChips value={scope} onChange={setScope} />
      <FinanceCard personId={scope} />
    </Screen>
  )
}
