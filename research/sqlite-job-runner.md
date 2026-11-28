# Which SQLite-backed job runner fits a single Node container?

Research for issue #17. Sources checked on **2026-11-28** (npm registry metadata, GitHub API, repo source and docs). Star and issue counts change; re-check before relying on them.

**Answer**

- **Recommendation: write a small `jobs` table in Almirah's own Drizzle schema (about 100-150 lines: claim, lease, retry with backoff) and use `croner` (MIT, zero dependencies) for the cron triggers that enqueue into it.** Copy liteque's claim design: `BEGIN IMMEDIATE`, compare-and-swap on an allocation id, lease expiry for crash recovery.
- **Best off-the-shelf option: `liteque`** (MIT, Drizzle + better-sqlite3, used in production by Karakeep). It has no backoff and no cron, and it brings its own pinned `drizzle-orm` and its own better-sqlite3 connection. So you would still wrap it and add croner, and you would be tied to better-sqlite3.
- Rejected: **plainjob** (no release since 2024-10, no retries), **sidequest** (LGPL, 192 packages, its docs call SQLite "not recommended for production", schedules kept only in memory), **@boringnode/queue** (needs Knex or Kysely next to Drizzle, Node ≥ 24, pre-1.0), **queuert** (strong design but one maintainer, 38 stars, no cron, about 4 MB).
- Almirah's load is a handful of jobs an hour, so throughput doesn't matter. What matters is crash recovery, catching up missed daily runs, and not coupling the job layer to a SQLite driver choice.

---

## 1. Comparison

| | **Hand-rolled + croner** | **liteque** 0.10.0 | **plainjob** 0.0.14 | **sidequest** 1.17.0 | **@boringnode/queue** 0.10.0 | **queuert** 0.18.0 |
|---|---|---|---|---|---|---|
| Retries / backoff | Yours to write (about 5 lines: `runAt = now + base·2^attempt`) | `numRetries`, but retries become available **immediately**. There's no backoff, only `RetryAfterError(delayMs)`, which doesn't count as an attempt [lq-src] | **None.** A thrown job is marked `failed` [pj-src] | Exponential/fixed backoff, snooze, fail [sq-readme] | Exponential, linear or fixed backoff; job timeout [bn-readme] | Retries with backoff; handler can reschedule [qt-sched] |
| Cron / scheduling | croner: cron with seconds, timezones, `protect` against overlap. In memory [croner] | Delayed jobs (`delayMs`) only. **No cron** | `queue.schedule(name, {cron})` plus delayed jobs [pj-readme] | `node-cron`, **in memory only, not persisted**, re-registered on each boot [sq-recurring] | Cron or interval schedules, stored in a schedules table [bn-readme] | **"Queuert has no cron syntax"**. Self-rescheduling chains instead [qt-sched] |
| Concurrency | Yours (a loop with N in flight) | `concurrency` option per Runner, plus poll interval and timeout [lq-src] | Polling worker; multi-process via `fork` [pj-readme] | Per-queue concurrency; jobs run in **worker threads** (piscina) inside a **forked child process** [sq-readme] | Workers, priorities, grouping | Workers; on SQLite all writes are serialized [qt-sqlite] |
| Crash recovery | Lease column (`lockedUntil`); expired `running` rows are claimable again | `expireAt` lease. Expired `running` jobs are reclaimed if attempts remain [lq-src] | `requeueTimedOutJobs(timeout)` (default 30 min) [pj-src] | "Automatic stale-job recovery" [sq-readme] | Job timeout; stalled handling | Leases; transactional completion [qt-readme] |
| Drizzle / driver fit | Native: same schema, same migrations, any driver Drizzle supports | Uses Drizzle internally, but `buildDBClient()` opens **its own better-sqlite3** connection and runs its own migrations. Depends on `drizzle-orm ^0.45.4` (a dependency, not a peer) [lq-npm] [lq-db] | Adapters for **better-sqlite3 and bun:sqlite**, no Drizzle [pj-readme] | **Knex** + `better-sqlite3 ^12` bundled in `@sidequest/sqlite-backend` [sq-npm] | Needs **Knex or Kysely** (peer). No Drizzle adapter [bn-npm] | Provider interface; docs list better-sqlite3, **node:sqlite**, bun:sqlite and **Drizzle**, Kysely, Prisma, Knex [qt-sqlite] |
| node:sqlite | Yes, via Drizzle's node:sqlite driver [drizzle] | No (better-sqlite3 peer `^13.0.3`) | No | No | Not documented | Yes |
| License | Croner MIT | MIT | MIT | **LGPL-3.0-or-later** | MIT | MIT |
| Last npm release | croner 11.0.1, 2026-11-14 | 2026-10-10 | **2024-10-13** | 2026-10-19 | 2026-11-12 | 2026-11-15 |
| Stars / open issues / contributors | croner 2,622 / 3 (issues+PRs) | 80 / 1 / 3 | 99 / 3 (+10 bot PRs) / human commits stop 2024-10-13 | 1,021 / 10 / 15 | 166 / 2 / 9 | 38 / 2 / **1** |
| Unpacked size | croner 198 kB | 69 kB | 87 kB | 86 kB meta-package + core/engine/backend/dashboard (dashboard alone 2.1 MB) | 1.08 MB | 3.87 MB + 460 kB adapter |
| Packages installed (lockfile count) | **1** (croner) | 7 (with better-sqlite3; includes drizzle-orm, zod, async-mutex) | 5 (with better-sqlite3) | **192** (with sqlite backend: express, knex, winston, piscina, ejs…) | 15 (with kysely) | 2 |
| Node engines | ≥ 18 | none declared | none declared | ≥ 22.6 | **≥ 24** | **≥ 24** |
| Typed | TS | TS, Zod validator per runner | TS | TS (Job classes) | TS | TS, end-to-end inferred chains |

