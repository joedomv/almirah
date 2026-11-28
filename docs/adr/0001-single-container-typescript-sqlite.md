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
- **Background jobs:** `@boringnode/queue` on SQLite via Kysely. It gives backoff, schedules stored in the database, and dedup, with no Redis.
- **Documents:** a folder on the mounted volume.
- **Backups:** rclone is bundled for off-server copies to any number of targets (Google Drive, B2, SFTP, USB disk…), always encrypted with rclone crypt. A nightly `VACUUM INTO` snapshot of SQLite plus the documents folder is pushed to every target (keep 7 daily, 4 weekly, 12 monthly). One documented restore command rebuilds a fresh server.
- **Google Drive:** a backup target and an import source, never the main document store.
- **No Python:** parsers we need (casparser, bank-email-parser) are ported to TypeScript or replaced by LLM extraction.

## Considered Options

- **Cloudflare Workers ($5/month):** rejected. Email Workers, D1 and Queues are Cloudflare-only, and a Worker can't reach a home Ollama.
- **Go:** rejected. No comparable AI SDK, and no shared types with the app.
- **Postgres:** rejected. A second container to run and upgrade, for no benefit at family scale.
- **Drizzle:** rejected for Kysely. Drizzle changes fast, and @boringnode/queue needs Kysely or Knex, so Drizzle would mean two query layers. Raw SQL loses checked types and makes the shared visibility filter easy to forget.
- **Hand-rolled jobs table plus croner:** kept as the fallback if `@boringnode/queue` (still 0.x) stalls.
- **Litestream:** an optional later upgrade for continuous backup. It only targets S3-style storage, so it isn't the baseline.

## Consequences

- Without Cloudflare Email Workers, bank emails are best forwarded by Gmail filter to a dedicated Almirah mailbox that the server polls over IMAP.
- Losing the backup encryption password makes every backup useless, so setup must make the owner store it.
- Plan on the better-sqlite3 driver. Whether boringnode works with `node:sqlite` is undocumented.
