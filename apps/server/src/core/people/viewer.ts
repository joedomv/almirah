import type { Db } from '../db/open.ts'
import type { Viewer } from '../visibility/visibility.ts'

/**
 * The Viewer a signed-in Member is (HH-21). Only a Full Member is a Guardian (HH-20): a Member whose role is lowered
 * stops seeing their former wards' Private records at once.
 * It reads the `guardian` table directly: a Viewer is what `scoped(viewer)` needs, so it cannot be built through it.
 */
export async function viewerOf(db: Db, member: { personId: string; role: string }): Promise<Viewer> {
  const role = member.role === 'full' ? 'full' : 'limited'
  const wards = role === 'full' ? await db.selectFrom('guardian').select('person_id').where('guardian_id', '=', member.personId).execute() : []
  return { personId: member.personId, role, guardianOf: wards.map((ward) => ward.person_id) }
}
