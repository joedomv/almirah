import { router } from 'expo-router'
import { FullOnly } from '../../core/manage/Sections'
import { People } from '../../core/manage/People'
import { useMe, useRefresh } from '../../core/shell/session'

export default function PeopleRoute() {
  const refresh = useRefresh()
  const lowered = () => {
    refresh()
    router.replace('/manage')
  }
  return (
    <FullOnly>
      <People me={useMe().member.personId} onLowered={lowered} />
    </FullOnly>
  )
}
