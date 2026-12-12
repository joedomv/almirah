import { sql, type Kysely } from 'kysely'
import { expect, test } from 'vitest'
import { newId } from './core/db/id.ts'
import type { Declaration, Viewer } from './core/visibility/visibility.ts'
import { hdfcUpiDebit } from './areas/finance/parsers/hdfc-upi-debit.ts'
import { billsDaily } from './areas/finance/bills-daily.ts'
import { iciciCardPayment } from './areas/finance/parsers/icici-card-payment.ts'
import { capturing } from './areas/finance/proposed.ts'
import { questioned } from './areas/finance/questions.ts'
import { shifted } from './areas/finance/parsers/alert.ts'
import { addressOf } from './core/sources/capturing.ts'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { viewerOf } from './core/people/viewer.ts'
import { hdfcSavings, madeUpHdfcStatement } from './areas/finance/statements/hdfc-savings.ts'
import { indmoneyUsBuy } from './areas/finance/parsers/indmoney-us-buy.ts'
import { cdslCasPages, connectIndmoney, createFakeGoogle, createFakeIndmoney, fakeAsker, jsonInit, madeUpPdf, startSignedIn, startWithAlerts } from './test-support.ts'

// The privacy suite (HH-25, acceptance 5). It finds every table and every endpoint by itself, and FAILS when it meets
// one it has not been told how to test. A later ticket therefore cannot add a table or a route that it silently skips:
//   - a new table needs a visibility declaration with an `example`, or a line in `undeclaredOnPurpose` below;
//   - a new route that is not a plain GET needs a line in `fixtures` (a request that reaches its handler) or in `exempt`.
//
// The story: two servers, the same in every way but one. On the second, Asha owns a Private record in every table that
// can hold one. Ravi, another Full Member, sends both servers the same requests and must get the same answers.

// Tables nothing may read through `scoped(viewer)`, each with the reason it has no declaration.
const undeclaredOnPurpose: Record<string, string> = {
  kysely_migration: 'the migration tool\'s own',
  kysely_migration_lock: 'the migration tool\'s own',
  meta: 'Almirah-wide settings, no record of anyone\'s: the server version and demo flag (/api/version, Status), the last release check (Status, OPS-30), and the AI spend cap and models priced at the dearest rate (AI settings, ASK-24)',
  secret: 'encrypted secrets, reached only through the Secrets module (ADR 0007)',
  session: 'sign-in: better-auth and Devices, each Member their own',
  credential: 'sign-in: password hashes, better-auth only',
  verification: 'sign-in: reset links, better-auth only',
  totp: 'sign-in: second factors, better-auth only',
  passkey: 'sign-in: second factors, better-auth only',
  invite: 'sign-in: invites, the People module only',
  job: 'the job runner\'s queue: names, payloads and errors. Status shows a Full Member which jobs failed and their tries, the Almirah\'s and those for them or their Dependants, never a payload or error (OPS-35); Sources shows a Member only whether their own history is still loading (APP-30)',
  job_schedule: 'the job runner\'s schedules',
  message_seen: 'the Gmail fetch job\'s bookkeeping: which Message-IDs it has handled',
  ai_job: 'the model each AI job uses (ASK-20): an Almirah-wide setting read by the server\'s jobs, not a record',
  model_trial: 'a model a Full Member chose, waiting on its eval (ASK-23): an Almirah-wide setting, not a record',
  model_usage: 'what cloud models cost each day, per job (ASK-24): Almirah-wide totals, not a record',
  model_hold: 'cloud calls admitted under the cap and not yet counted (ASK-24): the cap\'s bookkeeping, not a record',
  document_copy: 'the backup jobs\' bookkeeping: which files each target already holds (OPS-17)',
}

// Routes the suite does not send, each with the reason.
const exempt: Record<string, string> = {
  'GET /setup': 'closed for good once the first Member exists (HH-5)',
  'POST /setup': 'closed for good once the first Member exists (HH-5)',
  'ALL /setup': 'closed for good once the first Member exists (HH-5)',
  'GET /api/auth/*': "better-auth's own endpoints, over the sign-in tables, which have no declaration",
  'POST /api/auth/*': "better-auth's own endpoints, over the sign-in tables, which have no declaration",
  'POST /api/invites/accept': 'answers a person with no session, from the invite table alone',
  'DELETE /api/invites/:id': 'acts on the invite table alone, which has no declaration',
  'DELETE /api/devices/:id': "acts on the Member's own sessions alone",
  'POST /reset-password': 'answers a person with no session, from a reset link alone',
}

