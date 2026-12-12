/** A reminder the server says the phone should give, at an instant (CAT-27): from `GET /api/finance/bills`. */
export interface Due {
  id: string
  at: string
}

/** One local notification the iOS app schedules. */
export interface Reminder extends Due {
  title: string
}

/**
 * CAT-27: the only words a reminder shows, the same for every Bill, so a lock screen says nothing of whose Bill, which, or
 * how much (review finding 3). The detail is in the app, once the Member opens it and is signed in.
 */
export const REMINDER_TEXT = 'A Bill is due'

/** CAT-27: the reminders still to come, at the instants the server gave (review finding 12), each with the generic words. */
export const reminders = (due: readonly Due[], now: number): Reminder[] => due.filter((reminder) => Date.parse(reminder.at) > now).map((reminder) => ({ ...reminder, title: REMINDER_TEXT }))

const listeners = new Set<() => void>()

/** A Bill or a Cycle changed: the phone's reminders are worked out again (review finding 12). */
export const remindersChanged = () => listeners.forEach((listener) => listener())

/** Calls `listener` whenever a Bill or a Cycle changes; returns how to stop. */
export function onRemindersChanged(listener: () => void) {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}
