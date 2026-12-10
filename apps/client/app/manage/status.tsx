import { loadStatus } from '../../core/api'
import { FullOnly } from '../../core/manage/Sections'
import { Status } from '../../core/manage/Status'

/** Manage → Status (APP-15, OPS-35): a Full Member's. */
export default function StatusRoute() {
  return (
    <FullOnly>
      <Status load={loadStatus} />
    </FullOnly>
  )
}
