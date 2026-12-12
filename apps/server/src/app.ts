import { isDemo } from './core/demo.ts'
import { serveStatic } from '@hono/node-server/serve-static'
import { Hono } from 'hono'
import { sql } from 'kysely'
import * as finance from './areas/finance/register.ts'
import { ALMIRAH_TIME_ZONE, createCore, type LatestPrices } from './core/core.ts'
import type { Outbound } from './core/outbound.ts'
import { createDocuments, documentsRoutes, documentTables } from './core/documents/documents.ts'
import { migrations as coreMigrations } from './core/db/migrations/index.ts'
import type { Db } from './core/db/open.ts'
import { createJobs, type Jobs } from './core/jobs/jobs.ts'
import { devicesRoutes } from './core/people/devices.ts'
import { resetRoutes } from './core/people/reset-link.ts'
import { createAuth } from './core/people/auth.ts'
import { anyone, beforeEveryEndpoint, rolesDeclared, signInGate, webApp } from './core/people/roles.ts'
import { invitesRoutes } from './core/people/invites.ts'
import { leaveRoutes } from './core/people/leave.ts'
import { meRoutes, membersRoutes, peopleRoutes, peopleTables } from './core/people/routes.ts'
import { createVisibility, type Visibility } from './core/visibility/visibility.ts'
import { createSetup } from './setup/setup.ts'
import { secretsRoutes } from './core/secrets/routes.ts'
import type { Secrets } from './core/secrets/secrets.ts'
import { createCapturing } from './core/sources/capturing.ts'
import { historyLoading, sourcesRoutes, sourcesTables } from './core/sources/sources.ts'
import { indmoneyRoutes, indmoneyTables, type CrossChecks } from './core/sources/indmoney.ts'
import { onboardingRoutes, onboardingTables, type Step } from './core/onboarding/onboarding.ts'
import { discoveryTables } from './core/sources/discovery.ts'
import { reviewRoutes, reviewTables } from './core/review/review.ts'
import { backupPasswordSet, backupsRoutes, backupTables, createBackups, scheduleBackups, type Backups } from './core/backups/backups.ts'
import { dirname } from 'node:path'
import { createModels, type Models } from './core/ai/models.ts'
import { hourlyJob } from './core/sources/hourly.ts'
import { createModelJobs } from './core/ai/model-job.ts'
import { settingsRoutes, type Evaluate } from './core/ai/settings.ts'
import { askRoutes, askTables, createAskRegistry } from './core/ask/ask.ts'
import { proxyHeaders, trustedProxies } from './core/proxy.ts'
import { releaseOff, statusRoutes, type Release } from './core/status/status.ts'

/** Every migration: the core's and each Area's, in one sequence. Open the database with these. */
export const migrations = { ...coreMigrations, ...finance.migrations }

export interface AppOptions {
  db: Db
  /** Left out, the app makes its own. Tests pass one in to read the declarations. */
  visibility?: Visibility
  secrets: Secrets
  /** Where Documents' files are kept, by content hash (ADR 0001): `DATA_DIR/documents`. */
  documentsDir: string
  /** The folder holding the web app's built files. Left out, only the API is served. */
  clientDir?: string
  /** PUBLIC_URL from `.env`: the address Members reach the server on. Links and QR codes are built from it, else from each request (OPS-6). */
  publicUrl?: string
  /** TRUSTED_PROXY from `.env`: the proxies whose forwarded headers are believed (OPS-7). Left out, none are. */
  trustedProxy?: string
  /** The setup password from `.env` (HH-2). Left out, the server makes one and logs it. */
  setupPassword?: string
  /** Where a generated setup password is printed, when `.env` sets none (HH-2). */
  log?: (line: string) => void
  now?: () => number
  /** The Almirah's time zone, `TZ` from `.env` (OPS-6); Asia/Kolkata when left out. Periods such as "this month" are its own. */
  timeZone?: string
  /** The job runner. Left out, the app makes one that is never started, so `/healthz` says unavailable. */
  jobs?: Jobs
  /** How Google is reached (Gmail, OAuth). Tests pass a fake's. */
  googleFetch?: typeof fetch
  /** How INDmoney is reached (HLD-23): a Member's own connection, made only when they connect it. Tests pass a fake's. */
  indmoneyFetch?: typeof fetch
  /** The deadline of one Member's whole INDmoney check (review finding 6). Tests shorten it. */
  indmoneyCheckMs?: number
  /** Backups (OPS-14 to OPS-23). Left out, the app makes one with no master key, whose snapshots fail. */
  backups?: Backups
  /** The model each AI job uses (ASK-20). Left out, the default providers, with Ollama on this machine. */
  models?: Models
  /** Runs a Model trial's eval (ASK-23): `evalModel` from `eval/model-eval.ts`. Left out, a trial fails saying the server cannot run it. */
  evaluate?: Evaluate
  /** Whether a newer release exists (OPS-30). Left out, checks are off and GitHub is never contacted. */
  release?: (version: string) => Promise<Release>
  /** The server's requests for public market data (HLD-11), or null: `MARKET_DATA=off`. Left out, none are made. */
  outbound?: Outbound | null
}

