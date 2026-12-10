import { Hono } from 'hono'
import type { Core, SignedIn } from '../core.ts'
import type { Database } from '../db/open.ts'
import { NEW_SENDER } from '../sources/capturing.ts'
import type { Declaration, Writer } from '../visibility/visibility.ts'

/** The tables Review reads and writes. An Area that raises items adds these to its own tables' type. */
export type ReviewTables = Pick<Database, 'review_item' | 'capture'>

/**
 * How Review items are seen (APP-12): held for the Member they are meant for, who sees one only while they can see its
 * Capture. An item with no Member is seen by whoever sees its Capture.
 */
/**
 * Items that take one of their own answers and cannot be dismissed, as they would only come straight back: a suggested sender
 * (review finding 11), and Finance's "what was this for?" (CAT-13), which is asked for as long as the payment is unexplained.
 */
const ANSWERS_ONLY: Record<string, string> = {
  [NEW_SENDER]: 'Answer this suggestion: Track, Ignore or Ask later.',
  'finance.payee-question': 'Say what each payment was for.',
}

export const reviewTables: Record<string, Declaration> = {
  review_item: { inherits: 'capture', via: 'capture_id', heldFor: 'person_id', example: { kind: 'finance.no-account' } },
}

/**
 * Review (APP-11 to APP-14), mounted at `/api/review`: the Viewer's own items, for Notifications and its badge.
 * Each item opens the view of the Area its kind names, which decides it through the Area's own routes.
 */
export function reviewRoutes(core: Core) {
  return new Hono<SignedIn<ReviewTables>>()
    .use(core.signedIn<ReviewTables>())
    .get('/', async (c) => c.json({ items: await c.var.scoped.selectFrom('review_item').select(['id', 'kind']).orderBy('id').execute() }, 200))
    // Dismissed: the Capture is kept, set aside, and makes nothing. Someone else's item is answered as one that does not exist.
    .delete('/:id', async (c) => {
      const dismissed = await c.var.scoped.transaction(async (write) => {
        const item = await write.selectFrom('review_item').select(['id', 'capture_id', 'kind']).where('id', '=', c.req.param('id')).executeTakeFirst()
        if (!item || item.kind in ANSWERS_ONLY) return item && { answer: ANSWERS_ONLY[item.kind]! }
        await settled(write, item, 'ignored')
        return true
      })
      if (typeof dismissed === 'object') return c.json({ error: dismissed.answer }, 409)
      return dismissed ? c.body(null, 204) : c.json({ error: 'There is no Review item of yours with that id.' }, 404)
    })
}

/** A decided item goes, and its Capture says what became of it. A decision that raises a new item leaves it in Review. */
export async function settled(write: Writer<ReviewTables>, item: { id: string; capture_id: string }, status: 'merged' | 'review' | 'ignored') {
  await write.delete('review_item', item.id)
  await write.update('capture', item.capture_id, { status })
}
