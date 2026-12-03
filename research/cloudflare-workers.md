# Research: Almirah on Cloudflare Workers, costs and limits

Issue: #4. Prices and limits checked on **2026-11-26** against developers.cloudflare.com and the other primary sources linked below. Cloudflare changes these pages often, so check them again before you commit to anything.

**Answer**

- One family's usage fits inside the **Workers Free** quotas for requests, D1, R2, Queues and Cron. The thing that breaks first is the **10 ms CPU limit per invocation**. That rules out parsing PDFs or MIME emails on the server, so you'd budget for **Workers Paid at US$5/month**. All of this usage sits inside Paid's included quotas, so the bill stays at a flat $5.
- Receiving forwarded bank emails through **Email Routing + Email Workers** is free, but your domain has to use Cloudflare DNS, and none of this exists outside Cloudflare. **IMAP via `connect()`** works on port 993, and it's also the route that self-hosters can use.
- Calling an LLM costs almost no CPU time, because waiting on `fetch()` doesn't count. Your bill comes from the LLM provider, not from Cloudflare.
- For self-hosting, a **Hono app with storage behind interfaces** is the safer choice: Drizzle over SQLite or D1, S3/R2 or the filesystem for blobs, and IMAP for mail. The other option, **workerd in Docker**, only supports D1, R2, Queues and Cron behind `--experimental`, and it doesn't include email.
- A Hetzner CX23 costs about €5.99/month (EU only), roughly the same as Workers Paid, but you'd be running the box yourself. A home server costs only electricity, but you'd need a tunnel for remote access and you're responsible for backups.

## Assumed load (one family)

These are estimates, not measurements: 2 Members, about 3,000–5,000 transactions a year, a few hundred PDFs a year (statements, policies, reports) at about 0.2–2 MB each, a few hundred forwarded bank emails a year, and a few hundred app requests a day.

That works out to tens of MB of SQLite data a year, under 1 GB of documents a year, and well under 1,000 requests a day.

## Workers plans

| | Free | Paid |
|---|---|---|
| Price | $0 | $5/month minimum |
| Requests | 100,000/day | 10M/month included, then $0.30/M |
| CPU time | **10 ms per invocation** | 30M CPU-ms/month included, then $0.02/M. Default 30 s per invocation, up to 5 min |
| CPU, Cron Trigger | 10 ms | 30 s default / 5 min max. **15 min** for intervals of 1 hour or more |
| CPU, Queue consumer | 10 ms | 30 s default, 5 min max |
| Wall clock, Cron / Queue consumer | 15 min | 15 min |
| Wall clock, HTTP | No limit while the client stays connected | Same |
| Memory | 128 MB per isolate | 128 MB |
| Subrequests | 50 per request | 10,000 per request |
| Simultaneous outgoing connections | 6 | 6 |
| Cron Triggers | 5 per account | 1,000 per account |
| Script size | 64 MiB | 64 MiB |
| Request body | 100 MB (Free/Pro zone plan) | Same |

Static assets (the Expo web build) are "free and unlimited" on both plans.

