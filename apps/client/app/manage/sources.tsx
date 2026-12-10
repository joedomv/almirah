import { useLocalSearchParams } from 'expo-router'
import { Sources } from '../../core/manage/Sources'
import { useMe } from '../../core/shell/session'

/** Manage → Sources. Google sends a Member back here with `?gmail=connected` or `?gmail=failed`. */
export default function SourcesRoute() {
  const { member } = useMe()
  const { gmail } = useLocalSearchParams<{ gmail?: string }>()
  return <Sources personId={member.personId} full={member.role === 'full'} outcome={gmail} />
}
