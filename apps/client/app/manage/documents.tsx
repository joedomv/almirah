import { documentCalls } from '../../core/api'
import { Documents } from '../../core/manage/Documents'

/** Manage → Documents (APP-15, CAP-29). Every Member, Limited too, keeps their own here. */
export default function DocumentsRoute() {
  return <Documents calls={documentCalls} />
}
