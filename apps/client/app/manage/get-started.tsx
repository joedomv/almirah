import { onboardingCalls } from '../../core/api'
import { GetStarted } from '../../core/shell/GetStarted'
import { ScrollView } from 'react-native'
import { Screen } from '../../core/ui'

/** Manage → Get started: the checklist, whether or not Home shows it, and where a dismissed card is reopened (APP-25). */
export default function GetStartedRoute() {
  return (
    <ScrollView>
      <Screen title="Get started">
        <GetStarted calls={onboardingCalls} />
      </Screen>
    </ScrollView>
  )
}
