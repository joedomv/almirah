import { People } from '../../core/manage/People'
import { useMe } from '../../core/shell/session'

export default function PeopleRoute() {
  return <People me={useMe().member.personId} />
}
