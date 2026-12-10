import { expect, test } from 'vitest'
import { reminders } from './reminders'

// CAT-27: what the iOS app schedules, worked out from the Bills the Viewer can see.

const bill = (status: string, cycles: { id: string; dueOn: string; status: string }[]) => ({ name: 'Made-up broadband', currency: 'INR', status, cycles: cycles.map((c) => ({ ...c, expectedMinor: 99_900 })) })

test('each Cycle not yet paid or skipped is reminded when it becomes due and when it becomes overdue; nothing already past (CAT-25, CAT-27)', () => {
  const list = reminders(
    [
      bill('confirmed', [
        { id: 'c1', dueOn: '2026-12-20', status: 'upcoming' },
        { id: 'c2', dueOn: '2026-12-08', status: 'due' },
        { id: 'c3', dueOn: '2026-11-20', status: 'paid' },
        { id: 'c4', dueOn: '2027-01-20', status: 'skipped' },
      ]),
      bill('paused', [{ id: 'c5', dueOn: '2026-12-21', status: 'upcoming' }]),
    ],
    '2026-12-06',
  )
  expect(list).toEqual([
    { id: 'c1:due', on: '2026-12-17', title: 'Made-up broadband is due', body: 'Made-up broadband, INR 999.00, is due on 2026-12-20.' },
    { id: 'c1:overdue', on: '2026-12-21', title: 'Made-up broadband is overdue', body: 'Made-up broadband, INR 999.00, was due on 2026-12-20 and is not marked paid.' },
    { id: 'c2:overdue', on: '2026-12-09', title: 'Made-up broadband is overdue', body: 'Made-up broadband, INR 999.00, was due on 2026-12-08 and is not marked paid.' },
  ])
})
