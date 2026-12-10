import { ProposedAccounts } from '../areas/finance/ProposedAccounts'
import { GmailNotice } from '../core/manage/Sources'
import { useMe } from '../core/shell/session'
import { Screen } from '../core/ui'

// shortcut: "Reconnect Gmail" (CAP-4) and proposed Accounts (TXN-6) so far; Review items arrive with #43.
export default function Notifications() {
  const { member } = useMe()
  return (
    <Screen title="Notifications">
      <GmailNotice personId={member.personId} />
      <ProposedAccounts />
    </Screen>
  )
}
