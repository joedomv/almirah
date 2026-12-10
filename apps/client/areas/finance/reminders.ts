import { money } from './money'

/** A Bill as reminders need it: from `GET /api/finance/bills`. */
export interface Reminded {
  name: string
  currency: string
  status: string
  cycles: { id: string; dueOn: string; expectedMinor: number; status: string }[]
}

/** One local notification the iOS app schedules (CAT-27): on a day, in the morning. */
export interface Reminder {
  id: string
  on: string
  title: string
  body: string
}

/** A `YYYY-MM-DD` day moved by some days, counted in UTC so the device's time zone never moves it. */
const shifted = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 24 * 60 * 60_000).toISOString().slice(0, 10)

/**
 * CAT-27: for each Cycle of a confirmed Bill the Viewer can see, not paid or skipped, a reminder the day it becomes due
 * (three days before its due date) and the day it becomes overdue (the day after), as the server counts them (CAT-25).
 * Only days after `today`, the Almirah's today as the server last answered: what is due already is in Notifications.
 */
export function reminders(bills: readonly Reminded[], today: string): Reminder[] {
  return bills
    .filter((bill) => bill.status === 'confirmed')
    .flatMap((bill) =>
      bill.cycles
        .filter((cycle) => cycle.status !== 'paid' && cycle.status !== 'skipped')
        .flatMap((cycle) => {
          const what = `${bill.name}, ${money(cycle.expectedMinor, bill.currency)},`
          return [
            { id: `${cycle.id}:due`, on: shifted(cycle.dueOn, -3), title: `${bill.name} is due`, body: `${what} is due on ${cycle.dueOn}.` },
            { id: `${cycle.id}:overdue`, on: shifted(cycle.dueOn, 1), title: `${bill.name} is overdue`, body: `${what} was due on ${cycle.dueOn} and is not marked paid.` },
          ]
        }),
    )
    .filter((reminder) => reminder.on > today)
}