Sources: [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/), [Workers limits](https://developers.cloudflare.com/workers/platform/limits/), [Static assets billing](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/).

**What breaks on Free:**

- The 10 ms CPU limit. PDF.js text extraction, decrypting password-protected PDFs, and parsing MIME emails with attachments are all pure JS CPU work. Expect them to take well over 10 ms for a real bank statement. That's my inference, not a benchmark, so a prototype should measure it.
- The 50-subrequest and 50-D1-query-per-invocation limits could also bite on batch imports.
- Everything else (requests, storage, rows) is two or more orders of magnitude below Free's limits at family scale.

## D1 (SQLite)

| | Free | Paid |
|---|---|---|
| Max database size | **500 MB** | **10 GB** |
| Storage per account | 5 GB | 1 TB |
| Rows read | 5M/day | 25B/month included, then $0.001/M |
| Rows written | 100k/day | 50M/month included, then $1.00/M |
| Storage | 5 GB total | 5 GB included, then $0.75/GB-month |
| Queries per Worker invocation | 50 | 1,000 |
| Max row / string / BLOB | 2 MB | 2 MB |
| Max SQL statement | 100 KB | 100 KB |
| Max bound parameters | 100 | 100 |
| Max columns per table | 100 | 100 |
| Max query duration | 30 s | 30 s |
| Time Travel (point-in-time restore) | 7 days | 30 days |

- **"Rows read" counts rows scanned, not rows returned.** A full-table scan of 5,000 rows counts as 5,000 reads. Indexes on filter columns keep usage low.
- There are no egress charges.
- Sources: [D1 limits](https://developers.cloudflare.com/d1/platform/limits/), [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/).

**What breaks:**

- Nothing on size. A family ledger is tens of MB, far below 500 MB.
- The 100-bound-parameter limit caps batch inserts at roughly 100/columns rows per statement. Chunk imports to stay under it.
- The 2 MB row limit means **documents go in R2, not D1**.

**Data location:**

- D1 offers location hints `wnam`, `enam`, `weur`, `eeur`, `apac` and `oc`. **There is no India location.**
- Jurisdictions are `eu`, `fedramp` and `us` only, and you can only set one when you create the database.
- For an India-first app, use `apac`. If Indian data residency becomes a requirement, Cloudflare can't currently meet it.
- Source: [D1 data location](https://developers.cloudflare.com/d1/configuration/data-location/).

## R2 (documents)

- **Free tier (Standard storage only):** 10 GB-month of storage, 1M Class A operations a month and 10M Class B operations a month. **Egress is free.**
- **Beyond the free tier:** $0.015/GB-month, $4.50 per million Class A and $0.36 per million Class B. Infrequent Access is $0.01/GB-month, but it has retrieval fees and no free tier.
- **You must check out an R2 subscription in the dashboard, even to use the free tier.** I assume this means adding a payment method.
- R2 has an S3-compatible API.
- Sources: [R2 pricing](https://developers.cloudflare.com/r2/pricing/), [R2 get started](https://developers.cloudflare.com/r2/get-started/).

For a family adding less than 1 GB of PDFs a year, R2 stays free for many years.

## Queues and Cron Triggers (background capture)

**Queues:**

- On the Free plan: 10,000 operations a day, with retention fixed at 24 hours.
- On Paid: 1M operations a month included, then $0.40/M. Retention is 4 days by default, up to 14 days.
- An operation is counted per 64 KB written, read or deleted. The maximum message size is 128 KB, so pass R2 keys in messages, not PDFs.
- A consumer gets 15 minutes of wall-clock time, 30 s of CPU by default and up to 5 min, and up to 100 messages per batch.
- Sources: [Queues pricing](https://developers.cloudflare.com/queues/platform/pricing/), [Queues limits](https://developers.cloudflare.com/queues/platform/limits/).

**Cron Triggers:**

- Schedules run in UTC, down to every minute. Free gets 5 per account.
- Changes take up to 15 minutes to propagate, and runs can be missed while that happens.
- Source: [Cron Triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/).

**What breaks:** On Free, consumers and cron jobs still get only 10 ms of CPU, so they can't do the parsing either.

## PDF parsing within the CPU and memory limits

- [unpdf](https://github.com/unjs/unpdf) ships a serverless PDF.js build and lists Cloudflare Workers as a supported runtime. It provides `extractText`. Its README doesn't mention password-protected PDFs. Many Indian bank statements are password-protected, so a prototype needs to check PDF.js decryption under the Workers CPU limit.
- On Paid, a 30 s to 5 min CPU budget is plenty for statement-sized PDFs.
- The real limit is the **128 MB memory per isolate**. Large scanned PDFs could hit it.
- There's no OCR here. A scanned PDF needs an LLM with vision, or OCR somewhere else.
- **Workers AI `toMarkdown`** is "free for most format conversions" and walks the PDF StructTree. The docs don't mention OCR or password-protected PDFs. Workers AI's free allowance is 10,000 neurons a day on both plans, with overage at $0.011 per 1,000 neurons on Paid only. This is Cloudflare-only, so it isn't portable.
- Sources: [Markdown conversion](https://developers.cloudflare.com/workers-ai/features/markdown-conversion/), [how it works](https://developers.cloudflare.com/workers-ai/features/markdown-conversion/how-it-works/), [Workers AI pricing](https://developers.cloudflare.com/workers-ai/platform/pricing/).

## Receiving forwarded bank emails

**Email Routing + Email Workers:**

- Email Routing is available on Free and Paid. "You must be using Cloudflare DNS", which means the Almirah domain's nameservers must point to Cloudflare. It sets up MX, SPF and DKIM records for you.
- Inbound messages can be at most **25 MiB**. You get 200 rules per domain and 200 destination addresses per account.
- The `email(message, env, ctx)` handler gets `from`, `to`, `headers`, `rawSize` and `raw` (a ReadableStream of the MIME message). It can `setReject`, `forward` or `reply`.
- Writing `raw` to R2 and queueing it for parsing is plain Worker code. The docs don't cover it directly.
- Email Workers run under the normal Workers CPU and memory limits. The docs warn that complex handlers on Free fail with `EXCEEDED_CPU`. **Pattern: in the handler, only stream `raw` into R2 and enqueue the key. Parse in a Queue consumer on Paid.**
- **Not portable.** Self-hosters off Cloudflare need another inbound path.
- Sources: [Email Routing](https://developers.cloudflare.com/email-routing/), [enable Email Routing](https://developers.cloudflare.com/email-routing/get-started/enable-email-routing/), [limits](https://developers.cloudflare.com/email-routing/limits/), [runtime API](https://developers.cloudflare.com/email-routing/email-workers/runtime-api/).

**IMAP over outbound TCP:**

- `connect()` supports TLS directly (`secureTransport: "on"`) and via STARTTLS. Only port 25 is blocked, along with Cloudflare IPs, private IPs and localhost. **IMAPS on 993 is allowed.** Source: [TCP sockets](https://developers.cloudflare.com/workers/runtime-apis/tcp-sockets/).
- `nodejs_compat` supports `node:net`, and `node:tls` partially. It's on by default for compatibility dates from August 2026. Source: [Node.js compatibility](https://developers.cloudflare.com/workers/runtime-apis/nodejs/).
- Whether a library such as imapflow runs unmodified is **unverified** and needs a prototype.
- Workers are invocation-based, so you can't hold a long-lived IMAP IDLE connection. **Poll from a Cron Trigger instead**: 15 min wall clock and up to 15 min CPU at hourly-or-longer intervals on Paid.
- You can only have 6 simultaneous outgoing connections per invocation.
- Storing Gmail app passwords or OAuth tokens is a security decision for a separate ticket.

## Calling cloud LLM APIs

- These are plain `fetch()` calls. **Waiting on the network doesn't count towards CPU time.** HTTP requests have no duration limit while the client stays connected, and Cron and Queue jobs get 15 minutes of wall clock.
- Each call uses one subrequest: 50 per invocation on Free, 10,000 on Paid.
- The only real cost is what the LLM provider charges. Cloudflare adds nothing.
- Source: [Workers limits, CPU time](https://developers.cloudflare.com/workers/platform/limits/#cpu-time).

## Can the same TypeScript run off Cloudflare?

**Option A: workerd in Docker**

- [workerd](https://github.com/cloudflare/workerd) is Apache-2.0. It's the open-source runtime behind Workers, and it's what Wrangler and Miniflare use locally.
- `workerd serve wrangler.jsonc` accepts a Wrangler config, but `kv_namespaces`, `r2_buckets`, `d1_databases`, `queues`, `triggers.crons` and `workflows` only work **with `--experimental`**.
- The README says it "is not a hardened sandbox". That's fine for your own code, but put it in a VM if you want defence in depth.
- The README doesn't mention Docker, so there's no documented official image. It's distributed through npm (`npx workerd`).
- It has no Email Routing equivalent, and versions are dated compatibility dates.
- Verdict: you *can* run the app this way, but the storage bindings are experimental and you'd get a Cloudflare-shaped app on a home server.

**Option B: portable Hono app with swappable adapters (recommended)**

- [Hono](https://hono.dev/docs/getting-started/basic) runs on Workers, Node.js, Bun, Deno and more. "The same code will work on any runtime, just with different entry points."
- **SQL:** [Drizzle](https://orm.drizzle.team/docs/connect-cloudflare-d1) supports D1 and also bun:sqlite and node:sqlite, so one SQLite schema covers both. Adapters: D1 on Cloudflare, a SQLite file on a home server.
- **Blobs:** an interface with an R2-binding adapter and an S3/MinIO or filesystem adapter. R2 is S3-compatible, so a single S3 client could also cover both.
- **Jobs:** Queues and Cron on Cloudflare, and an in-process scheduler plus a SQLite-backed job table on Node.
- **Inbound mail:** an Email Worker on Cloudflare, and IMAP polling everywhere, including Cloudflare.
- Bindings only exist on the `env` object inside Workers ([bindings](https://developers.cloudflare.com/workers/runtime-apis/bindings/)), so the domain code must never touch `env` directly. Only the adapters read it.

## Cost comparison (per month, one family)

| Option | Cost | Notes |
|---|---|---|
| Cloudflare Workers Free + R2 free tier | **$0** + domain | The 10 ms CPU limit blocks server-side PDF and email parsing. R2 needs a subscription checkout. |
| **Cloudflare Workers Paid** | **$5** flat + domain | All usage within included quotas. No servers to run. D1 has no India region. |
| Hetzner CX23 (2 vCPU, 4 GB, 40 GB) | **€5.99** excl. VAT, IPv4 included ([Hetzner](https://www.hetzner.com/cloud/cost-optimized)) | Listed in EU locations only. Hetzner also has Singapore, but Singapore pricing wasn't checked. You patch the box and do your own backups. |
| Oracle Cloud Always Free | **$0** | Up to 2 Arm OCPUs and 12 GB RAM, 200 GB block storage, 20 GB object storage. **Idle instances are reclaimed** if CPU, network and memory all stay under 20% for 7 days ([Oracle](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm)). A family app sits idle most of the time. |
| Home server or spare machine | Electricity (not estimated) | You need a tunnel or VPN for the phone to reach it from outside, plus off-site backups. The Expo app's server-of-truth is then only as available as your home internet. |

Not checked: domain registration prices, INR conversion and GST on the $5, and Cloudflare Tunnel or Tailscale pricing.

## Open questions for prototypes

1. Measure the CPU time and memory for unpdf on a real-sized, password-protected bank statement inside Workers.
2. Check whether imapflow or a similar IMAP library runs over `connect()` / `node:tls` under `nodejs_compat`.
3. Check whether the D1 `apac` primary gives acceptable latency from India.
