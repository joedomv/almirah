import type { Viewer } from '../visibility/visibility.ts'

/**
 * The Viewer a signed-in Member is (HH-21).
 * shortcut: nobody is a Guardian yet. #38 fills `guardianOf` from the `guardian` table here, and nothing else has to change.
 */
export async function viewerOf(member: { personId: string; role: string }): Promise<Viewer> {
  return { personId: member.personId, role: member.role === 'full' ? 'full' : 'limited', guardianOf: [] }
}
