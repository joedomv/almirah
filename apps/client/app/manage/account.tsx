import { useLocalSearchParams } from 'expo-router'
import { Account } from '../../areas/finance/Account'

/** One Account, opened from Accounts as `/manage/account?id=…`, or from an Ask answer with `&transaction=…` (review finding 14). */
export default function AccountRoute() {
  const { id, transaction } = useLocalSearchParams<{ id: string; transaction?: string }>()
  return <Account id={id} transaction={transaction} />
}
