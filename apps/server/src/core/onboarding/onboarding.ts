import { Hono } from 'hono'
import { validator } from 'hono/validator'
import { backupStateOf } from '../backups/backups.ts'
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

type Tables = Pick<Database, 'onboarding' | 'member' | 'person' | 'guardian' | 'gmail_connection' | 'tracked_sender' | 'document' | 'backup_target' | 'almirah' | 'indmoney_connection'>

/** Only a Member's own card: held for them, so no Guardian or anyone else sees it, and it goes when they leave. */
export const onboardingTables = {
  onboarding: { owner: 'person_id', private: 'private', heldFor: 'person_id', goesWithOwner: true, example: { dismissed: 0, skipped: '[]' } },
} as const

const plural = (n: number, one: string, many: string) => `${n.toLocaleString('en-IN')} ${n === 1 ? one : many}`

export interface OnboardingOptions {
  core: Core
  /** Whether the backup password is set: a secret, so not a record to read through the scope. */
  passwordSet: () => Promise<boolean>
  /** Whether this Member's history is still loading on this connection of theirs (APP-30). Reads no other Member's work. */
  loadingHistory: (personId: string, connectionId: string) => Promise<boolean>
  /** The Areas' steps, after the core's Sources steps (`core.gettingStarted`). */
  areaSteps: readonly Step<any>[]
}

