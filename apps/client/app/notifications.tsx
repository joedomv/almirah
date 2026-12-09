import { GmailNotice } from '../core/manage/Sources'
import { useMe } from '../core/shell/session'
import { Screen } from '../core/ui'

// shortcut: only "Reconnect Gmail" (CAP-4) so far; Review items arrive with #43.
export default function Notifications() {
  const { member } = useMe()
  return (
    <Screen title="Notifications">
      <GmailNotice personId={member.personId} />
    </Screen>
  )
}
