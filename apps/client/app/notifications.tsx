import { ProposedAccounts } from '../areas/finance/ProposedAccounts'
import { FinanceReview } from '../areas/finance/ReviewItem'
import { DocumentReview } from '../core/manage/Documents'
import { GmailNotice } from '../core/manage/Sources'
import { Review } from '../core/review/Review'
import { useMe } from '../core/shell/session'
import { Screen } from '../core/ui'

/** APP-11: what needs the Member (Gmail to reconnect, proposed Accounts), then Review, each item in its Area's view (APP-14). */
export default function Notifications() {
  const { member } = useMe()
  return (
    <Screen title="Notifications">
      <GmailNotice personId={member.personId} />
      <ProposedAccounts />
      <Review views={{ finance: FinanceReview, document: DocumentReview }} />
    </Screen>
  )
}
