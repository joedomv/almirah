import { useState, type ComponentType } from 'react'
import { ScrollView } from 'react-native'
import { backupCalls, modelCalls, onboardingCalls } from '../api'
import { BackupNotice } from '../manage/Backups'
import { SpendNotice } from '../manage/AiModels'
import { Screen } from '../ui'
import { GetStarted } from './GetStarted'
import { ScopeChips } from './ScopeChips'
import { useMe } from './session'

/** What an Area gives Home (APP-18): its summary card, for a scope of one Person or, with none, everyone the Viewer sees. */
export interface HomeArea {
  name: string
  Card: ComponentType<{ personId?: string | undefined }>
}

// Home shows the scope chips, then one summary card for each compiled-in Area, each for the chosen scope (APP-8, APP-9).
// The Areas are given to it: `areas/index.ts` lists them, and nothing in `core/` names one (ADR 0009).
export function Home({ areas }: { areas: readonly HomeArea[] }) {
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
        {areas.map(({ name, Card }) => (
          <Card key={name} personId={scope} />
        ))}
      </Screen>
    </ScrollView>
  )
}