// For each route that changes something: a request that reaches its handler. A path parameter is filled with the id of
// each of Asha's Private records in turn, unless `path` names something else. `ignore` lists answer fields that are random.
// `last` sends it after everything else, the second round of reads included: for a request that ends the session.
// `path` and `body` may be functions of `Here`, for what differs between the two servers: Asha's Person, and the id of
// each table's open example record. A list of `path`s sends each of them.
type Here = { seen: string | undefined; suggested: string | undefined; asked: string | undefined; asha: Viewer; meera: string; ids: Record<string, string>; proposed: string | undefined; reviews: string[]; held: string[]; almirahs: string[]; named: string | undefined; merged: { transaction: string; capture: string } | undefined; unpaired: { debit: string; credit: string } | undefined; spares: { category: string[]; payee: string[]; bill: string[]; suggestion: string[]; snapshot: string[]; trial: string[]; untried: string[] }; billed: string | undefined; statement: string | undefined; unread: string | undefined; always: { account: string; id: string }; usTicker: string | undefined; privateTicker: string | undefined; usAccount: string | undefined; crossCheck: string | undefined }
const fixtures: Record<string, { path?: string | ((here: Here) => string) | ((here: Here) => string)[]; body: unknown; ignore?: string[]; last?: true }> = {
  // Ravi leaves on both servers, and Asha too on hers: Meera stays a Full Member, so neither is the last one.
  // The digest of the archive as it stands, and every shared record handed to the Almirah (HH-27, HH-28).
  'POST /api/members/me/leave': {
    body: async (_here: Here, get: (path: string) => Promise<any>) => {
      const { digest, shared } = await get('/api/members/me/archive')
      return { digest, owners: Object.fromEntries(shared.map((record: { id: string }) => [record.id, null])) }
    },
    ignore: ['leftAt'],
    last: true,
  },
  // The digest hashes the records' ids, which differ between the servers; the records themselves are compared.
  'GET /api/members/me/archive': { body: undefined, ignore: ['digest'] },
  'POST /api/finance/accounts': { body: { name: 'Made-up cash', kind: 'cash', currency: 'INR', ownerId: null, balanceMinor: 100 } },
  'PATCH /api/finance/accounts/:id': { body: { name: 'Made-up new name' } },
  // TXN-39: a value by hand for the open example Account, dated before today.
  // HLD-17: a cost for the example Holding's units its example Transaction does not explain.
  // HLD-7: Asha's buy email naming a company, on both servers, waits for her to say its ticker; an opening position on her
  // Private US stocks Account it made. On the second server only, a second such question of hers: Ravi asks for both, so an
  // answer that told an item he may not read from one that does not exist would show (final review, privacy 11).
  'GET /api/finance/investments/review/:id': { path: [(here: Here) => `/api/finance/investments/review/${here.usTicker}`, (here: Here) => `/api/finance/investments/review/${here.privateTicker}`], body: undefined },
  'POST /api/finance/investments/review/:id': { path: (here: Here) => `/api/finance/investments/review/${here.usTicker}`, body: { ticker: 'MURB' } },
  'POST /api/finance/holdings/opening': { body: (here: Here) => ({ accountId: here.usAccount, ticker: 'MUPX', units: '1.5', onDate: '2026-01-15' }), ignore: ['id'] },
  // Review findings 3, 14: units of the example Holding, which is a statement's: refused (409), but the handler is reached.
  'POST /api/finance/holdings/:id/confirm': { path: (here: Here) => `/api/finance/holdings/${here.ids.holding}/confirm`, body: { units: '150.000', onDate: '2026-01-01' } },
  // HLD-6: the open example Holding's history, which Ravi sees, beside Asha's Private Transaction of the same Instrument on
  // her Private example Account (second server only): a history that lost its Account filter would differ. And her Private one.
  'GET /api/finance/holdings/:id/transactions': { path: [(here: Here) => `/api/finance/holdings/${here.ids.holding}/transactions`, () => `/api/finance/holdings/${privateIds.holding}/transactions`], body: undefined },
  'PUT /api/finance/holdings/:id/cost': { path: (here: Here) => `/api/finance/holdings/${here.ids.holding}/cost`, body: { units: '146.858407', onDate: '2026-01-01', amountMinor: 1_234_567 } },
  'POST /api/finance/accounts/:id/snapshots': { body: { onDate: '2026-01-02', amountMinor: 12_345 }, ignore: ['id'] },
  // Review finding 13: the open example value, entered by hand, corrected to what it was; a spare one deleted.
  'PATCH /api/finance/accounts/:id/snapshots/:snapshotId': { path: (here: Here) => `/api/finance/accounts/${here.ids.account}/snapshots/${here.ids.balance_snapshot}`, body: { amountMinor: 987_654 } },
  'DELETE /api/finance/accounts/:id/snapshots/:snapshotId': { path: (here: Here) => `/api/finance/accounts/${here.ids.account}/snapshots/${here.spares.snapshot.shift()}`, body: {} },
  // The Account proposed from the alert in Asha's inbox, on the server that has it (TXN-8).
  'POST /api/finance/accounts/:id/confirm': { path: (here: Here) => `/api/finance/accounts/${here.proposed}/confirm`, body: { name: 'Made-up confirmed savings', ownerId: null, private: false } },
  // Asha's two Review items, on the server that has them (APP-12): she decides one and dismisses the other.
  'GET /api/finance/review/:id': { path: (here: Here) => `/api/finance/review/${here.reviews[0]}`, body: undefined },
  // CAT-13: Asha's question about her payment to a person, on both servers.
  'GET /api/finance/review/:id/questions': { path: (here: Here) => `/api/finance/review/${here.asked}/questions`, body: undefined },
  'POST /api/finance/review/:id': { path: (here: Here) => `/api/finance/review/${here.reviews[0]}`, body: (here: Here) => ({ accountId: here.named ?? 'made-up-account' }) },
  'DELETE /api/review/:id': { path: (here: Here) => `/api/review/${here.reviews[1]}`, body: {} },
  // A CAS of Asha's that does not add up, on both servers: read again, it is still unread, and nothing shared changes (HLD-10).
  'POST /api/finance/statements/review/:id': { path: (here: Here) => `/api/finance/statements/review/${here.unread ?? 'made-up-item'}`, body: { choice: 'retry' } },
  'PATCH /api/finance/transactions/:id': { body: { notes: 'Made-up note' } },
  // The Transaction of Asha's proposal, which her first alert, arriving twice, made from two Captures (TXN-15).
  'POST /api/finance/transactions/:id/unmerge': { path: (here: Here) => `/api/finance/transactions/${here.merged?.transaction}/unmerge`, body: (here: Here) => ({ captureId: here.merged?.capture ?? 'made-up-capture' }) },
  // Two Transactions no rule paired, one on Asha's Private Account, on the server that has them: she links them (TXN-20).
  'POST /api/finance/transfers': { body: (here: Here) => ({ debitId: here.unpaired?.debit ?? 'made-up-debit', creditId: here.unpaired?.credit ?? 'made-up-credit' }), ignore: ['id'] },
  // Asha's Private Transfer, among her Private records, unlinked (TXN-20).
  'DELETE /api/finance/transfers/:id': { body: {} },
  'GET /api/finance/transactions': { path: (here: Here) => `/api/finance/transactions?accountId=${here.ids.account}`, body: undefined },
  // Meera too, so Asha is never a Dependent's only Guardian and can leave at the end.
  'POST /api/people': { body: (here: Here) => ({ name: 'Made-up Dependent', guardians: [here.asha.personId, here.meera] }), ignore: ['id'] },
  'PATCH /api/people/:id': { path: (here: Here) => `/api/people/${here.ids.person}`, body: { relationship: 'made-up cousin' } },
  'PUT /api/people/:id/guardians': { path: (here: Here) => `/api/people/${here.ids.person}/guardians`, body: (here: Here) => ({ guardians: [here.asha.personId] }) },
  'PATCH /api/members/:id/role': { path: (here: Here) => `/api/members/${here.asha.personId}/role`, body: { role: 'full' } },
  'POST /api/invites': { body: { server: 'https://almirah.example.test', role: 'full' }, ignore: ['link', 'qr'] },
  'POST /api/reset-links': { body: { email: 'asha@example.test' }, ignore: ['link'] },
  'POST /api/sources/gmail/connect': { body: {}, ignore: ['url'] },
  'POST /api/sources/gmail/confirm': { body: {} },
  'DELETE /api/sources/gmail/pending': { body: {} },
  'DELETE /api/sources/gmail': { body: {} },
  // HLD-23: each Member's own INDmoney; Asha has an account waiting for her confirm, as with Gmail.
  'POST /api/sources/indmoney/connect': { body: {}, ignore: ['url'] },
  'POST /api/sources/indmoney/confirm': { body: async (_here: Here, get: (path: string) => Promise<any>) => ({ attempt: (await get('/api/sources/indmoney')).pending }) },
  'DELETE /api/sources/indmoney/pending': { body: {} },
  'DELETE /api/sources/indmoney': { body: {} },
  // HLD-28: Asha's own finding, a fund INDmoney lists that she holds nowhere in the Almirah.
  'POST /api/finance/cross-checks/:id': { path: (here: Here) => `/api/finance/cross-checks/${here.crossCheck}`, body: { targetId: null } },
  'POST /api/sources/senders': { body: { address: 'made-up-shop.example', area: 'finance' } },
  // The one disclosure decided on (CAP-23, review finding 4): how many of a Tracked sender's subjects other Full Members'
  // inboxes had, as a count. The subjects themselves are compared: Ravi is shown only his own inbox's.
  'GET /api/sources/senders': { body: undefined, ignore: ['fromOthers'] },
  // A sender discovery suggested to Asha from her own inbox (CAP-27); she answers Ask later. And her own switch (CAP-28).
  'GET /api/sources/discovered/:id': { path: (here: Here) => `/api/sources/discovered/${here.suggested}`, body: undefined },
  'POST /api/sources/discovered/:id': { path: (here: Here) => `/api/sources/discovered/${here.suggested}`, body: { answer: 'later' } },
  'PUT /api/sources/discovery': { body: { on: true } },
  'PATCH /api/sources/verdicts/:id': { path: (here: Here) => `/api/sources/verdicts/${here.seen ?? here.ids.subject_verdict}`, body: { verdict: 'ignore' } },
  // A fresh form each time: the same made-up PDF, uploaded by whoever sends it.
  'POST /api/documents': { body: () => upload(uploadedPdf, 'made-up.pdf') },
  // The password of the locked PDF Asha uploaded on both servers.
  'POST /api/documents/passwords': { body: { password: 'made-up-pass' } },
  // APP-21: a pin is the sender's own; pinning one of Asha's Private Documents is refused as if it did not exist.
  'PUT /api/documents/:id/pin': { body: {} },
  'DELETE /api/documents/:id/pin': { body: {} },
  'DELETE /api/finance/accounts/:id/always/:alwaysId': { path: (here: Here) => `/api/finance/accounts/${here.always.account}/always/${here.always.id}`, body: {} },
  // CAT-5, CAT-11: the shared list. A Category or Payee deleted or merged away is gone, so each sender takes a spare of its own.
  'POST /api/finance/categories': { body: { name: 'Made-up added' }, ignore: ['id'] },
  'PATCH /api/finance/categories/:id': { path: (here: Here) => `/api/finance/categories/${here.ids.category}`, body: { name: 'Made-up renamed' } },
  'DELETE /api/finance/categories/:id': { path: (here: Here) => `/api/finance/categories/${here.spares.category.shift()}`, body: {} },
  // CAT-4: the example Payee, which no Transaction names, so every Full Member sees it.
  'PATCH /api/finance/payees/:id': { path: (here: Here) => `/api/finance/payees/${here.ids.payee}`, body: { name: 'Made-up renamed payee' } },
  'POST /api/finance/bills': { body: (here: Here) => ({ accountId: here.ids.account, name: 'Made-up water', every: 'month', expectedMinor: 30_000, dueOn: '2026-03-20' }), ignore: ['id'] },
  'PATCH /api/finance/bills/:id': { path: (here: Here) => `/api/finance/bills/${here.ids.bill}`, body: { name: 'Made-up renamed bill' } },
  'DELETE /api/finance/bills/:id': { path: (here: Here) => `/api/finance/bills/${here.spares.bill.shift()}`, body: {} },
  'POST /api/finance/bills/suggestions/:id/confirm': { path: (here: Here) => `/api/finance/bills/suggestions/${here.spares.suggestion.shift()}/confirm`, body: { dueOn: '2026-03-20' } },
  'POST /api/finance/bills/suggestions/:id/dismiss': { path: (here: Here) => `/api/finance/bills/suggestions/${here.spares.suggestion.shift()}/dismiss`, body: {} },
  'PATCH /api/finance/cycles/:id': { path: (here: Here) => `/api/finance/cycles/${here.ids.cycle}`, body: { status: 'skipped' } },
  'POST /api/finance/payees/:id/merge': { path: (here: Here) => `/api/finance/payees/${here.spares.payee.shift()}/merge`, body: (here: Here) => ({ into: here.ids.payee }) },
  'POST /api/backups/later': { body: {} },
  // The backup password is set once (OPS-16), so Ravi, who goes first, leaves out saying he saved it and is refused;
  // Asha's request then sets it.
  'POST /api/backups/password': { body: async (_here: Here, get: (path: string) => Promise<any>) => ({ password: 'made-up backup words', saved: (await get('/api/me')).member.email === 'asha@example.test' }) },
  'POST /api/backups/targets': { body: { name: 'Made-up USB disk', folder: '/made-up/folder', config: 'type = local' }, ignore: ['id'] },
  'DELETE /api/backups/targets/:id': { path: (here: Here) => `/api/backups/targets/${here.ids.backup_target}`, body: {} },
  // Started in the background, where it fails: the test servers have no rclone.
  'POST /api/backups/run': { body: {} },
  'PUT /api/secrets/:name': { path: '/api/secrets/anthropic-api-key', body: { value: 'made-up-' + 'provider-key' } },
  // Ask (ASK-1, ASK-17, ASK-18): each world's fake model sums the year by Account, with rows, then answers in words.
  'POST /api/ask': { body: { question: 'Made-up question: what did we spend this year?' }, ignore: ['conversationId'] },
  'PUT /api/ask/ai': { body: { on: true } },
  // Manage → AI models (ASK-20 to ASK-24): each sets what is already set. Spend is shown as of the end of yesterday in whole
  // dollars, so Asha's questions today, on her Private records too, change nothing Ravi reads (review finding 10).
  'PUT /api/settings/models/:job': { path: '/api/settings/models/categorise', body: { model: 'anthropic:claude-haiku-5-5', localOnly: false, fallback: null } },
  'POST /api/settings/models/:job/trial': { path: (here: Here) => here.spares.trial.shift() ?? '', body: {} },
  'DELETE /api/settings/models/:job/trial': { path: (here: Here) => here.spares.untried.shift() ?? '', body: {} },
  'POST /api/settings/prices/dearest': { body: { model: 'openai:gpt-6-luna' } },
  'PUT /api/settings/usage': { body: { capUsd: 10 } },
  'DELETE /api/ask/conversations/:id': { body: {} },
  'DELETE /api/ask/conversations': { body: {} },
  // Each Member's own card (APP-25): skipping a step every Member has.
  'PATCH /api/onboarding': { body: { skip: 'pdf-passwords' } },
  // Status (OPS-35): the disk's free space changes by itself between the two servers' reads; nothing else may differ.
  'GET /api/status': { body: undefined, ignore: ['freeBytes'] },
}

// Made once, so both servers get the same bytes: each new one is encrypted with fresh random keys.
const uploadedPdf = await madeUpPdf('Made-up uploaded statement')
const lockedPdf = await madeUpPdf('Made-up locked statement', { password: 'made-up-pass', cipher: 'AES-256' })
const casPdf = await madeUpPdf(cdslCasPages)
const unreadableCasPdf = await madeUpPdf(cdslCasPages.map((page) => page.map((item) => (item.text === '54,660.00' ? { ...item, text: '54,600.00' } : item))))

/** A form that uploads one file (CAP-29). */
const upload = (bytes: Uint8Array, name: string) => {
  const form = new FormData()
  form.set('file', new File([new Uint8Array(bytes)], name))
  return form
}

type Row = Record<string, unknown>
type Owned = Extract<Declaration, { owner: unknown }>
const stranger: Viewer = { personId: 'made-up-stranger', role: 'limited', guardianOf: [] }

