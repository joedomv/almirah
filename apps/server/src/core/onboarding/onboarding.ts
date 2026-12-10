import { Hono } from 'hono'
import { validator } from 'hono/validator'
import type { BackupState } from '../backups/backups.ts'
import type { Core, SignedIn } from '../core.ts'
import { newId } from '../db/id.ts'
import type { Database } from '../db/open.ts'
import type { Scoped, Viewer } from '../visibility/visibility.ts'

/**
 * One step of the "Get started" card (APP-24): where its work is done, and whether this Member has done it, worked out
 * from records that already exist, on every read. An Area adds its own with `core.gettingStarted` (ADR 0009).
 */
export interface Step<DB> {
  key: string
  title: string
  /** The screen that does the work: the card only links to it. */
  href: string
  state(scoped: Scoped<DB>, viewer: Viewer): Promise<{ done: boolean; detail: string }>
}

type Tables = Pick<Database, 'onboarding' | 'member' | 'person' | 'guardian' | 'gmail_connection' | 'tracked_sender' | 'document'>

/** Only a Member's own card: held for them, so no Guardian or anyone else sees it, and it goes when they leave. */
export const onboardingTables = {
  onboarding: { owner: 'person_id', private: 'private', heldFor: 'person_id', goesWithOwner: true, example: { dismissed: 0, skipped: '[]' } },
} as const

const plural = (n: number, one: string, many: string) => `${n.toLocaleString('en-IN')} ${n === 1 ? one : many}`

export interface OnboardingOptions {
  core: Core
  /** Where backups stand: the Almirah's own fact, the one every first Member sees alike. */
  backups: () => Promise<BackupState>
  /** Whether the Member's Gmail history is still loading (APP-30). */
  loadingHistory: (personId: string) => Promise<boolean>
  /** The Areas' steps, after the core's Sources steps (`core.gettingStarted`). */
  areaSteps: readonly Step<any>[]
}

