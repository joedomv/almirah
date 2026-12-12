/**
 * The day an instant falls on in the Almirah's time zone, as `YYYY-MM-DD`: every date the server writes or counts by is one
 * (health 7). Its own module, so the spending cap can use it without importing the core.
 */
export const dayIn = (timeZone: string) => {
  const format = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
  return (at: number) => format.format(at)
}