Package counts come from `npm install --package-lock-only` into an empty project on 2026-11-28, counting entries in `package-lock.json`.

Also looked at and dropped:
- **bunqueue**: `engines: bun >=1.4`, Bun only [npm].
- **@zukhruf/sqlite-queue**: created 2026-10-26, 1 star, depends on `pg-boss` [npm].
- **better-queue-sqlite**: last release 2022-10, uses `sqlite3` [npm].
- **bree**: JavaScript, no persistence.
- **agenda**: MongoDB.
- **graphile-worker** and **pg-boss**: Postgres.

## 2. Notes per option

**liteque** ([repo](https://github.com/karakeep-app/liteque)). A small, readable TypeScript queue (about 10 source files). Its value is the claim logic in `queue.ts`:
- Selects one eligible row: `pending`, `pending_retry`, or `running` with `expireAt < now`.
- Does this inside `db.transaction(..., { behavior: "immediate" })`.
- Updates it with `WHERE id = ? AND allocationId = ?` (compare-and-swap) and a new `expireAt = now + timeoutSecs`.
- Completed jobs are deleted. Failed jobs are kept only when `keepFailedJobs` is set.

Recent commits are real fixes ("use begin immediate for the dequeue transaction" on 2026-08-31, "fix hold locks on poll, and fix leaking timers" on 2026-09-05). It is what Karakeep (30.9k stars) ships, in a separate `queue.db` file. Gaps for Almirah:
1. Retries without backoff. A failing IMAP or NAV fetch would retry right away unless the handler throws `RetryAfterError`.
2. No cron.
3. Tied to better-sqlite3 and to liteque's own Drizzle version.
4. Effectively one maintainer.

**plainjob** ([repo](https://github.com/justplainstuff/plainjob)). It has the right feature list (cron, delay, timeout requeue, cleanup), but no retries. Since 2024-10-13 there are only Renovate commits, and open issues include "Consider supporting libsql" (2024-11) and a question about job data for schedules (2025-08). Treat it as unmaintained.

**sidequest** ([repo](https://github.com/sidequestjs/sidequest)). The most complete feature set (dashboard, backoff, uniqueness, cron). But:
- The README says SQLite is "default - not recommended for production".
- The engine forks a child process and runs jobs in worker threads.
- Recurring schedules are "**in-memory** only: schedules are not persisted to the database".
- License is LGPL.
- 192 installed packages, with Knex alongside Drizzle.

That is too heavy for a family app.

**@boringnode/queue** ([repo](https://github.com/boringnode/queue)). Well built (backoff, cron in a schedules table, dedup, OpenTelemetry). It documents SQLite write locking ("Open one connection to the file per process"). But it needs Knex or Kysely as a second query layer next to Drizzle, it requires Node ≥ 24, and it is still 0.x.

**queuert** ([repo](https://github.com/kvet/queuert)). It is the only one with first-class Drizzle and node:sqlite support, and it commits enqueue and completion inside your own transaction. But it has a single contributor (586 commits, all theirs), 38 stars, and no cron. It is also a "job-chain library", more model than Almirah needs.

## 3. What hand-rolled looks like

Almirah's background work, from earlier research:
- **IMAP polling.** Better as a long-lived loop (IDLE or a poll timer) that enqueues one `parse-email` job per new message, keyed by Message-ID.
- **PDF and email parsing.** Jobs.
- **Daily NAV and price fetch.** About 3 HTTP GETs a day (see `research/indian-investments.md`).
- **Bill reminders.** Daily cron.

So the jobs table needs:
- **Columns:** `id, type, payload (json), status, runAt, attempts, maxAttempts, lockedUntil, lastError, idempotencyKey unique(type, key), createdAt`.
- **Claim:** in one `BEGIN IMMEDIATE`, `UPDATE jobs SET status='running', lockedUntil=now+lease, attempts=attempts+1 WHERE id=(SELECT id … WHERE runAt<=now AND (status='pending' OR (status='running' AND lockedUntil<now)) ORDER BY runAt LIMIT 1) RETURNING *`. SQLite supports `UPDATE … RETURNING` and Drizzle exposes `.returning()`. Because the database has a single writer, this is enough and you don't need a CAS column.
- **Fail:** if `attempts < maxAttempts`, set `status='pending', runAt = now + min(base·2^attempts, cap)`. Otherwise set `status='failed'`.
- **Cron:** croner `new Cron("0 7 * * *", { timezone: "Asia/Kolkata", protect: true }, () => enqueue("fetch-navs", {}, { idempotencyKey: dateSlot }))`. The idempotency key makes a double fire harmless.
- **Catch-up after downtime.** Croner keeps its state in memory, so a container that is down at 07:00 misses the run. On boot, enqueue any schedule whose last success is older than its previous slot. This also applies to sidequest's node-cron schedules.

This is about the same size as liteque's `queue.ts` + `runner.ts`. It works with whichever SQLite driver Almirah picks, it uses Almirah's own migrations, and it adds no dependency except croner.

## 4. Platform facts

- `node:sqlite` on Node v26.13.1 docs: "Stability: 1.2 - Release candidate". It no longer needs `--experimental-sqlite`, but it is "still experimental" [node-sqlite].
- Drizzle lists native support for "`libsql`, `node:sqlite` and `better-sqlite3`". Its node:sqlite examples use `drizzle-orm@rc`, so node:sqlite means using the Drizzle v1 RC line, while liteque pins `^0.45.4` [drizzle] [lq-npm].
- croner 11.0.1: zero dependencies, TS typings, `timezone`, `protect` (overrun protection), `catch`, pause/resume/stop, `nextRun()`/`nextRuns(n)`. Runs on Node ≥ 18 [croner].

## Sources

- [lq-npm]: https://registry.npmjs.org/liteque
- [lq-src]: https://github.com/karakeep-app/liteque/tree/main/src (`queue.ts`, `runner.ts`, `options.ts`, `types.ts`)
- [lq-db]: https://github.com/karakeep-app/liteque/blob/main/src/db.ts
- Karakeep liteque plugin: https://github.com/karakeep-app/karakeep/tree/main/packages/plugins/queue-liteque
- [pj-readme]: https://github.com/justplainstuff/plainjob#readme
- [pj-src]: https://github.com/justplainstuff/plainjob/tree/main/src (`queue.ts`, `worker.ts`)
- [sq-readme]: https://github.com/sidequestjs/sidequest#readme
- [sq-recurring]: https://github.com/sidequestjs/sidequest/blob/master/packages/docs/guide/jobs/recurring.md
- Sidequest backends: https://github.com/sidequestjs/sidequest/blob/master/packages/docs/production/backends.md
- [sq-npm]: https://registry.npmjs.org/@sidequest/sqlite-backend
- [bn-readme]: https://github.com/boringnode/queue#readme
- [bn-npm]: https://registry.npmjs.org/@boringnode/queue
- [qt-readme]: https://github.com/kvet/queuert#readme
- [qt-sched]: https://github.com/kvet/queuert/blob/main/docs/src/content/docs/guides/scheduling.mdx
- [qt-sqlite]: https://kvet.github.io/queuert/integrations/state-adapters/sqlite/
- [croner]: https://github.com/Hexagon/croner and https://registry.npmjs.org/croner
- [node-sqlite]: https://nodejs.org/api/sqlite.html
- [drizzle]: https://orm.drizzle.team/docs/get-started-sqlite
- [npm]: https://registry.npmjs.org/bunqueue, https://registry.npmjs.org/@zukhruf/sqlite-queue, https://registry.npmjs.org/better-queue-sqlite
- GitHub stats: `gh api repos/<owner>/<repo>` and `search/issues?q=repo:<r>+is:issue+is:open`, 2026-11-28.

## Facts later decisions depend on

- **No maintained SQLite queue on npm offers backoff, persisted cron, a Drizzle fit and a light footprint together.** Each one misses at least one of these. Pairing croner with a small owned table (or with liteque) is the lightweight option.
- **Cron in croner, sidequest and the hand-rolled design lives in memory.** Daily jobs need a catch-up check on boot, plus idempotency keys per schedule slot, so that downtime or a double fire stays safe.
- **The choice of SQLite driver is still open, and it decides which libraries qualify.** liteque, plainjob and sidequest need better-sqlite3 (a native addon, which matters for the Docker image). `node:sqlite` is still "Release candidate" and needs the Drizzle v1 RC. A hand-rolled table works with either.
- **SQLite allows one writer.** Keep the job runner in the same process as the app, with one connection, `BEGIN IMMEDIATE` for claims, and WAL mode plus a `busy_timeout`. If jobs ever move to a second process, the claim logic still holds, but you need a busy timeout on both connections.
- **IMAP is a long-lived loop, not a job.** It should enqueue one parse job per message, keyed by Message-ID, so a crash re-parses at most the messages still in flight.
- **License:** sidequest is LGPL-3.0-or-later. Every other candidate is MIT (node-cron is ISC).
