import { backupCalls } from '../../core/api'
import { Backups } from '../../core/manage/Backups'
import { FullOnly } from '../../core/manage/Sections'

/** Manage → Backups (APP-15, OPS-14): a Full Member's. */
export default function BackupsRoute() {
  return (
    <FullOnly>
      <Backups calls={backupCalls} />
    </FullOnly>
  )
}
