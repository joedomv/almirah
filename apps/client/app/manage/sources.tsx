import { useLocalSearchParams } from 'expo-router'
import { Sources } from '../../core/manage/Sources'
import { useMe } from '../../core/shell/session'

/** Manage → Sources. Google sends a Member back here with `?gmail=confirm` or `?gmail=failed`; INDmoney with `?indmoney=`. */
export default function SourcesRoute() {
  const { member } = useMe()
  const { gmail, indmoney } = useLocalSearchParams<{ gmail?: string; indmoney?: string }>()
  return <Sources personId={member.personId} full={member.role === 'full'} outcome={gmail} indmoney={indmoney} />
}