/** `/api/onboarding`: the "Get started" card (APP-24 to APP-27, APP-30). */
export function onboardingRoutes({ core, backups, loadingHistory, areaSteps }: OnboardingOptions) {
  type S = Scoped<Tables>
  const ownConnection = (scoped: S, viewer: Viewer) =>
    scoped.selectFrom('gmail_connection').select(['status', 'handled']).where('person_id', '=', viewer.personId).executeTakeFirst()

  // The steps that set up the Almirah itself: the first Member's alone (APP-27).
  const setUp: Step<Tables>[] = [
    {
      key: 'backups',
      title: 'Set up backups',
      href: '/manage/backups',
      async state() {
        const state = await backups()
        if (state === 'ready') return { done: true, detail: 'A backup target is set up.' }
        if (state === 'later') return { done: false, detail: 'You chose "later". Choose a backup target, and confirm you saved the backup password.' }
        return { done: false, detail: 'Choose a backup target, and confirm you saved the backup password. No Source can be connected before.' }
      },
    },
    {
      key: 'invite',
      title: 'Invite the other Member',
      href: '/manage/people',
      async state(scoped, viewer) {
        const other = await scoped.selectFrom('member').select('id').where('personId', '!=', viewer.personId).where('left_at', 'is', null).executeTakeFirst()
        return other ? { done: true, detail: 'Another Member has joined.' } : { done: false, detail: 'Send an invite. This step is done when they join.' }
      },
    },
    {
      key: 'dependents',
      title: 'Add Dependents and their Guardians',
      href: '/manage/people',
      async state(scoped) {
        const guarded = await scoped.selectFrom('guardian').select('id').executeTakeFirst()
        return guarded ? { done: true, detail: 'A Dependent has a Guardian.' } : { done: false, detail: 'Add children or parents whose money you look after, and say who their Guardians are.' }
      },
    },
  ]
  const gmail: Step<Tables> = {
    key: 'gmail',
    title: 'Connect Gmail',
    href: '/manage/sources',
    async state(scoped, viewer) {
      const connection = await ownConnection(scoped, viewer)
      if (connection?.status === 'connected') return { done: true, detail: 'Your Gmail is connected.' }
      if (connection?.status === 'rejected') return { done: false, detail: 'Google refused your connection. Connect again.' }
      return { done: false, detail: 'Connect your Gmail. Only mail from Tracked senders is read.' }
    },
  }
  // Tracked senders are the Almirah's, changed by Full Members only (CAP-33).
  const senders: Step<Tables> = {
    key: 'senders',
    title: 'Confirm Tracked senders',
    href: '/manage/sources',
    async state(scoped) {
      const tracked = await scoped.selectFrom('tracked_sender').select('id').executeTakeFirst()
      return tracked ? { done: true, detail: 'Senders are Tracked.' } : { done: false, detail: 'Confirm the banks and other senders found in your mail.' }
    },
  }
  const later: Step<Tables>[] = [
    {
      key: 'pdf-passwords',
      title: 'PDF passwords',
      href: '/manage/documents',
      async state(scoped, viewer) {
        const locked = await scoped.selectFrom('document').select('id').where('owner_id', '=', viewer.personId).where('state', '=', 'locked').execute()
        return locked.length ? { done: false, detail: `${plural(locked.length, 'PDF needs', 'PDFs need')} a password.` } : { done: true, detail: 'No PDF of yours needs a password.' }
      },
    },
    {
      key: 'history',
      title: 'Load history',
      href: '/manage/sources',
      async state(scoped, viewer) {
        const connection = await ownConnection(scoped, viewer)
        if (connection?.status !== 'connected') return { done: false, detail: 'Starts when you connect Gmail.' }
        const handled = plural(connection.handled ?? 0, 'message', 'messages')
        return (await loadingHistory(viewer.personId)) ? { done: false, detail: `Loading in the background: ${handled} handled so far.` } : { done: true, detail: `Loaded: ${handled} handled.` }
      },
    },
  ]

  const stepsFor = async (scoped: S, viewer: Viewer): Promise<Step<Tables>[]> => {
    const sources = viewer.role === 'full' ? [gmail, senders] : [gmail]
    const steps = [...sources, ...areaSteps, ...later]
    if (viewer.role !== 'full') return steps
    // The first Member is the one who set up the Almirah: nobody joined before them. Ids are UUIDv7, in order of making (ADR 0008).
    const own = await scoped.selectFrom('member').select('id').where('personId', '=', viewer.personId).executeTakeFirstOrThrow()
    const earlier = await scoped.selectFrom('member').select('id').where('id', '<', own.id).executeTakeFirst()
    return earlier ? steps : [...setUp, ...steps]
  }

  const saved = async (scoped: S, viewer: Viewer) => {
    const row = await scoped.selectFrom('onboarding').select(['id', 'dismissed', 'skipped']).where('person_id', '=', viewer.personId).executeTakeFirst()
    const skipped: unknown = JSON.parse(row?.skipped ?? '[]')
    return { id: row?.id, dismissed: row?.dismissed === 1, skipped: Array.isArray(skipped) ? skipped.filter((key) => typeof key === 'string') : [] }
  }

  const card = async (scoped: S, viewer: Viewer) => {
    const { dismissed, skipped } = await saved(scoped, viewer)
    const steps = await Promise.all(
      (await stepsFor(scoped, viewer)).map(async ({ key, title, href, state }) => {
        const { done, detail } = await state(scoped, viewer)
        return { key, title, href, state: done ? ('done' as const) : skipped.includes(key) ? ('skipped' as const) : ('to do' as const), detail }
      }),
    )
    // APP-25: the card goes when every step is done (or skipped), or when the Member dismisses it.
    return { show: !dismissed && steps.some((step) => step.state === 'to do'), dismissed, steps }
  }

  return new Hono<SignedIn<Tables>>()
    .get('/', core.signedIn<Tables>(), async (c) => c.json(await card(c.var.scoped, c.var.viewer), 200))
    .patch(
      '/',
      core.signedIn<Tables>(),
      validator('json', (body: unknown, c) => {
        if (typeof body !== 'object' || body === null || Array.isArray(body)) return c.json({ error: 'Send a JSON object.' }, 400)
        const { dismissed, skipped }: Record<string, unknown> = { ...body }
        if (dismissed !== undefined && typeof dismissed !== 'boolean') return c.json({ error: 'dismissed is true or false.' }, 400)
        if (skipped !== undefined && !(Array.isArray(skipped) && skipped.every((key) => typeof key === 'string'))) return c.json({ error: 'skipped is a list of step keys.' }, 400)
        return { ...(dismissed !== undefined && { dismissed }), ...(skipped !== undefined && { skipped: skipped.filter((key) => typeof key === 'string') }) }
      }),
      async (c) => {
        const { scoped, viewer } = c.var
        const edit = c.req.valid('json')
        if (edit.skipped) {
          const keys = (await stepsFor(scoped, viewer)).map((step) => step.key)
          // APP-25, APP-26: backups is the one step that cannot be skipped.
          if (edit.skipped.includes('backups')) return c.json({ error: 'Backups cannot be skipped. Choose a backup target, or "later", in Manage → Backups.' }, 400)
          if (edit.skipped.some((key) => !keys.includes(key))) return c.json({ error: 'That is not one of your steps.' }, 400)
        }
        const patch = { ...(edit.dismissed !== undefined && { dismissed: edit.dismissed ? 1 : 0 }), ...(edit.skipped && { skipped: JSON.stringify([...new Set(edit.skipped)]) }) }
        const { id } = await saved(scoped, viewer)
        if (id) await scoped.update('onboarding', id, patch)
        else await scoped.insert('onboarding', { id: newId(), person_id: viewer.personId, private: 1, ...patch })
        return c.json(await card(scoped, viewer), 200)
      },
    )
}