/** `/api/onboarding`: the "Get started" card (APP-24 to APP-27, APP-30). Every record it reads, it reads through the Viewer's scope. */
export function onboardingRoutes({ core, passwordSet, loadingHistory, areaSteps }: OnboardingOptions) {
  type S = Scoped<Tables>
  // The Member's own Gmail connection, read once for the steps of one request (review finding 12).
  const connections = new WeakMap<S, ReturnType<typeof readConnection>>()
  const readConnection = (scoped: S, viewer: Viewer) =>
    scoped.selectFrom('gmail_connection').select(['id', 'status', 'handled', 'history_failed']).where('person_id', '=', viewer.personId).executeTakeFirst()
  const ownConnection = (scoped: S, viewer: Viewer) => {
    const read = connections.get(scoped) ?? readConnection(scoped, viewer)
    connections.set(scoped, read)
    return read
  }

  // The steps that set up the Almirah itself: the first Member's alone (APP-27).
  const setUp: Step<Tables>[] = [
    {
      key: 'backups',
      title: 'Set up backups',
      href: '/manage/backups',
      async state(scoped) {
        const state = await backupStateOf(scoped, await passwordSet())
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
        // A Dependent is a Person who is no Member: a Limited Member with a Guardian is not one (review finding 10).
        const guarded = await scoped
          .selectFrom('guardian')
          .select('guardian.id')
          .where((eb) => eb.not(eb.exists(eb.selectFrom('member').select('member.id').whereRef('member.personId', '=', 'guardian.person_id'))))
          .executeTakeFirst()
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
        if (await loadingHistory(viewer.personId, connection.id)) return { done: false, detail: `Loading in the background: ${handled} handled so far.` }
        // A backfill of this connection that failed for good is not a loaded history (review finding 6).
        if (connection.history_failed) return { done: false, detail: 'Some of your history could not be loaded. Disconnect Gmail and connect it again to try again.' }
        return { done: true, detail: `Loaded: ${handled} handled.` }
      },
    },
  ]

  // HLD-23: last, as APP-24 lists it; every Member's, a Limited Member's too (HH-30). Their own connection only.
  const indmoney: Step<Tables> = {
    key: 'indmoney',
    title: 'Connect INDmoney',
    href: '/manage/sources',
    async state(scoped, viewer) {
      const connection = await scoped.selectFrom('indmoney_connection').select('status').where('person_id', '=', viewer.personId).executeTakeFirst()
      if (connection?.status === 'connected') return { done: true, detail: 'Your INDmoney is connected.' }
      if (connection?.status === 'rejected') return { done: false, detail: 'INDmoney no longer accepts your connection. Connect it again.' }
      return { done: false, detail: 'Optional: connect your INDmoney, and your holdings are checked against it once a day.' }
    },
  }
  const stepsFor = async (scoped: S, viewer: Viewer): Promise<Step<Tables>[]> => {
    const sources = viewer.role === 'full' ? [gmail, senders] : [gmail]
    const steps = [...sources, ...areaSteps, ...later, indmoney]
    if (viewer.role !== 'full') return steps
    // The first Member is the one who set up the Almirah: nobody joined before them. Ids are UUIDv7, in order of making (ADR 0008).
    const own = await scoped.selectFrom('member').select('id').where('personId', '=', viewer.personId).executeTakeFirstOrThrow()
    const earlier = await scoped.selectFrom('member').select('id').where('id', '<', own.id).executeTakeFirst()
    return earlier ? steps : [...setUp, ...steps]
  }

  const parsed = (row: { dismissed: number; skipped: string } | undefined) => {
    const skipped: unknown = JSON.parse(row?.skipped ?? '[]')
    return { dismissed: row?.dismissed === 1, skipped: Array.isArray(skipped) ? skipped.filter((key) => typeof key === 'string') : [] }
  }
  const savedRow = (read: Pick<S, 'selectFrom'>, viewer: Viewer) =>
    read.selectFrom('onboarding').select(['id', 'dismissed', 'skipped']).where('person_id', '=', viewer.personId).executeTakeFirst()

  const card = async (scoped: S, viewer: Viewer) => {
    const { dismissed, skipped } = parsed(await savedRow(scoped, viewer))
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
      // One change at a time: dismiss or reopen, or skip or un-skip one step, so a save never rewrites another step's skip (review finding 4).
      validator('json', (body: unknown, c) => {
        if (typeof body !== 'object' || body === null || Array.isArray(body)) return c.json({ error: 'Send a JSON object.' }, 400)
        const { dismissed, skip, unskip }: Record<string, unknown> = { ...body }
        if (dismissed !== undefined && typeof dismissed !== 'boolean') return c.json({ error: 'dismissed is true or false.' }, 400)
        if (skip !== undefined && typeof skip !== 'string') return c.json({ error: 'skip is a step key.' }, 400)
        if (unskip !== undefined && typeof unskip !== 'string') return c.json({ error: 'unskip is a step key.' }, 400)
        return { ...(dismissed !== undefined && { dismissed }), ...(skip !== undefined && { skip }), ...(unskip !== undefined && { unskip }) }
      }),
      async (c) => {
        const { scoped, viewer } = c.var
        const edit = c.req.valid('json')
        const step = edit.skip ?? edit.unskip
        if (step !== undefined) {
          // APP-25, APP-26: backups is the one step that cannot be skipped.
          if (edit.skip === 'backups') return c.json({ error: 'Backups cannot be skipped. Choose a backup target, or "later", in Manage → Backups.' }, 400)
          if (!(await stepsFor(scoped, viewer)).some((s) => s.key === step)) return c.json({ error: 'That is not one of your steps.' }, 400)
        }
        // Read and written in one transaction, the first row made in it too, so two saves at once both stay.
        await scoped.transaction(async (write) => {
          const row = await savedRow(write, viewer)
          const { skipped } = parsed(row)
          const next = edit.skip !== undefined ? [...new Set([...skipped, edit.skip])] : edit.unskip !== undefined ? skipped.filter((key) => key !== edit.unskip) : skipped
          const patch = { ...(edit.dismissed !== undefined && { dismissed: edit.dismissed ? 1 : 0 }), skipped: JSON.stringify(next) }
          if (row) await write.update('onboarding', row.id, patch)
          else await write.insert('onboarding', { id: newId(), person_id: viewer.personId, private: 1, ...patch })
        })
        return c.json(await card(scoped, viewer), 200)
      },
    )
}
