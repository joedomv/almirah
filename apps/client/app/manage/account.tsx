import { useLocalSearchParams } from 'expo-router'
import { Account } from '../../areas/finance/Account'

/** One Account, opened from Accounts as `/manage/account?id=…`. */
export default function AccountRoute() {
  const { id } = useLocalSearchParams<{ id: string }>()
  return <Account id={id} />
}
