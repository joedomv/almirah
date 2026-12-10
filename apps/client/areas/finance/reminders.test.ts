import { expect, test } from 'vitest'
import { REMINDER_TEXT, reminders } from './reminders'

// CAT-27: what the iOS app hands the phone: when, and the same words for every Bill (review finding 3).

test('each reminder still to come is handed on with the same generic words, and nothing of its Bill (CAT-27, review findings 3 and 12)', () => {
  const list = reminders(
    [
      { id: 'c1:due', at: '2026-12-17T03:30:00.000Z' },
      { id: 'c2:due', at: '2026-12-06T03:30:00.000Z' },
      { id: 'c2:overdue', at: '2026-12-06T04:30:00.000Z' },
    ],
    Date.parse('2026-12-06T04:00:00.000Z'),
  )
  expect(list).toEqual([
    { id: 'c1:due', at: '2026-12-17T03:30:00.000Z', title: REMINDER_TEXT },
    { id: 'c2:overdue', at: '2026-12-06T04:30:00.000Z', title: REMINDER_TEXT },
  ])
  expect(REMINDER_TEXT).toBe('A Bill is due')
})
