import { Hono } from 'hono'
import type { Core, SignedIn } from '../core.ts'
import type { Database } from '../db/open.ts'
import type { Declaration } from '../visibility/visibility.ts'

/** The tables Review reads and writes. An Area that raises items adds these to its own tables' type. */
export type ReviewTables = Pick<Database, 'review_item' | 'capture'>

/**
 * How Review items are seen (APP-12): held for the Member they are meant for, who sees one only while they can see its
 * Capture. An item with no Member is seen by whoever sees its Capture.
 */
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
}
