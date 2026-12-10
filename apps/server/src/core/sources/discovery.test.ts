import { expect, test } from 'vitest'
import { fakeModel, jsonInit, startWithAlerts } from '../../test-support.ts'

// Sender discovery (CAP-26 to CAP-28, CAP-33, ADR 0005). Made-up senders and subjects that keep realistic wording.

const DAY = 24 * 60 * 60_000

/** A card issuer no one Tracks yet, writing as such issuers do. Made up. */
const newCard = { from: 'statements@samplecard.example', subject: 'Your Sample Card statement for November-2026 is ready' }

async function start(options: Parameters<typeof startWithAlerts>[0] = {}) {
  const s = await startWithAlerts(options)
  /** Mail lands in an inbox, Asha's unless named, a minute from now, without running any job. */
  const lands = (mail: { from: string; subject: string; text?: string }, to = 'asha@example.test') =>
    s.google.deliver(to, { ...mail, text: mail.text ?? 'A made-up body discovery must never read.', date: s.clock.now + 60_000 })
  /** A day passes, so the daily discovery job runs, and the jobs run until nothing is due. */
  const daily = async () => {
    s.clock.now += DAY
    for (let i = 0; i < 5; i++) await s.jobs.tick()
  }
  /** Each Member's Review items, as Notifications lists them. */
  const items = async (as = s.signedIn) => (await s.get<{ items: { id: string; kind: string }[] }>('/api/review', as)).items
  return { ...s, lands, daily, items }
}

test('once a day, a likely finance sender that is not Tracked becomes a Review item for the Member whose inbox it came from, read from From and Subject alone (CAP-26, CAP-27)', async () => {
  const s = await start()
  await s.daily()
  const id = s.lands(newCard)
  s.lands({ from: 'news@sampleshop.example', subject: 'Weekend sale: 40% off everything' })
  await s.daily()
  const items = await s.items()
  expect(items).toEqual([{ id: expect.any(String), kind: 'sources.new-sender' }])
  expect(await s.get(`/api/sources/discovered/${items[0]!.id}`)).toEqual({ id: items[0]!.id, address: 'statements@samplecard.example', area: 'finance', subjects: [newCard.subject] })
  // Never a body: only the header-only fetch was made for the new mail.
  expect(s.google.fetched()).not.toContain(id)
  expect(s.google.calls.some((call) => call.includes(`messages/${id}?format=metadata`))).toBe(true)
})
