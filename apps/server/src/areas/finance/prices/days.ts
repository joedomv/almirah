// Days as `YYYY-MM-DD`, and the weekdays markets trade on.

export const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10)
export const isWeekday = (day: string) => ![0, 6].includes(new Date(`${day}T00:00:00Z`).getUTCDay())

/** The weekday before `day`. */
export function weekdayBefore(day: string) {
  let d = addDays(day, -1)
  while (!isWeekday(d)) d = addDays(d, -1)
  return d
}
/** `day` if it is a weekday, else the weekday before it. */
export const weekdayOnOrBefore = (day: string) => (isWeekday(day) ? day : weekdayBefore(day))

/** The weekdays from `from` to `to`, both included. */
export function weekdays(from: string, to: string) {
  const days: string[] = []
  for (let d = from; d <= to; d = addDays(d, 1)) if (isWeekday(d)) days.push(d)
  return days
}

/** Every day from `from` to `to`, both included. */
export function daysBetween(from: string, to: string) {
  const days: string[] = []
  for (let d = from; d <= to; d = addDays(d, 1)) days.push(d)
  return days
}
