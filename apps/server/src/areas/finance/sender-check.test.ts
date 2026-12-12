import { expect, test } from 'vitest'
import { addressOf, oneTimePasswords } from '../../core/sources/capturing.ts'
import { indmoneyUsDeposit } from './parsers/indmoney-us-deposit.ts'
import { hdfcUpiDebit } from './parsers/hdfc-upi-debit.ts'
import { jsonInit, madeUpPdf, startWithAlerts } from '../../test-support.ts'

// ADR 0013, review finding 8: a Tracked sender's email is read by a rule only when Gmail's own Authentication-Results header
// says who sent it: DMARC passing for the From domain, or DKIM passing for a domain aligned with it. Anything else raises one
// Review item for the inbox's Member and is read by no rule.

const alert = hdfcUpiDebit.fixtures[0]!
const domain = addressOf(alert.from).split('@')[1]!
const gmail = (results: string) => `mx.google.com;\r\n       ${results}`

async function start() {
  const s = await startWithAlerts()
  const send = async (authentication: string[] | undefined, n: number, message: { from: string; subject: string; text?: string } = alert, attachments?: { name: string; type: string; bytes: Uint8Array }[]) => {
    s.google.deliver('asha@example.test', { from: addressOf(message.from), subject: message.subject, text: message.text, messageId: `made-up-${n}`, date: s.clock.now - 60_000, ...(authentication && { authentication }), ...(attachments && { attachments }) })
    s.clock.now += 5 * 60_000
    for (let i = 0; i < 5; i++) await s.jobs.tick()
  }
  const captures = async () => (await s.db.selectFrom('capture').select(['kind', 'status']).orderBy('id').execute()).map((capture) => `${capture.kind} ${capture.status}`)
  const review = async () => (await s.get<{ items: { kind: string }[] }>('/api/review')).items.map((item) => item.kind)
  return { ...s, send, captures, review }
}

test('a genuine alert, which Gmail says passed DMARC for its From domain, is read by its rule', async () => {
  const s = await start()
  await s.send([gmail(`dkim=pass header.i=@${domain} header.s=made-up header.b=AbCd; spf=pass smtp.mailfrom=${domain}; dmarc=pass (p=REJECT sp=REJECT dis=NONE) header.from=${domain}`)], 1)
  expect(await s.captures()).toEqual([`${hdfcUpiDebit.kind} merged`])
})

test('DKIM passing for the From domain is enough, with no DMARC verdict', async () => {
  const s = await start()
  await s.send([gmail(`dkim=pass header.i=@${domain} header.s=made-up; spf=softfail; dmarc=none header.from=${domain}`)], 1)
  expect(await s.captures()).toEqual([`${hdfcUpiDebit.kind} merged`])
})

test('a spoofed From, which Gmail says failed DMARC with no DKIM, is read by no rule and asks the inbox\'s Member (review finding 8)', async () => {
  const s = await start()
  await s.send([gmail(`dkim=none; spf=fail smtp.mailfrom=made-up-spoofer.example; dmarc=fail (p=NONE sp=NONE dis=NONE) header.from=${domain}`)], 1)
  expect(await s.captures()).toEqual(['sources.unverified review'])
  expect(await s.review()).toEqual(['sources.unverified'])
  expect((await s.db.selectFrom('capture').select('fields').execute())[0]!.fields).toBeNull()
})

test('a forwarded copy keeps the bank\'s From but is signed by the forwarder: not aligned, so not read (review finding 8)', async () => {
  const s = await start()
  await s.send([gmail(`dkim=pass header.i=@made-up-forwarder.example header.s=made-up; spf=pass smtp.mailfrom=made-up-forwarder.example; dmarc=fail (p=REJECT sp=REJECT dis=QUARANTINE) header.from=${domain}`)], 1)
  expect(await s.captures()).toEqual(['sources.unverified review'])
})

test('only Gmail\'s own header counts, the topmost: a passing one planted lower in the message, or one with no header from Gmail, is not trusted (review finding 8)', async () => {
  const s = await start()
  await s.send([gmail(`dkim=none; spf=fail; dmarc=fail header.from=${domain}`), gmail(`dkim=pass header.i=@${domain}; dmarc=pass header.from=${domain}`)], 1)
  await s.send([`made-up-relay.example; dkim=pass header.i=@${domain}; dmarc=pass header.from=${domain}`], 2)
  await s.send([], 3)
  expect(await s.captures()).toEqual(['sources.unverified review', 'sources.unverified review', 'sources.unverified review'])
})

test('an email is read before any attachment is fetched: the deposit\'s remittance form is never downloaded or kept (review finding 10)', async () => {
  const s = await start()
  await s.app.request('/api/sources/senders', s.signedIn(jsonInit('POST', { address: 'transactions.indmoney.com', area: 'finance' })))
  const deposit = indmoneyUsDeposit.fixtures[0]!
  await s.send(undefined, 1, deposit, [{ name: 'remittance.pdf', type: 'application/pdf', bytes: await madeUpPdf('Made-up remittance confirmation form') }])
  expect(s.google.calls.filter((call) => call.includes('/attachments/'))).toEqual([])
  expect(await s.db.selectFrom('document').select('id').execute()).toEqual([])
  expect(await s.captures()).toContain(`${indmoneyUsDeposit.kind} review`)
})

test('mail brought in by the Include label needs the same sender check: a spoofed one is read by no rule, model or statement reader (final review, privacy 2)', async () => {
  const s = await startWithAlerts()
  // A sender nobody Tracks: the Member labelled the mail Include.
  s.google.deliver('asha@example.test', { from: 'alerts@made-up-bank.example', subject: alert.subject, text: alert.text, labels: ['Almirah/Include'], messageId: 'made-up-1', date: s.clock.now - 60_000, authentication: [gmail('dkim=none; spf=fail; dmarc=fail header.from=made-up-bank.example')], attachments: [{ name: 'statement.pdf', type: 'application/pdf', bytes: await madeUpPdf('Made-up statement') }] })
  s.clock.now += 5 * 60_000
  for (let i = 0; i < 5; i++) await s.jobs.tick()
  expect((await s.db.selectFrom('capture').select(['kind', 'status']).where('kind', '!=', 'sources.new-sender').execute()).map((c) => `${c.kind} ${c.status}`)).toEqual(['sources.unverified review'])
  expect(s.google.calls.filter((call) => call.includes('/attachments/'))).toEqual([])
  expect(await s.db.selectFrom('document').select('id').execute()).toEqual([])
})

test('a one-time password is kept nowhere even when its sender could not be confirmed; an unconfirmed mail keeps no body, only its sender, subject and date (final review, privacy 3)', async () => {
  const s = await start()
  await s.send([gmail(`dkim=none; spf=fail; dmarc=fail header.from=${domain}`)], 1, { from: alert.from, subject: 'Made-up OTP', text: oneTimePasswords[0] })
  expect(await s.captures()).toEqual([])
  await s.send([gmail(`dkim=none; spf=fail; dmarc=fail header.from=${domain}`)], 2)
  const [kept] = await s.db.selectFrom('capture').select('raw_text').execute()
  expect(kept!.raw_text).toMatch(/^From: .*\nSubject: .*\nDate: .*$/)
  expect(kept!.raw_text).not.toContain(alert.text!.slice(0, 40))
})
