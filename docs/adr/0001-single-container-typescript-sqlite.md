---
status: accepted
---

# One Docker container: TypeScript, SQLite, Kysely, no Cloudflare

Almirah runs as a single Docker container on any Linux box (home server, mini PC, Raspberry Pi, cheap VPS). There is no Cloudflare build: the owner wants no tight dependency on one vendor, something lightweight that's easy to maintain, and typed languages only. Two deployment targets would mean maintaining two sets of storage, job and email adapters.

## Decision

- **Runtime:** TypeScript on Node 24 LTS, so types are shared with the Expo app and the AI layer (Vercel AI SDK).
- **Server:** Hono. Its RPC client gives the app end-to-end types with no codegen.
- **Database:** one SQLite file. One server holds one Almirah, and a family's data is tiny.
- **Data access:** Kysely, with hand-written migrations. Every query is built from one shared visibility filter (Private, Almirah-owned, Guardian).
- **Untrusted PDFs** are the one exception to a single process (amended 2026-12-10, ticket #47): each is opened in a short-lived child process with a memory and a time limit (`core/documents/pdf.ts`), so a hostile file cannot exhaust or stall the server.
- **Background jobs:** a small jobs table of our own in the same SQLite file (`core/jobs`), run inside the server process: retries with backoff, schedules stored in the database, no Redis. (Amended 2026-12-09, ticket #40: the plan was `@boringnode/queue` on SQLite via Kysely. Version 0.10 does support Kysely on SQLite, but its `QueueManager` and `Worker` are one per process, and this server builds each Almirah from `createApp({ db })`, several to a process in tests. So the fallback below was used. The trade-off, as review put it: production runs one Almirah per process, so the singleton alone would not stop the library there; it stops the tests, which could instead have been isolated, one process per server. We chose to own about 150 lines of claim, lease and recovery logic, with its tests, over that test isolation and a pre-1.0 dependency. The cost: claims, leases, crash recovery and the attempt limit are ours to get right (`core/jobs/jobs.test.ts` covers two runners on one database, an expired claim, and a crash in the last try). Revisit if jobs need priorities, cron expressions or more than one process.) (Amended in the final review, health 2 to 5: the runner runs one job at a time, so every handler has a whole-run deadline well below its ten-minute health threshold, or a batch limit, and leaves the rest for a run queued behind other work. A Member job (`core.memberJob`) gets `late()` and may answer `more`; its next run starts from the Member after the last it reached.)
- **Documents:** a folder on the mounted volume.
- **Backups and redundancy:** rclone is bundled for off-server copies to any number of targets (Google Drive, B2, SFTP, USB disk…), always encrypted with rclone crypt.
  - **Documents:** files are immutable and stored by content hash. Each new document is copied to every target by a job within minutes. A missing or corrupt local file is fetched from a target and repaired, and a weekly scrub checks every hash against a target. (Amended 2026-12-12: the copy job runs every 5 minutes, the scrub every 7 days from when the server started.)
  - **Database:** a `VACUUM INTO` snapshot goes to every target every 24 hours, counted from when the server started, not at a set hour (amended 2026-12-12) (keep 7 daily, 4 weekly, 12 monthly). The plan was also to stream SQLite changes continuously with Litestream to one S3-style target (e.g. Backblaze B2). Continuous streaming (Litestream) is not built yet: backups are always encrypted before they leave the server, and a Litestream replica is not, unless it is given client-side encryption with a key of its own, which then needs a way to recover that key. Until both exist, the database leaves the server only in the nightly Snapshots (amended in #53's review).
  - **Disk:** a mirrored disk pair (RAID1 / ZFS mirror) is recommended in the setup docs, not required.
  - **Phones:** the apps cache pinned and recently viewed documents, so key documents open while the server is down.
  - **Restore:** one documented command rebuilds a fresh server.
- **Google Drive:** a backup target and an import source, never the main document store.
- **No Python:** parsers we need (casparser, bank-email-parser) are ported to TypeScript or replaced by LLM extraction. (Amended 2026-12-12: neither was ported. CAS statements are read by Almirah's own CDSL reader on pdf.js through `unpdf`, and bank alerts by Almirah's own rules, one per email format, written from real emails, with bank-email-parser only a reference; mail no rule reads goes to the hourly Parse fallback, ADR 0013.)

## Considered Options

- **Cloudflare Workers ($5/month):** rejected. Email Workers, D1 and Queues are Cloudflare-only, and a Worker can't reach a home Ollama.
- **Go:** rejected. No comparable AI SDK, and no shared types with the app.
- **Postgres:** rejected. A second container to run and upgrade, for no benefit at family scale.
- **Drizzle:** rejected for Kysely. Drizzle changes fast, and @boringnode/queue needed Kysely or Knex, so Drizzle would have meant two query layers. Raw SQL loses checked types and makes the shared visibility filter easy to forget.
- **Hand-rolled jobs table plus croner:** kept as the fallback if `@boringnode/queue` (still 0.x) stalls. Used from #40, without croner: every schedule so far is a fixed interval.
- **Daily-only backups:** rejected as the end state. They risk losing a day of data, and nothing can be viewed until a restore. Litestream only targets S3-style storage, so it would run alongside the snapshots rather than replace them. Daily-only is where v1 stands until Litestream's replica can be encrypted (see Backups above).
- **Documents stored primarily in Google Drive or S3:** rejected. Every view would depend on a remote API and its rate limits, and encrypted files can't be browsed in Drive anyway.

## Consequences

- Without Cloudflare Email Workers, the server reads each Member's Gmail directly through the Gmail API (see ADR 0005).
- Losing the backup encryption password makes every backup useless, so setup must make the owner store it.
- Plan on the better-sqlite3 driver. Whether boringnode works with `node:sqlite` is undocumented.