export async function createApp({ db, secrets, documentsDir, visibility = createVisibility(db), clientDir, publicUrl: given, trustedProxy, setupPassword, log = console.log, now = Date.now, timeZone, jobs = createJobs({ db, now, log }), googleFetch = fetch, indmoneyFetch = fetch, indmoneyCheckMs, models = createModels({ db, secrets }), evaluate, release = releaseOff, outbound = null, backups = createBackups({ db, secrets, dataDir: dirname(documentsDir), keysDir: dirname(documentsDir), timeZone, now, log }) }: AppOptions) {
  const publicUrl = given === undefined ? undefined : originOf(given)
  const trusted = trustedProxies(trustedProxy)
  const auth = await createAuth(db, secrets, now, publicUrl)
  // What Areas and the routes that serve records are given: no database in it (HH-23).
  // The Areas' rules, which the Gmail fetch job runs on each message (CAP-16).
  const capturing = createCapturing()
  // A Document's file that is missing or damaged is fetched back from a backup target (OPS-21).
  const documents = createDocuments({ dir: documentsDir, secrets, recover: backups.fetch })
  const modelJobs = createModelJobs({ db, visibility, models, jobs, log, now, secrets, outbound })
  // The tools Areas give Ask (ASK-5).
  const asking = createAskRegistry()
  // The Areas' steps on the "Get started" card (APP-24).
  const steps: Step<any>[] = []
  // The day of the newest price, as the Area that keeps prices reads it (OPS-35).
  const prices: LatestPrices = {}
  // How the Area that keeps Holdings compares a Member's INDmoney holdings (HLD-24).
  const crossChecks: CrossChecks = {}
  const core = createCore({ db, auth, visibility, now, capturing, documents, timeZone, modelJobs, asking, steps, prices, crossChecks })
  core.declare(peopleTables)
  core.declare(sourcesTables)
  core.declare(discoveryTables)
  core.declare(reviewTables)
  core.declare(documentTables)
  core.declare(backupTables)
  core.declare(askTables)
  core.declare(onboardingTables)
  core.declare(indmoneyTables)
  // APP-26: whether a Full Member has chosen a backup target or "later": no Source is connected, nothing uploaded, before.
  const backupsChosen = async () => (await backups.state()) !== 'none'
  // Review finding 1: whether this is a demo Almirah, read at each request; only `almirah demo` sets it, with the server stopped.
  const demo = () => isDemo(db)
  await scheduleBackups(jobs, backups)
  // CAP-21: the mail no rule read, once an hour.
  await hourlyJob({ db, visibility, capturing, models, jobs, log, now })
  // The Areas (ADR 0009), registered before the app is built, so the model jobs they define are scheduled at every start.
  const financeRoutes = finance.register(core)
  await modelJobs.schedule()
  // Read once at start, so the route below holds a string and not the database (HH-23).
  const { value: version } = await db.selectFrom('meta').select('value').where('key', '=', 'server_version').executeTakeFirstOrThrow()
  const app = new Hono()
    // HH-32: first, so an endpoint that declares no role refuses every request.
    .use('*', rolesDeclared)
    // OPS-7: forwarded headers are believed from a TRUSTED_PROXY only, before any handler reads an address or builds a link.
    .use('*', beforeEveryEndpoint(proxyHeaders(trusted, publicUrl)))
    // OPS-34: no sign-in, and the body reveals nothing.
    .get('/healthz', anyone, async (c) => {
      if (!jobs.alive()) return c.text('unavailable', 503)
      try {
        await sql`select 1`.execute(db)
        return c.text('ok')
      } catch {
        return c.text('unavailable', 503)
      }
    })
    .get('/api/version', anyone, async (c) => c.json({ version, demo: await demo() }))
    .route('/', await createSetup({ db, auth, secrets, publicUrl, setupPassword, log, now }))
    .on(['GET', 'POST'], '/api/auth/*', signInGate(auth), (c) => auth.handler(c.req.raw))
    .route('/api/me', meRoutes(core, auth, demo))
    .route('/', resetRoutes({ db, auth, publicUrl, now }))
    .route('/api/devices', devicesRoutes(db, auth))
    .route('/api/secrets', secretsRoutes(secrets, auth))
    .route('/api/invites', invitesRoutes({ db, auth, publicUrl, now }))
    .route('/api/people', peopleRoutes(core))
    .route('/api/members', membersRoutes(core))
    .route('/api/members', leaveRoutes({ core, db, visibility, documents }))
    .route('/api/review', reviewRoutes(core))
    .route('/api/sources/indmoney', await indmoneyRoutes({ db, core, visibility, secrets, jobs, fetch: indmoneyFetch, publicUrl, log, now, backupsChosen, demo, crossChecks, checkMs: indmoneyCheckMs, sessionOf: async (headers) => (await auth.api.getSession({ headers }))?.user.personId }))
    .route('/api/sources', await sourcesRoutes({ db, core, capturing, visibility, secrets, jobs, documents, models, googleFetch, publicUrl, log, now, backupsChosen, demo }))
    .route('/api/backups', backupsRoutes({ core, db, visibility, secrets, backups, timeZone: timeZone ?? ALMIRAH_TIME_ZONE }))
    .route('/api/documents', documentsRoutes({ core, db, visibility, documents, secrets, backupsChosen, demo }))
    .route('/api/ask', askRoutes({ core, models, registry: asking }))
    .route('/api/settings', settingsRoutes({ db, core, models, secrets, jobs, now, evaluate }))
    .route('/api/onboarding', onboardingRoutes({ core, passwordSet: () => backupPasswordSet(secrets), loadingHistory: historyLoading(jobs), areaSteps: steps }))
    .route('/api/status', statusRoutes({ core, jobs, backups, version, demo, dataDir: dirname(documentsDir), release, latestPrices: async (scoped) => (prices.read ? prices.read(scoped) : null), timeZone: timeZone ?? ALMIRAH_TIME_ZONE }))
    // The Areas (ADR 0009). This file and `main.ts` are the composition root: nothing else names an Area.
    .route('/api/finance', financeRoutes)

  if (clientDir) {
    app.use('*', webApp, serveStatic({ root: clientDir }))
    // The web app is a single page: unknown paths get its index.
    app.get('*', webApp, serveStatic({ root: clientDir, path: 'index.html' }))
  }
  return app
}

/** The origin of PUBLIC_URL. Anything but an http or https address stops the start. */
function originOf(publicUrl: string): string {
  const url = URL.parse(publicUrl)
  if (url?.protocol !== 'https:' && url?.protocol !== 'http:') throw new Error(`PUBLIC_URL must be an http or https address, such as https://almirah.example.ts.net, not "${publicUrl}".`)
  return url.origin
}

export type AppType = Awaited<ReturnType<typeof createApp>>
