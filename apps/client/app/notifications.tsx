import { BillNotices } from '../areas/finance/Bills'
import { PriceFeedNotice } from '../areas/finance/PriceFeedNotice'
import { ProposedAccounts } from '../areas/finance/ProposedAccounts'
import { FinanceReview } from '../areas/finance/ReviewItem'
import { DocumentReview } from '../core/manage/Documents'
import { GmailNotice, SourcesReview } from '../core/manage/Sources'
import { backupCalls, modelCalls } from '../core/api'
import { BackupNotice } from '../core/manage/Backups'
import { SpendNotice } from '../core/manage/AiModels'
import { Review } from '../core/review/Review'
import { useMe } from '../core/shell/session'
import { Screen } from '../core/ui'

/** APP-11: what needs the Member (Gmail to reconnect, proposed Accounts, Bills to confirm and Cycles due, CAT-28), then Review, each item in its Area's view (APP-14). */
export default function Notifications() {
  const { member } = useMe()
  return (
    <Screen title="Notifications">
      {/* OPS-22, OPS-23: a target failing for a day, or Documents missing from one, is every Full Member's to know. */}
      {member.role === 'full' && <BackupNotice load={backupCalls.load} />}
      {/* ASK-24: AI spending at 80% of the cap, or at it, is every Full Member's to know. */}
      {member.role === 'full' && <SpendNotice load={modelCalls.usage} />}
      {/* HLD-31: a market data feed failing for three days is every Full Member's to know. */}
      {member.role === 'full' && <PriceFeedNotice />}
      <GmailNotice personId={member.personId} />
      <ProposedAccounts />
      <BillNotices />
      <Review views={{ finance: FinanceReview, document: DocumentReview, sources: SourcesReview }} />
    </Screen>
  )
}