/** One server, set up with Asha and Ravi and a public example record in every table that has one. */
async function world(privateIds?: Record<string, string>) {
  const google = createFakeGoogle()
  const indmoney = createFakeIndmoney()
  // Ask's model, the same on both servers: it sums the year by Account, listing the rows, asks net worth on a stored day and
  // today, and the Holdings; then each other tool (ASK-5); then answers with no number (HLD-29).
  const asker = fakeAsker(({ step }) =>
    step === 1
      ? {
          calls: [
            { name: 'spending_summary', input: { scope: 'almirah', from: '2026-01-01', to: '2026-12-31', by: 'account', rows: true } },
            { name: 'net_worth', input: { scope: 'almirah', on: '2026-01-01' } },
            { name: 'net_worth', input: { scope: 'almirah' } },
            { name: 'holdings', input: { scope: 'almirah' } },
          ],
        }
      : step === 2
        ? {
            calls: [
              { name: 'accounts', input: { scope: 'almirah' } },
              { name: 'list_transactions', input: { scope: 'almirah', from: '2026-01-01', to: '2026-12-31', limit: 50 } },
              { name: 'bills', input: { scope: 'almirah', from: '2026-01-01', to: '2026-12-31' } },
              { name: 'spending_anomalies', input: { scope: 'almirah' } },
              { name: 'explain_card_cycle', input: { scope: 'almirah' } },
            ],
          }
        : { text: 'Made-up answer: the results show it.' },
  )
  const s = await startSignedIn(() => Date.parse('2026-03-04T10:00:00Z'), undefined, undefined, google.fetch, { asker: asker.provider }, undefined, indmoney.fetch)
  await s.models.set('ask', { model: 'asker:model', localOnly: false, fallback: null })
  const asRavi = await s.join()
  await s.join('Meera Example', 'meera@example.test')
  // A Limited Member with one Private Account of his own (acceptance 11).
  const asKavi = await s.join('Kavi Example', 'kavi@example.test', 'limited')
  const json = (body: unknown, method = 'POST'): RequestInit => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const consentAs = async (address: string) => {
    const consent: { url: string } = await (await s.app.request('/api/sources/gmail/connect', s.signedIn({ method: 'POST' }))).json()
    const state = new URL(consent.url).searchParams.get('state') ?? ''
    await s.app.request(`/api/sources/gmail/callback?${new URLSearchParams({ state, code: google.consent(address, consent.url) })}`)
  }
  // A Google client, so connecting Gmail gets as far as Google's consent screen.
  await s.secrets.set('google-client-id', 'almirah', google.clientId)
  await s.secrets.set('google-client-secret', 'almirah', google.clientSecret)
  // Asha's Gmail is connected on both servers, with HDFC Bank Tracked. On the second, an HDFC alert in her inbox proposes
  // an Account, with its Transaction and Capture, which only she may see until she confirms it (TXN-7, acceptance 8).
  await s.app.request('/api/sources/senders', s.signedIn(json({ address: 'hdfcbank.bank.in', area: 'finance' })))
  await s.app.request('/api/sources/senders', s.signedIn(json({ address: 'transactions.indmoney.com', area: 'finance' })))
  await consentAs('asha@example.test')
  await s.app.request('/api/sources/gmail/confirm', s.signedIn({ method: 'POST' }))
  // Asha's INDmoney, on both servers, lists a fund she holds nowhere in the Almirah: a finding and a Review item held for her
  // alone. On the second, a second one: a count, badge or Status line that reached anyone else would differ (HLD-24, HLD-28).
  indmoney.hold('asha', 'MF', [
    { investment_code: 4101, investment: 'Made-up Unheld Fund', asset_type: 'MF', total_units: 12.5, market_value: 1_234.5 },
    ...(privateIds ? [{ investment_code: 4102, investment: 'Made-up Private Fund', asset_type: 'MF', total_units: 3, market_value: 345.67 }] : []),
  ])
  await connectIndmoney(s.app, indmoney, s.signedIn, 'asha')
  const alert = hdfcUpiDebit.fixtures[0]!
  // On both servers, a US buy in Asha's inbox: her Private US stocks Account, and her question which ticker it is (HLD-7).
  const buy = indmoneyUsBuy.fixtures[0]!
  google.deliver('asha@example.test', { from: addressOf(buy.from), subject: buy.subject, text: buy.text, date: Date.parse('2026-03-04T09:59:00Z') })
  // On the second only, another, naming another company: a second question, which only she may read (final review, privacy 11).
  const another = indmoneyUsBuy.fixtures[1]!
  if (privateIds) google.deliver('asha@example.test', { from: addressOf(another.from), subject: another.subject, text: another.text, date: Date.parse('2026-03-04T09:59:30Z') })
  if (privateIds) {
    // Twice, as two emails: they make one Transaction with two Captures (TXN-11).
    for (let i = 0; i < 2; i++) google.deliver('asha@example.test', { from: addressOf(alert.from), subject: alert.subject, text: alert.text, date: Date.parse('2026-03-04T09:59:00Z') })
    // Two Private Accounts of Asha's, both named by "account ending 9915": two alerts for it each raise a Review item
    // held for her alone (TXN-8, APP-12).
    const finance: Kysely<any> = s.db // Finance's tables are not in the core's type
    const asha = (await s.db.selectFrom('member').select('personId').where('email', '=', 'asha@example.test').executeTakeFirstOrThrow()).personId
    for (const name of ['Made-up second savings', 'Made-up third savings']) {
      const id = newId()
      await finance.insertInto('account').values({ id, name, kind: 'savings', institution: 'HDFC Bank', currency: 'INR', owner_id: asha, private: 1, in_totals: 1, proposed_for: null }).execute()
      await finance.insertInto('account_identifier').values({ id: newId(), account_id: id, type: 'account', value: '9915', holder_id: null }).execute()
    }
    for (const reference of ['100000000011', '100000000012']) {
      const text = alert.text!.replace('ending 9914', 'ending 9915').replace('no.: 100000000001', `no.: ${reference}`)
      google.deliver('asha@example.test', { from: addressOf(alert.from), subject: alert.subject, text, date: Date.parse('2026-03-04T09:59:00Z') })
    }
  }
  // A likely sender no one Tracks in Asha's inbox, which discovery suggests to her alone (CAP-27); on the second server a
  // second one, so a count that reached anyone else would differ.
  for (const from of ['statements@samplecard.example', ...(privateIds ? ['alerts@samplewallet.example'] : [])]) {
    google.deliver('asha@example.test', { from, subject: 'Your statement for February-2026 is ready', text: 'Made-up body', date: Date.parse('2026-03-04T09:59:00Z') })
  }
  // Asha's shared demat Account, on both servers. On the second her Private CAS for it arrives: read by the first tick, it
  // waits for her decision and puts nothing on the Account, so Ravi sees the same on both (ADR 0003, #56 review finding 1).
  const shared: Kysely<any> = s.db // Finance's tables are not in the core's type
  const ashaId = (await s.db.selectFrom('member').select('personId').where('email', '=', 'asha@example.test').executeTakeFirstOrThrow()).personId
  const demat = newId()
  await shared.insertInto('account').values({ id: demat, name: 'Made-up shared demat', kind: 'investment', institution: 'EXAMPLE BROKING LIMITED', currency: 'INR', owner_id: ashaId, private: 0, in_totals: 1 }).execute()
  await shared.insertInto('account_identifier').values({ id: newId(), account_id: demat, type: 'demat', value: '1200000000000002' }).execute()
  const unreadable = upload(unreadableCasPdf, 'made-up-unreadable-cas.pdf')
  unreadable.set('private', 'true')
  await s.app.request('/api/documents', s.signedIn({ method: 'POST', body: unreadable }))
  if (privateIds) {
    const form = upload(casPdf, 'made-up-cas.pdf')
    form.set('private', 'true')
    await s.app.request('/api/documents', s.signedIn({ method: 'POST', body: form }))
  }
  // On both servers, an Almirah Account everyone sees (TXN-25, review finding 1).
  const sharedSavings = newId()
  const finances: Kysely<any> = s.db // Finance's tables are not in the core's type
  await finances.insertInto('account').values({ id: sharedSavings, name: 'Made-up shared savings', kind: 'savings', institution: 'HDFC Bank', currency: 'INR', owner_id: null, private: 0, in_totals: 1, proposed_for: null }).execute()
  await finances.insertInto('account_identifier').values({ id: newId(), account_id: sharedSavings, type: 'account', value: '9922', holder_id: null }).execute()
  // On both servers, Asha said once that her HDFC savings statements go on it always: held for her, so she can turn it off (TXN-25).
  const always = { account: sharedSavings, id: newId() }
  await finances.insertInto('statement_always').values({ id: always.id, account_id: sharedSavings, person_id: ashaId, reader: 'icici.card-statement' }).execute()
  // On the second only: three Private PDFs of Asha's, offered to the statements job as her (TXN-25): one no reader knows, left
  // as it is; a statement for an account no one has, which proposes an Account held for her, with its confirmed rows; and one
  // for the shared Account, which waits for her decision (finance.statement-private) and writes nothing anyone else could see.
  if (privateIds) {
    const forShared = madeUpHdfcStatement('50100000009922', '01/02/2026', '28/02/2026', 10_000_00, [{ date: '05/02/2026', narration: ['MADE-UP PRIVATE SHOP'], minor: 777_00, out: true }], 10)
    for (const [bytes, name] of [[await madeUpPdf('Made-up Bank savings account statement for February 2026'), 'made-up-unknown.pdf'], [await madeUpPdf(hdfcSavings.fixtures[0]!.pages), 'made-up-hdfc.pdf'], [await madeUpPdf(forShared), 'made-up-shared.pdf']] as const) {
      const form = upload(bytes, name)
      form.set('private', 'true')
      await s.app.request('/api/documents', s.signedIn({ method: 'POST', body: form }))
    }
  }
  for (let i = 0; i < 5; i++) await s.jobs.tick()
  if (privateIds) {
    // One loaded, one held for her; Ravi sees neither, nor their Captures. (Asha leaves at the end of the run, which deletes
    // them, so this is checked here.)
    const finance: Kysely<any> = s.db
    const loaded = await finance.selectFrom('statement').select('capture_id').execute()
    const held = await finance.selectFrom('review_item').innerJoin('capture', 'capture.id', 'review_item.capture_id').innerJoin('document', 'document.id', 'capture.document_id').select('review_item.capture_id').where('review_item.kind', '=', 'finance.statement-private').where('document.name', '=', 'made-up-shared.pdf').execute()
    expect([loaded.length, held.length]).toEqual([1, 1])
    const read = [...loaded, ...held]
    const ravi = await s.db.selectFrom('member').select(['personId', 'role']).where('email', '=', 'ravi@example.test').executeTakeFirstOrThrow()
    const asRaviSees = s.visibility.scoped<any>(await viewerOf(s.db, ravi))
    for (const table of ['statement', 'capture']) expect(await asRaviSees.selectFrom(table).select('id').where(table === 'statement' ? 'capture_id' : 'id', 'in', read.map((row) => row.capture_id)).execute()).toEqual([])
  }
  // Alive for /healthz, and never ticking on its own: the suite's answers must not depend on timing.
  s.jobs.start(24 * 60 * 60_000)
  // A locked PDF of Asha's, waiting for its password (CAP-31).
  await s.app.request('/api/documents', s.signedIn({ method: 'POST', body: upload(lockedPdf, 'made-up-locked.pdf') }))
  // Suspected duplicates (TXN-12), each reviewed as ADR 0003 says. A made-up Capture of Asha's, routed as the fetch job
  // routes one: first one with a reference, then one with none, which its Transaction cannot be told apart from.
  const finance: Kysely<any> = s.db // Finance's tables are not in the core's type
  const asAsha = s.visibility.scoped<any>({ personId: ashaId, role: 'full', guardianOf: [] })
  const routed = async (account: string, reference: string | null, amountMinor = 31_400, description = alert.fields.description, date = alert.fields.date) => {
    const id = newId()
    const fields = { ...alert.fields, identifier: { type: 'account' as const, value: account }, amountMinor, reference, description, date }
    await asAsha.insert('capture', { id, kind: 'finance.alert.made-up', person_id: ashaId, private: 1, source: 'gmail', raw_text: 'Made-up alert', fields: JSON.stringify(fields) })
    await asAsha.transaction((write: any) => capturing.route({ id, kind: 'finance.alert.made-up', personId: ashaId, fields }, write))
  }
  const accountFor = async (name: string, value: string, owner: string | null) => {
    const id = newId()
    await finance.insertInto('account').values({ id, name, kind: 'savings', institution: 'HDFC Bank', currency: 'INR', owner_id: owner, private: owner ? 1 : 0, in_totals: 1, proposed_for: null }).execute()
    await finance.insertInto('account_identifier').values({ id: newId(), account_id: id, type: 'account', value, holder_id: null }).execute()
  }
  // On both servers: the Almirah's Account, so the item is for any Full Member who sees it.
  await accountFor('Made-up family current', '9916', null)
  for (const reference of ['100000000013', null]) await routed('9916', reference)
  if (privateIds) {
    // On the second only: Asha's own Private Account, so the item is for her, its Owner, alone; and her proposed Account
    // (from the alert above, ending 9914), so the item is hers as the proposal is.
    await accountFor('Made-up own current', '9917', ashaId)
    for (const reference of ['100000000014', null]) await routed('9917', reference)
    await routed('9914', null, alert.fields.amountMinor!)
  }
  // And another account Asha agreed to on Google, waiting for her to confirm it (CAP-1).
  await consentAs('asha-other@example.test')
  // And an INDmoney sign-in of hers waiting for her confirm (HLD-23).
  const started: { url: string } = await (await s.app.request('/api/sources/indmoney/connect', s.signedIn({ method: 'POST' }))).json()
  const signedIn = indmoney.consent('asha', started.url)
  await s.app.request(`/api/sources/indmoney/callback?${new URLSearchParams(signedIn)}`, s.signedIn())
  const db: Kysely<any> = s.db // the suite walks every table by name
  const declared = s.visibility.declared()
  const personOf = async (email: string): Promise<string> => (await db.selectFrom('member').select('personId').where('email', '=', email).executeTakeFirstOrThrow()).personId
  const asha: Viewer = { personId: await personOf('asha@example.test'), role: 'full', guardianOf: [] }
  const ravi: Viewer = { personId: await personOf('ravi@example.test'), role: 'full', guardianOf: [] }
  const meera = await personOf('meera@example.test')

  /** Adds Asha's example record to every table, parents first. `ids` gives each table's record its id. */
  const seed = async (ids: Record<string, string>, isPrivate: boolean) => {
    const done = new Set<string>()
    const add = async (table: string) => {
      const declaration = declared[table]!
      if (done.has(table) || !(table in ids) || !('example' in declaration)) return
      done.add(table)
      const row: Row = { ...declaration.example, id: ids[table] }
      if ('inherits' in declaration) {
        await add(declaration.inherits)
        row[declaration.via] = ids[declaration.inherits]
        // A record seen when each of its parents is (a Transfer) names each table's one record: the suite has one per table.
        for (const parent of declaration.also ?? []) {
          await add(parent.inherits)
          row[parent.via] = ids[parent.inherits]
        }
      } else {
        // A table whose records own themselves (a Person) keeps its id as its Owner; the Almirah's records have no Owner column.
        if (declaration.owner !== 'id' && declaration.owner !== null) row[declaration.owner] = asha.personId
        if ('private' in declaration && declaration.private) row[declaration.private] = isPrivate ? 1 : 0
      }
      // A Guardian must be a Person that exists; a Capture behind a Transaction must be one.
      if (table === 'transaction_capture' || table === 'capture_account') row.capture_id = ids.capture
      // A Holding is of an Instrument: the one example, which is not family data, so the Private Holding names it too (HLD-2).
      if (table === 'holding' || table === 'price' || table === 'investment_transaction' || table === 'instrument_alias' || table === 'units_check') {
        await add('instrument')
        row.instrument_id = (await db.selectFrom('instrument').select('id').executeTakeFirstOrThrow()).id
      }
      // An Account is due once (HLD-32): the triggers made it due when its example Balance snapshot went in.
      if (table === 'value_due') await db.deleteFrom('value_due').where('account_id', '=', row.account_id).execute()
      // Asha's own Gmail is really connected, and a Person has one connection.
      if (table === 'gmail_connection') row.person_id = meera
      if (table === 'guardian') row.guardian_id = asha.personId
      // One setting per Member, and one choice per sender: Asha's Private ones are other rows.
      if (table === 'member_ai' && !isPrivate) row.person_id = meera
      // A card is held for its Member alone, like a conversation: the open one is Ravi's (APP-25).
      if (table === 'onboarding' && !isPrivate) row.person_id = ravi.personId
      // An INDmoney connection and its findings are held for their Member alone: the open ones are Ravi's (spec, Data).
      if ((table === 'indmoney_connection' || table === 'cross_check' || table === 'sender_found') && !isPrivate) row.person_id = ravi.personId
      // A pin is held for its Member alone: Ravi's on the open Document, Asha's on her Private one (APP-21).
      if (table === 'pinned_document') row.person_id = isPrivate ? asha.personId : ravi.personId
      // A say that statements go on an Account by themselves is held for its Person alone (TXN-25), as a pin is.
      if (table === 'statement_always') row.person_id = isPrivate ? asha.personId : ravi.personId
      if (table === 'dismissed_sender' && isPrivate) row.address = 'later@made-up-shop.example'
      // A Member's ticker answers are theirs alone: the open one is Ravi's, Asha's Private one names another company (HLD-7).
      if (table === 'instrument_alias') isPrivate ? (row.name = 'MADE-UP PRIVATE COMPANY INC') : (row.person_id = ravi.personId)
      // A conversation is held for its Member alone: the open one is Ravi's, so he has one to see (ASK-18).
      if (table === 'conversation' && !isPrivate) row.person_id = ravi.personId
      await db.insertInto(table).values(row).execute()
      // A Document's file, so its bytes can be read and archived.
      if (table === 'document') {
        const hash = String(row.hash)
        mkdirSync(join(s.dataDir, 'documents', hash.slice(0, 2)), { recursive: true })
        writeFileSync(join(s.dataDir, 'documents', hash.slice(0, 2), hash), 'made-up document bytes')
      }
    }
    for (const table of Object.keys(ids)) await add(table)
  }
  const ids = Object.fromEntries(Object.keys(declared).map((table) => [table, newId()]))
  await seed(ids, false)
  if (privateIds) await seed(privateIds, true)
  // On both: Tiingo has failed on three days. On the second only, Asha's Private example Account also holds a US stock, so
  // she is told of the failure and Ravi, who sees no Holding Tiingo prices, is not (review finding 3; final review, privacy 11).
  await db.insertInto('price_feed').values({ id: newId(), feed: 'tiingo', newest_day: '2026-02-27', tried_on: '2026-03-04', failed_on: '2026-03-04', failing_since: '2026-03-02', failed_days: 3 }).execute()
  const usStock = newId()
  await db.insertInto('instrument').values({ id: usStock, isin: null, ticker: 'MUPV', exchange: 'NASDAQ', name: 'MADE-UP PRIVATE VENTURES INC', asset_class: 'equity', currency: 'USD' }).execute()
  if (privateIds) await db.insertInto('holding').values({ id: newId(), set_id: privateIds.holding_set, instrument_id: usStock, label: 'MADE-UP PRIVATE VENTURES INC', units: '2.000', value_minor: null }).execute()
  // A credit on Asha's open example Account and, on the second only, a debit on her Private Account, which no rule paired.
  // She speaks for both, so she links them as a Transfer (TXN-20); Ravi, who cannot see the debit, is told there is no such Transaction.
  const transaction = (id: string, account_id: string, direction: string) =>
    db.insertInto('transaction').values({ id, account_id, on_date: '2026-01-05', amount_minor: 4_200, currency: 'INR', direction, status: 'provisional' }).execute()
  const credit = newId()
  await transaction(credit, ids.account!, 'credit')
  const unpaired = privateIds && { debit: newId(), credit }
  if (unpaired) await transaction(unpaired.debit, privateIds!.account!, 'debit')
  // Spares for the requests that delete a Category or merge a Payee away: one for each sender.
  const spares = { category: [newId(), newId()], payee: [newId(), newId()], bill: [newId(), newId()], suggestion: [newId(), newId(), newId(), newId()], snapshot: [newId(), newId()], trial: [] as string[], untried: [] as string[] }
  // A scored model for a job to confirm, and one to cancel, for each sender: the model each job already uses, started now
  // against its setting as it stands, so confirming changes nothing else (review finding 7: each is named by its run).
  const haiku = { model: 'anthropic:claude-haiku-5-5', localOnly: false, fallback: null }
  for (const [job, list] of [['categorise', spares.trial], ['parse-fallback', spares.trial], ['discovery', spares.untried], ['ask', spares.untried]] as const) {
    const setting = job === 'ask' ? { ...haiku, model: 'asker:model' } : haiku
    const run = newId()
    await db.insertInto('model_trial').values({ id: job, run, ...{ model: setting.model, local_only: 0, fallback: null }, against: JSON.stringify(setting), state: 'scored', results: '[]', allowance_micros: 0, message: null, started_at: Date.parse('2026-03-04T10:00:00Z') }).execute()
    list.push(`/api/settings/models/${job}/trial?run=${run}`)
  }
  for (const id of spares.category) await db.insertInto('category').values({ id, name: 'Made-up spare', parent_id: null, kind: 'expense', builtin: null }).execute()
  // Values entered by hand on Asha's open example Account, older than its example balance, to delete: one for each sender.
  for (const id of spares.snapshot) await db.insertInto('balance_snapshot').values({ id, account_id: ids.account, on_date: '2025-01-01', amount_minor: 1, source: 'member' }).execute()
  // On the example Payee's side, so merging one into it is allowed.
  // Bills on Asha's open example Account, to delete, and suggestions, to confirm and to dismiss: one of each for each sender.
  for (const id of [...spares.bill, ...spares.suggestion]) {
    const status = spares.bill.includes(id) ? 'confirmed' : 'suggested'
    await db.insertInto('bill').values({ ...declared.bill!.example, id, account_id: ids.account, name: 'Made-up spare bill', status, first_due: '2026-03-20' }).execute()
  }
  for (const id of spares.payee) await db.insertInto('payee').values({ id, name: 'Made-up spare payee', kind: 'business', named_by: 'code', held_for: null, owner_id: asha.personId, private: 0 }).execute()
  // On both: a payment from the Almirah's Account to a clinic (open question 3).
  await routed('9916', '100000000016', 31_600, 'MADE-UP CLINIC')
  // On the second only: three monthly payments from Asha's own Private Account to a tutor, which the daily Bills job, run as
  // each Member, suggests as a Bill of that Account (CAT-18): seen by those who see the Account alone.
  if (privateIds) for (const [i, date] of ['2025-12-04', '2026-01-05', '2026-02-04'].entries()) await routed('9917', `10000000002${i}`, 250_000, 'MADE-UP PRIVATE TUTOR', date)
  for (const viewer of [ashaId, await (async () => (await s.db.selectFrom('member').select('personId').where('email', '=', 'ravi@example.test').executeTakeFirstOrThrow()).personId)()]) {
    await billsDaily(() => '2026-03-04')(s.visibility.scoped<any>({ personId: viewer, role: 'full', guardianOf: [] }))
  }
  const billed = (await finance.selectFrom('bill').select('id').where('name', 'like', '%Tutor%').executeTakeFirst())?.id
  // On both: Kavi's own open Account, with a Bill of his; Ravi tries to link the Almirah's payment to it (review finding 1).
  const kaviPerson = (await s.db.selectFrom('member').select('personId').where('email', '=', 'kavi@example.test').executeTakeFirstOrThrow()).personId
  const kavisAccount = newId()
  await finance.insertInto('account').values({ id: kavisAccount, name: 'Made-up bus pass', kind: 'cash', institution: null, currency: 'INR', owner_id: kaviPerson, private: 0, in_totals: 1, proposed_for: null }).execute()
  const kavisBill = newId()
  const kavisCycle = newId()
  await finance.insertInto('bill').values({ id: kavisBill, account_id: kavisAccount, kind: 'payee', name: 'Made-up bus pass top-up', every: 'month', expected_minor: 50_000, fixed: 0, status: 'confirmed', first_due: '2026-03-05' }).execute()
  await finance.insertInto('cycle').values({ id: kavisCycle, bill_id: kavisBill, due_on: '2026-03-05', scheduled_on: '2026-03-05', expected_minor: 50_000, status: 'open' }).execute()
  const almirahsPayment = (await finance.selectFrom('transaction').innerJoin('account', 'account.id', 'transaction.account_id').select('transaction.id').where('account.name', '=', 'Made-up family current').executeTakeFirstOrThrow()).id
  const linkedForKavi = (await s.app.request(`/api/finance/cycles/${kavisCycle}`, asRavi(json({ status: 'paid', transactionId: almirahsPayment }, 'PATCH')))).status
  const bills = { kavis: kavisBill, linkedForKavi }
  let apart: number | undefined
  let clinic: { payee: Row; alias: Row; shared: Row } | undefined
  if (privateIds) {
    // On the second only: a payment to the same clinic from Asha's own Private Account, its bill reference in the name, and
    // her rule for it (CAT-1, CAT-9). It is a Payee of her Private side, which she cannot merge into the shared one.
    await routed('9917', '100000000015', 31_500, 'MADE-UP CLINIC 123456789012')
    const t = await finance.selectFrom('transaction').select(['id', 'payee_id']).where('description', '=', 'MADE-UP CLINIC 123456789012').executeTakeFirstOrThrow()
    const shared = await finance.selectFrom('transaction').select('payee_id').where('description', '=', 'MADE-UP CLINIC').executeTakeFirstOrThrow()
    const { categories } = await (await s.app.request('/api/finance/categories', s.signedIn())).json()
    const doctors = categories.find((c: { name: string }) => c.name === 'Health › Doctors & hospitals').id
    await s.app.request(`/api/finance/transactions/${t.id}`, s.signedIn(json({ categoryId: doctors, always: true }, 'PATCH')))
    apart = (await s.app.request(`/api/finance/payees/${t.payee_id}/merge`, s.signedIn(json({ into: shared.payee_id })))).status
    // Read now: Asha's run ends with her leaving, which deletes her Private Payees (HH-28).
    const alias = await db.selectFrom('payee_alias').select(['id', 'raw', 'payee_id']).where('raw', '=', 'MADE-UP CLINIC 123456789012').executeTakeFirstOrThrow()
    clinic = {
      alias,
      payee: await db.selectFrom('payee').select(['id', 'name', 'category_id']).where('id', '=', alias.payee_id).executeTakeFirstOrThrow(),
      shared: await db.selectFrom('payee').select(['id', 'category_id']).where('id', '=', shared.payee_id).executeTakeFirstOrThrow(),
    }
  }
  // On both: a payment of today from the Almirah's Account to a person, which asks Asha, its Spender, what it was for (CAT-13).
  // On the second only: one from her own Private Account, the day before, a day of its own. Each is asked once the batch it came
  // in ends. Read now, as she sees it: her run ends with her leaving.
  const { today } = await (await s.app.request('/api/finance/bills', s.signedIn())).json()
  await routed('9916', '100000000017', 48_000, 'MADE-UP GARDENER', today)
  if (privateIds) await routed('9917', '100000000016', 64_200, 'MADE-UP NEIGHBOUR', shifted(today, -1))
  await asAsha.transaction((write: any) => questioned(write, today))
  let neighbour: { item: string; view: string } | undefined
  if (privateIds) {
    const capture = await finance.selectFrom('transaction_capture').innerJoin('transaction', 'transaction.id', 'transaction_capture.transaction_id').select('capture_id').where('transaction.description', '=', 'MADE-UP NEIGHBOUR').executeTakeFirstOrThrow()
    const item = await finance.selectFrom('review_item').select('id').where('capture_id', '=', capture.capture_id).where('kind', '=', 'finance.payee-question').executeTakeFirstOrThrow()
    neighbour = { item: item.id, view: await (await s.app.request(`/api/finance/review/${item.id}/questions`, s.signedIn())).text() }
  }
  // On the second only: Asha asks Ask, whose answer links her Private Accounts (ASK-12, ASK-18).
  if (privateIds) await s.app.request('/api/ask', s.signedIn(json({ question: 'Made-up question of Asha: what did I spend?' })))
  // On the second only: fetching Asha's own mail failed for good, as the runner leaves it (review of #54 finding 4).
  if (privateIds) await db.insertInto('job').values({ id: newId(), name: 'gmail-fetch', payload: JSON.stringify({ personId: asha.personId, connectionId: newId() }), run_at: 0, attempts: 5, status: 'failed', error: 'TypeError' }).execute()
  const kavi = await personOf('kavi@example.test')
  await s.app.request('/api/finance/accounts', asKavi({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Made-up pocket money', kind: 'cash', currency: 'INR', ownerId: kavi, private: true, balanceMinor: 500 }) }))
  const proposed = (await db.selectFrom('account').select('id').where('proposed_for', 'is not', null).where('name', '=', 'HDFC Bank ending 9914').executeTakeFirst())?.id
  const items: { id: string; kind: string; person_id: string | null }[] = await db.selectFrom('review_item').select(['id', 'kind', 'person_id']).orderBy('id').execute()
  const reviews = items.filter((item) => item.kind === 'finance.two-accounts').map((item) => item.id)
  const duplicates = items.filter((item) => item.kind === 'finance.duplicate')
  const held = duplicates.filter((item) => item.person_id === asha.personId).map((item) => item.id)
  const almirahs = duplicates.filter((item) => item.person_id === null).map((item) => item.id)
  const link = await db.selectFrom('transaction_capture').innerJoin('transaction', 'transaction.id', 'transaction_capture.transaction_id').select(['transaction.id', 'transaction_capture.capture_id']).where('transaction.account_id', '=', proposed ?? '').orderBy('transaction_capture.id', 'desc').executeTakeFirst()
  const merged = link && { transaction: link.id, capture: link.capture_id }
  // One of the two Accounts her alerts for account ending 9915 name: the one she says the first is about.
  const named = (await db.selectFrom('account').select('id').where('name', '=', 'Made-up second savings').executeTakeFirst())?.id
  // A subject Asha's own inbox had (her alert, on the server that has it): the one she may set a verdict for (review finding 4).
  const seen = (await db.selectFrom('subject_seen').select('verdict_id').where('person_id', '=', asha.personId).executeTakeFirst())?.verdict_id
  const suggested = items.find((item) => item.kind === 'sources.new-sender' && item.person_id === asha.personId)?.id
  const asked = items.find((item) => item.kind === 'finance.payee-question' && item.person_id === asha.personId)?.id
  const statement = items.find((item) => item.kind === 'finance.statement-private' && item.person_id === asha.personId)?.id
  const unread = items.find((item) => item.kind === 'finance.statement-unread' && item.person_id === asha.personId)?.id
  const usTicker = items.find((item) => item.kind === 'finance.us-ticker' && item.person_id === asha.personId)?.id
  const privateTicker = items.find((item) => item.kind === 'finance.us-ticker' && item.person_id === asha.personId && item.id !== usTicker)?.id
  const usAccount = (await db.selectFrom('account').select('id').where('name', '=', 'INDmoney US stocks').executeTakeFirst())?.id
  const crossCheck = (await db.selectFrom('cross_check').select('id').where('person_id', '=', asha.personId).where('code', '=', '4101').executeTakeFirst())?.id
  return { ...s, asker, asRavi, asKavi, kavi, declared, asha, ravi, here: { always, asha, meera, ids, proposed, reviews, named, merged, held, almirahs, unpaired, seen, spares, suggested, billed, asked, statement, unread, usTicker, privateTicker, usAccount, crossCheck }, apart, clinic, bills, neighbour }
}

/** The declaration that holds the Owner and Private columns a table's visibility comes from. */
const rootOf = (declared: Readonly<Record<string, Declaration>>, table: string): Owned => {
  const declaration = declared[table]!
  return 'inherits' in declaration ? rootOf(declared, declaration.inherits) : declaration
}

const without = await world()
const declared = without.declared
// The tables whose own `heldFor` column is required: every record is held for someone (a pin, APP-21).
const heldRequired = new Set<string>()
for (const [table, declaration] of Object.entries(declared)) {
  if (!('heldFor' in declaration && declaration.heldFor)) continue
  const columns = await sql<{ name: string; notnull: number }>`select name, "notnull" from pragma_table_info(${table})`.execute(without.db)
  if (columns.rows.some((column) => column.name === declaration.heldFor && column.notnull === 1)) heldRequired.add(table)
}

/** A table whose records are always held, for their Owner or another required Person: no one else sees or counts them. */
const alwaysHeld = (table: string) => {
  const root = rootOf(declared, table)
  return heldRequired.has(table) || ('heldFor' in root && root.heldFor !== undefined && root.heldFor === root.owner)
}
// The tables a Private record can live in: those whose root has an Owner and a Private column.
const privateTables = Object.keys(declared).filter((table) => {
  const root = rootOf(declared, table)
  return 'private' in root && root.private !== undefined
})
const privateIds = Object.fromEntries(privateTables.map((table) => [table, newId()]))
const withPrivate = await world(privateIds)

// Every method on every path the app has mounted. Middleware (`.use`) shows up as ALL on a path ending in `*`.
const mounted = [...new Set(withPrivate.app.routes.filter((route) => !(route.method === 'ALL' && route.path.endsWith('*'))).map((route) => `${route.method} ${route.path}`))]
const requests = mounted
  .filter((route) => !(route in exempt))
  .flatMap((route) => {
    const [method = '', path = ''] = route.split(' ')
    const fixture = fixtures[route]
    const paths = fixture?.path ? [fixture.path].flat() : path.includes(':') ? Object.values(privateIds).map((id) => path.replace(/:\w+/g, id)) : [path]
    return paths.map((sent, i) => ({ route, method, path: sent, shown: typeof sent === 'string' ? sent : i ? `${path} (${i + 1})` : path, fixture }))
  })
// Reads, then everything that changes something, then the reads again, so a change that got through would show.
const reads = requests.filter((request) => request.method === 'GET')
const sequence = [...reads.map((r) => ({ ...r, key: `${r.method} ${r.shown}` })), ...requests.filter((r) => r.method !== 'GET' && !r.fixture?.last).map((r) => ({ ...r, key: `${r.method} ${r.shown}` })), ...reads.map((r) => ({ ...r, key: `${r.method} ${r.shown} (again, after the changes)` })), ...requests.filter((r) => r.fixture?.last).map((r) => ({ ...r, key: `${r.method} ${r.shown}` }))]

const ID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g
const TIME = /\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z/g
/**
 * What two answers are compared on. Ids and times of day differ between two servers, so they are evened out.
 * "As visible to you" is the one thing an answer may say about hidden records (APP-10, HLD-21), so it is left out.
 */
const comparable = (value: unknown, ignore: string[] = []): unknown =>
  typeof value === 'string'
    ? value.replace(ID, '<id>').replace(TIME, '<time>')
    : Array.isArray(value)
      ? value.map((item) => comparable(item, ignore))
      : value && typeof value === 'object'
        ? Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'asVisibleToYou' && !ignore.includes(key)).map(([key, v]) => [key, comparable(v, ignore)]))
        : value

async function answers({ app, here }: typeof without, as: (init?: RequestInit) => RequestInit, requests = sequence) {
  const out: Record<string, { route: string; status: number; body: unknown; raw: string }> = {}
  for (const { key, route, method, path, fixture } of requests) {
    const get = async (p: string) => (await app.request(p, as())).json()
    const sentBody = typeof fixture?.body === 'function' ? await fixture.body(here, get) : fixture?.body
    const init: RequestInit = method === 'GET' ? {} : sentBody instanceof FormData ? { method, body: sentBody } : { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(sentBody ?? {}) }
    const res = await app.request(typeof path === 'string' ? path : path(here), as(init))
    const raw = await res.text()
    let body: unknown = raw
    try {
      body = JSON.parse(raw)
    } catch {}
    out[key] = { route, status: res.status, body: comparable(body, fixture?.ignore), raw }
  }
  return out
}
const rowsSeen = async (w: typeof without, viewer: Viewer) =>
  Object.fromEntries(await Promise.all(Object.keys(declared).map(async (table) => [table, await w.visibility.scoped<any>(viewer).selectFrom(table).selectAll().execute()])))

const rows = { without: await rowsSeen(without, without.ravi), with: await rowsSeen(withPrivate, withPrivate.ravi), stranger: await rowsSeen(withPrivate, stranger) }
const asked = { without: without.asker.requests.length, with: withPrivate.asker.requests.length }
const ravis = { without: await answers(without, without.asRavi), with: await answers(withPrivate, withPrivate.asRavi) }
// What Ask's model was sent while Ravi asked (ASK-7, ASK-16).
const sentForRavi = { without: without.asker.requests.slice(asked.without), with: withPrivate.asker.requests.slice(asked.with) }
// What Ravi counts in each table once his own changes are in.
const counted = async (w: typeof without) =>
  Object.fromEntries(
    await Promise.all(
      privateTables.map(async (table) => {
        const row: any = await w.visibility.scoped<any>(w.ravi).selectFrom(table).select((eb: any) => eb.fn.countAll().as('n')).executeTakeFirstOrThrow()
        return [table, Number(row.n)]
      }),
    ),
  )
const counts = { without: await counted(without), with: await counted(withPrivate) }
// Asha goes last, on the server with her records: her answers show which requests reach their handlers.
// Read before Asha's own requests, the last of which is her leaving, which deletes her Private records (HH-28).
const before = Object.fromEntries(
  await Promise.all(
    privateTables.map(async (table) => {
      const ashaHas = await withPrivate.visibility.scoped<any>(withPrivate.asha).selectFrom(table).select('id').where('id', '=', privateIds[table]!).execute()
      return [table, { ashaHas: ashaHas.length, hiddenFromRavi: await withPrivate.visibility.scoped<any>(withPrivate.ravi).hidesAny(table) }]
    }),
  ),
)
// Asha's proposed Account, with its Transaction and Capture, as she sees them before her own run confirms it (acceptance 8).
const forAsha = withPrivate.visibility.scoped<any>(withPrivate.asha)
const proposedTransactions: { id: string }[] = await forAsha.selectFrom('transaction').select('id').where('account_id', '=', withPrivate.here.proposed ?? '').execute()
const proposedCaptures: { capture_id: string }[] = proposedTransactions.length
  ? await forAsha.selectFrom('transaction_capture').select('capture_id').where('transaction_id', 'in', proposedTransactions.map((t) => t.id)).execute()
  : []
const ashasProposal = [withPrivate.here.proposed, ...proposedTransactions.map((t) => t.id), ...proposedCaptures.map((c) => c.capture_id)]
// Kavi, a Limited Member, reads everything there is to read on the server with Asha's records (acceptance 11).
const untyped: Kysely<any> = withPrivate.db // the walk names every table
const kavis = await answers(withPrivate, withPrivate.asKavi, sequence.slice(0, reads.length))
// Lists every Member reads (the Category list): not records anyone owns, so not counted as his to miss.
const everyMember = Object.keys(declared).filter((table) => { const d = declared[table]!; return 'owner' in d && d.owner === null && 'everyMember' in d && d.everyMember === true })
const notKavis = await Promise.all(
  Object.keys(declared).filter((table) => !everyMember.includes(table)).map(async (table) => {
    const all: { id: unknown }[] = await untyped.selectFrom(table).select('id').execute()
    const seen = new Set((await withPrivate.visibility.scoped<any>({ personId: withPrivate.kavi, role: 'limited', guardianOf: [] }).selectFrom(table).select('id').execute()).map((row: { id: unknown }) => row.id))
    return all.filter((row) => !seen.has(row.id)).map((row) => String(row.id))
  }),
)
// Who sees the suspected duplicates, read before Asha's run ends with her leaving, which deletes her Private Captures (HH-28).
const meeraAsGuardian = withPrivate.visibility.scoped<any>({ personId: withPrivate.here.meera, role: 'full', guardianOf: [withPrivate.asha.personId] })
const guarded = {
  account: await meeraAsGuardian.selectFrom('account').select('name').where('name', '=', 'Made-up own current').execute(),
  items: await meeraAsGuardian.selectFrom('review_item').select('id').where('id', 'in', withPrivate.here.held.length ? withPrivate.here.held : ['none']).execute(),
  conversations: await meeraAsGuardian.selectFrom('conversation').select('id').execute(),
  messages: await meeraAsGuardian.selectFrom('message').select('id').execute(),
  ashasConversations: await withPrivate.visibility.scoped<any>(withPrivate.asha).selectFrom('message').select('links').execute(),
}
const almirahItems = await Promise.all(
  [without, withPrivate].map(async (world) => ({
    item: world.here.almirahs[0],
    full: await Promise.all([world.ravi.personId, world.here.meera].map(async (personId) => (await world.visibility.scoped<any>({ personId, role: 'full', guardianOf: [] }).selectFrom('review_item').select('id').execute()).map((row: { id: string }) => row.id))),
    limited: await world.visibility.scoped<any>({ personId: world.kavi, role: 'limited', guardianOf: [] }).selectFrom('review_item').select('id').execute(),
  })),
)
const ashas = await answers(withPrivate, withPrivate.signedIn)

test('every table in the database is declared, or is left out on purpose with a reason (HH-24)', async () => {
  const { rows: tables } = await sql<{ name: string }>`select name from sqlite_master where type = 'table' and name not like 'sqlite_%'`.execute(withPrivate.db)
  // A table added by a migration fails here until it has a declaration, or a line in `undeclaredOnPurpose`.
  expect(tables.map((table) => table.name).sort()).toEqual([...Object.keys(declared), ...Object.keys(undeclaredOnPurpose)].sort())
  for (const table of Object.keys(undeclaredOnPurpose)) {
    await expect(withPrivate.visibility.scoped<any>(withPrivate.asha).selectFrom(table).selectAll().execute(), table).rejects.toThrow(/no visibility declaration/)
  }
})

test('every mounted method is sent by this suite, or is left out on purpose with a reason (HH-25)', () => {
  // A route added later fails here until it is a plain GET, has a fixture, or has a line in `exempt`.
  const untested = mounted.filter((route) => !route.startsWith('GET ') && !(route in fixtures) && !(route in exempt))
  expect(untested, 'give each of these a request in `fixtures`, or a reason in `exempt`').toEqual([])
  // And the two lists name only routes that exist.
  expect([...Object.keys(fixtures), ...Object.keys(exempt)].filter((route) => !mounted.includes(route))).toEqual([])
  expect(Object.keys(fixtures).filter((route) => route.startsWith('ALL ')), 'name the methods a handler answers, so each can be tested').toEqual([])
})

test.each([...new Set(requests.map((request) => request.route))])('%s: the request this suite sends reaches the handler', (route) => {
  // Sent by Asha, who may do all of it: at least once it must be answered with something other than a refusal.
  const statuses = Object.values(ashas).filter((answer) => answer.route === route).map((answer) => answer.status)
  expect(statuses.some((status) => status < 400), `Asha got ${statuses.join(', ')}: fix the fixture for this route, or exempt it with a reason`).toBe(true)
})

test.each(Object.keys(declared))('declared table %s: a Limited Member who owns nothing in it sees nothing in it (HH-21)', (table) => {
  // A list every Member reads is seen whole: there is nothing in it to own (CAT-5).
  if (everyMember.includes(table)) return expect(rows.stranger[table]).toEqual(rows.with[table])
  expect(rows.stranger[table]).toEqual([])
  // The table is not empty, so that is the rule at work.
  expect(rows.with[table].length).toBeGreaterThan(0)
})

test.each(privateTables)("%s: Ravi never receives Asha's Private record, by any query (HH-25)", async (table) => {
  const id = privateIds[table]!
  const forRavi = withPrivate.visibility.scoped<any>(withPrivate.ravi)
  // Asha has it, so the record is really there to be hidden.
  expect(before[table]!.ashaHas).toBe(1)
  // Ravi's whole view of the table is what it is on the server where the record does not exist: rows, and so counts and totals.
  expect(comparable(rows.with[table])).toEqual(comparable(rows.without[table]))
  expect(await forRavi.selectFrom(table).select('id').where('id', '=', id).execute()).toEqual([])
  expect(counts.with[table]).toBe(counts.without[table])
  // Joined from any other declared table, it is still not there.
  for (const other of Object.keys(declared)) {
    const joined = await forRavi.selectFrom(`${other} as o`).innerJoin(`${table} as t`, (join: any) => join.onTrue()).select('t.id').where('t.id', '=', id).execute()
    expect(joined, `joined from ${other}`).toEqual([])
  }
  // He cannot change it, and is only told that something is hidden.
  expect(await forRavi.update(table, id, {})).toBe(false)
  // A record held for its Owner alone (a conversation, ASK-18) is not even counted as hidden: nothing says it exists.
  expect(before[table]!.hiddenFromRavi).toBe(!alwaysHeld(table))
})

test.each(sequence.map((request) => request.key))("%s answers Ravi the same whether or not Asha's Private records exist (HH-25, acceptance 5)", (key) => {
  const { raw, ...answer } = ravis.with[key]!
  const { raw: _raw, ...was } = ravis.without[key]!
  expect(answer).toEqual(was)
  for (const [table, id] of Object.entries(privateIds)) expect(raw, `the id of Asha's Private ${table}`).not.toContain(id)
})

test.each(sequence.slice(0, reads.length).map((request) => request.key))('%s gives a Limited Member no record he does not own, the Almirah\'s included (acceptance 11)', (key) => {
  const { raw, status } = kavis[key]!
  for (const id of notKavis.flat().filter((id) => id.length > 1)) expect(raw, `${key} (${status})`).not.toContain(id)
  expect(raw).not.toContain('The Example Family')
})

test('Status tells a Limited Member nothing, not even how many connections, targets or failed jobs there are (APP-15, OPS-35)', () => {
  const { raw, status } = kavis['GET /api/status']!
  expect(status).toBe(403)
  expect(Object.keys(JSON.parse(raw))).toEqual(['error'])
})

test('a Limited Member\'s total counts only his own Accounts (acceptance 11)', () => {
  expect(JSON.parse(kavis['GET /api/finance/net-worth']!.raw)).toEqual({ onDate: '2026-03-04', currency: 'INR', totalMinor: 500, stale: 0, fromStatement: 0, unvalued: 0, unchecked: 0, trend: [{ day: '2026-03-04', valueMinor: 500 }], asVisibleToYou: true, hasAccounts: true })
  expect(notKavis.flat().length).toBeGreaterThan(5)
})

test("Asha's proposed Account, its Transaction and its Capture reach Ravi, another Full Member, in no answer until she confirms it (TXN-7, acceptance 8)", () => {
  expect(ashasProposal).toEqual([expect.any(String), expect.any(String), expect.any(String), expect.any(String)])
  for (const [key, answer] of Object.entries(ravis.with)) for (const id of ashasProposal) expect(answer.raw, key).not.toContain(id)
  // And she, whose inbox it came from, does confirm it in her own run.
  expect(Object.values(ashas).filter((answer) => answer.route === 'POST /api/finance/accounts/:id/confirm').map((answer) => answer.status)).toEqual([200])
})

test("Asha's Review items reach nobody else: not Ravi, a Full Member, in any answer, and not Meera (APP-12)", async () => {
  expect(withPrivate.here.reviews).toHaveLength(2)
  const items = await withPrivate.db.selectFrom('review_item').select(['id', 'capture_id']).where('id', 'in', withPrivate.here.reviews).execute()
  const ids = items.flatMap((item) => [item.id, item.capture_id])
  for (const [key, answer] of Object.entries(ravis.with)) for (const id of ids) expect(answer.raw, key).not.toContain(id)
  // Not even were Meera her Guardian.
  const meera = { personId: withPrivate.here.meera, role: 'full' as const, guardianOf: [withPrivate.asha.personId] }
  expect(await withPrivate.visibility.scoped<any>(meera).selectFrom('review_item').select('id').where('id', 'in', withPrivate.here.reviews).execute()).toEqual([])
  // She sees both, and decides one and dismisses the other in her own run.
  expect(JSON.parse(ashas['GET /api/review']!.raw).items.map((item: { id: string }) => item.id)).toEqual(expect.arrayContaining(withPrivate.here.reviews))
  expect(Object.values(ashas).filter((answer) => ['POST /api/finance/review/:id', 'DELETE /api/review/:id'].includes(answer.route)).map((answer) => answer.status).sort()).toEqual([200, 204])
})

test("a suspected duplicate on Asha's own Account or her proposed Account is hers alone: not Ravi's in any answer, and not Meera's, though as her Guardian Meera sees the Account (ADR 0003, APP-12)", async () => {
  expect(withPrivate.here.held).toHaveLength(2)
  for (const [key, answer] of Object.entries(ravis.with)) for (const id of withPrivate.here.held) expect(answer.raw, key).not.toContain(id)
  expect(guarded.account).toHaveLength(1)
  expect(guarded.items).toEqual([])
  expect(JSON.parse(ashas['GET /api/review']!.raw).items.map((item: { id: string }) => item.id)).toEqual(expect.arrayContaining(withPrivate.here.held))
})

test('a suspected duplicate on an Account the Almirah owns is for any Full Member to decide, Ravi and Meera alike, and for no Limited Member (ADR 0003, APP-12)', async () => {
  for (const { item, full, limited } of almirahItems) {
    expect(item).toEqual(expect.any(String))
    for (const seen of full) expect(seen).toContain(item)
    expect(limited).toEqual([])
  }
  expect(JSON.parse(ravis.with['GET /api/review']!.raw).items.map((item: { id: string }) => item.id)).toEqual(expect.arrayContaining(withPrivate.here.almirahs))
})

test("the records are real: Asha's own answers and totals hold them, and Ravi's total is labelled", () => {
  // Her failed mail fetch is in her Status, and in no answer of Ravi's (above), its count included.
  expect(JSON.parse(ashas['GET /api/status']!.raw).failedJobs).toContainEqual({ job: 'Fetching mail from Gmail', reason: 'It failed on each of its 5 tries.', tries: 5 })
  expect(privateTables).toEqual(expect.arrayContaining(['account', 'balance_snapshot']))
  expect(ashas['GET /api/finance/accounts']!.raw).toContain(privateIds.account)
  // Each example Account holds the example Holding, 150 units at the example price of 1,234.50 (HLD-16): Asha has it twice (one
  // open, one Private) beside the 1.00 Ravi added; Ravi has it once. The stored example value, 9,876.54, is in each one's trend
  // the same way: a Private Account's stored value reaches nobody else, the trend included (HLD-22, HLD-34).
  const netWorth = (answer: { raw: string }) => JSON.parse(answer.raw)
  const last = 'GET /api/finance/net-worth (again, after the changes)'
  // Kavi's Private pocket money is on both servers, hidden from Asha and Ravi alike, so every total is "As visible to you".
  // How many of the example Holdings are still unchecked depends on whether a confirmation came first: counted elsewhere.
  const total = (minor: number, stored: number, unvalued = 0) => ({ onDate: '2026-03-04', currency: 'INR', totalMinor: minor, stale: 0, fromStatement: 0, unvalued, unchecked: expect.any(Number), trend: [{ day: '2026-01-01', valueMinor: stored }, { day: '2026-03-04', valueMinor: minor }], asVisibleToYou: true, hasAccounts: true })
  // Her Private US stock has no price: it is unvalued, and a third Holding of hers (final review, privacy 11).
  expect(netWorth(ashas['GET /api/finance/net-worth']!)).toEqual(total(2 * 18_517_500 + 100, 2 * 987_654, 1))
  expect(netWorth(ravis.with[last]!)).toEqual(total(18_517_500 + 100, 987_654))
  expect(netWorth(ravis.without[last]!)).toEqual(total(18_517_500 + 100, 987_654))
  // The example Holding is in each example Account's statement set: Asha has both, and her US stock; Ravi only the open one (HLD-2, HLD-4).
  const holdings = (answer: { raw: string }): number => JSON.parse(answer.raw).groups.flatMap((group: { holdings: unknown[] }) => group.holdings).length
  expect([holdings(ashas['GET /api/finance/holdings']!), holdings(ravis.with['GET /api/finance/holdings']!), holdings(ravis.without['GET /api/finance/holdings']!)]).toEqual([3, 1, 1])
  // Her Private CAS for her shared demat Account waited for her, and put nothing on it, until her decision came last (#56 review finding 1).
  expect(withPrivate.here.statement).toEqual(expect.any(String))
  expect(without.here.statement).toBeUndefined()
})

test("the cases the two servers are compared on are real: Asha's second US question, her history, and Tiingo's failure (final review, privacy 11)", () => {
  // Her second question exists only on the second server, and she reads both.
  expect([without.here.privateTicker, withPrivate.here.privateTicker]).toEqual([undefined, expect.any(String)])
  expect(Object.values(ashas).filter((answer) => answer.route === 'GET /api/finance/investments/review/:id').map((answer) => answer.status).slice(0, 2)).toEqual([200, 200])
  // Ravi reads the open Holding's history alone; Asha's Private Transaction of its Instrument, on another Account, is real.
  expect(JSON.parse(ravis.with['GET /api/finance/holdings/:id/transactions']!.raw).transactions).toHaveLength(1)
  expect(ashas['GET /api/finance/holdings/:id/transactions (2)']!.raw).toContain(privateIds.investment_transaction)
  // Tiingo's failure: shown to Asha, who sees a Holding it prices; not to Ravi, who sees none, on either server.
  const failing = (answer: { raw: string }) => JSON.parse(answer.raw).failing.map((feed: { feed: string }) => feed.feed)
  expect(failing(ashas['GET /api/finance/prices/feeds']!)).toEqual(['tiingo'])
  expect(failing(ravis.with['GET /api/finance/prices/feeds']!)).toEqual([])
})

test("a Private payment's Payee, alias and rule reach nobody else, by any route, list, search or count, though the shared side has a Payee of the same name; the two never merge (CAT-1, open question 3)", async () => {
  const { payee, alias, shared } = withPrivate.clinic!
  // It is real: Asha has it, with her rule; the shared clinic has none, and the merge was refused.
  expect(payee.name).toBe('Made-Up Clinic')
  expect(payee.category_id).toEqual(expect.any(String))
  expect(shared.category_id).toBeNull()
  expect(withPrivate.apart).toBe(400)
  expect(ashas['GET /api/finance/payees']!.raw).toContain(payee.id)
  expect(ravis.with['GET /api/finance/payees']!.raw).toContain(shared.id)
  for (const [key, answer] of Object.entries(ravis.with)) for (const secret of [payee.id, alias.id, alias.raw, '123456789012']) expect(answer.raw, key).not.toContain(secret)
  for (const table of ['payee', 'payee_alias']) {
    expect(comparable(rows.with[table]), table).toEqual(comparable(rows.without[table]))
    expect(rows.stranger[table]).toEqual([])
  }
  for (const [table, id] of [['payee', payee.id], ['payee_alias', alias.id]] as const) {
    expect(await withPrivate.visibility.scoped<any>(withPrivate.ravi).selectFrom(table).select('id').where('id', '=', id).execute()).toEqual([])
    expect(await withPrivate.visibility.scoped<any>({ personId: withPrivate.kavi, role: 'limited', guardianOf: [] }).selectFrom(table).select('id').where('id', '=', id).execute()).toEqual([])
  }
})

test("a Bill suggested from Asha's Private Account's payments, and her Private Bill with its Cycle, reach nobody who cannot see the Account: not Ravi by any route, Home, Notifications and Spending included, nor in any count (ADR 0003, CAT-18)", async () => {
  const { billed } = withPrivate.here
  // It is real: Asha sees it, and her Private example Bill and Cycle, which is due (the reminder a phone would schedule).
  expect(billed).toEqual(expect.any(String))
  const hers = JSON.parse(ashas['GET /api/finance/bills']!.raw).bills
  expect(hers.map((bill: { id: string }) => bill.id)).toEqual(expect.arrayContaining([billed, privateIds.bill]))
  expect(hers.find((bill: { id: string }) => bill.id === privateIds.bill).cycles).toEqual([expect.objectContaining({ id: privateIds.cycle, status: 'due' })])
  for (const [key, answer] of Object.entries(ravis.with)) for (const secret of [billed!, privateIds.bill!, privateIds.cycle!, 'Tutor']) expect(answer.raw, key).not.toContain(secret)
  for (const table of ['bill', 'cycle']) {
    expect(counts.with[table], table).toBe(counts.without[table])
    expect(rows.stranger[table]).toEqual([])
  }
})

test("Asha's question about a Private payment to a person reaches nobody else: not its name, amount or item, by any route, nor in any count, the Notifications badge's included (CAT-13, APP-13)", () => {
  const { item, view } = withPrivate.neighbour!
  // It is real: Asha was asked, about that person and that amount.
  expect(JSON.parse(view)).toMatchObject({ questions: [{ payee: { name: 'Made-Up Neighbour' }, payments: [{ amountMinor: 64_200 }] }] })
  expect(ashas['GET /api/review']!.raw).toContain(item)
  for (const [key, answer] of Object.entries(ravis.with)) for (const secret of [item, 'Neighbour', 'NEIGHBOUR', '"amountMinor":64200']) expect(answer.raw, key).not.toContain(secret)
  // The badge is the length of this list: Ravi's is the same on both servers.
  const badge = (answer: { raw: string }) => JSON.parse(answer.raw).items.length
  expect(badge(ravis.with['GET /api/review']!)).toBe(badge(ravis.without['GET /api/review']!))
  expect(counts.with.review_item).toBe(counts.without.review_item)
})

test("Ravi may not link the Almirah's payment to a Bill of Kavi's, a Limited Member who cannot see it, and the Cycle stays as it was (ADR 0014, review finding 1)", async () => {
  const { kavis, linkedForKavi } = withPrivate.bills
  expect(linkedForKavi).toBe(400)
  const finance: Kysely<any> = withPrivate.db // Finance's tables are not in the core's type
  expect(await finance.selectFrom('cycle').select('status').where('bill_id', '=', kavis).execute()).toEqual([{ status: 'open' }])
})

test("a shared card Bill is never shown paid, by any route, by a payment Ravi cannot see: a Transfer from Asha's Private Account, credit leg and all, or one from an Account she made Private after it paid (ADR 0014, review findings 1 and 2)", async () => {
  // A server of its own: the card's credit legs are shared records, which the two servers above must not differ in.
  const s = await startWithAlerts()
  const finance: Kysely<any> = s.db // Finance's tables are not in the core's type
  const accountOf = async (name: string, kind: string, institution: string, type: string, value: string, owner: string | null) => {
    const id = newId()
    await finance.insertInto('account').values({ id, name, kind, institution, currency: 'INR', owner_id: owner, private: 0, in_totals: 1, proposed_for: null }).execute()
    await finance.insertInto('account_identifier').values({ id: newId(), account_id: id, type, value, holder_id: null }).execute()
    return id
  }
  const card = await accountOf('Made-up family card', 'credit_card', 'ICICI Bank', 'card', '5521', null)
  const hidden = await accountOf('Made-up own savings', 'savings', 'HDFC Bank', 'account', '9917', s.ashaPerson)
  const later = await accountOf('Made-up soon private savings', 'savings', 'HDFC Bank', 'account', '9918', s.ashaPerson)
  await s.app.request(`/api/finance/accounts/${hidden}`, s.signedIn(jsonInit('PATCH', { private: true })))
  const bill = newId()
  await finance.insertInto('bill').values({ id: bill, account_id: card, kind: 'card', name: 'Made-up family card bill', every: 'month', expected_minor: 0, fixed: 0, status: 'confirmed', first_due: '2026-12-10' }).execute()
  for (const day of ['2026-12-10', '2027-01-10']) await finance.insertInto('cycle').values({ id: newId(), bill_id: bill, due_on: day, scheduled_on: day, expected_minor: 0, status: 'open' }).execute()
  const asAsha = s.visibility.scoped<any>({ personId: s.ashaPerson, role: 'full', guardianOf: [] })
  const route = async (kind: string, fields: Record<string, unknown>) => {
    const id = newId()
    const all = { ...hdfcUpiDebit.fixtures[0]!.fields, reference: null, ...fields }
    await asAsha.insert('capture', { id, kind, person_id: s.ashaPerson, private: 1, source: 'gmail', raw_text: 'Made-up alert', fields: JSON.stringify(all) })
    await asAsha.transaction((write: any) => capturing.route({ id, kind, personId: s.ashaPerson, fields: all }, write))
  }
  const cardPaid = async (from: string, amountMinor: number, date: string) => {
    await route('finance.alert.made-up', { identifier: { type: 'account', value: from }, amountMinor, date, description: 'MADE-UP CARD PAYMENT' })
    await route(iciciCardPayment.kind, { institution: 'ICICI Bank', identifier: { type: 'card', value: '5521' }, direction: 'credit', amountMinor, date, description: null })
  }
  const cycles = async () => finance.selectFrom('cycle').select(['due_on', 'status', 'transaction_id']).where('bill_id', '=', bill).orderBy('due_on').execute()
  await cardPaid('9918', 555_500, '2026-12-09')
  // It is real: from an open Account, the Transfer pays the Cycle.
  expect((await cycles())[0]).toMatchObject({ status: 'paid' })
  await s.app.request(`/api/finance/accounts/${later}`, s.signedIn(jsonInit('PATCH', { private: true })))
  await cardPaid('9917', 777_700, '2027-01-09')
  const transfers = await finance.selectFrom('transfer').innerJoin('transaction', 'transaction.id', 'transfer.credit_id').select('transfer.id').where('transaction.account_id', '=', card).execute()
  expect(transfers).toHaveLength(2)
  expect(await cycles()).toEqual([expect.objectContaining({ status: 'open', transaction_id: null }), expect.objectContaining({ status: 'open', transaction_id: null })])
  // Every read Ravi can make says the same: nothing is paid, and nothing names the payments.
  const secrets = [hidden, later, ...(await finance.selectFrom('transaction').select('id').where('account_id', 'in', [hidden, later]).execute()).map((t: { id: string }) => t.id)]
  for (const path of reads.map((r) => r.path).filter((p): p is string => typeof p === 'string' && !p.includes(':'))) {
    const raw = await (await s.app.request(path, s.asRavi())).text()
    for (const secret of secrets) expect(raw, path).not.toContain(secret)
    expect(raw, path).not.toContain('"status":"paid"')
  }
})

test("Asha's conversations are hers alone: not Ravi's in any answer or count, and not Meera's, though she is Asha's Guardian (ASK-18)", () => {
  // Asha really asked, and her answer links her Private Accounts.
  expect(guarded.ashasConversations.length).toBeGreaterThan(0)
  expect(guarded.conversations).toEqual([])
  expect(guarded.messages).toEqual([])
  for (const [key, answer] of Object.entries(ravis.with)) expect(answer.raw, key).not.toContain('Made-up question of Asha')
})

test("what Ask's model is sent while Ravi asks is the same whether or not Asha has Private records (ASK-7, ASK-16)", () => {
  expect(sentForRavi.with.length).toBeGreaterThan(0)
  expect(sentForRavi.with.map((sent) => comparable(sent))).toEqual(sentForRavi.without.map((sent) => comparable(sent)))
})
