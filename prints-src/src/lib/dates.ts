/** Dates are YYYY-MM-DD. Days and weeks are on Eastern time wherever the phone or computer is. */
const ZONE = 'America/New_York'
let weekStarts = 0  // 0 = Sunday
/** The company's own setting (Setup > Money rules). */
export const setWeekStarts = (day: number) => { weekStarts = day }

const zoned = new Intl.DateTimeFormat('en-CA', { timeZone: ZONE, year: 'numeric', month: '2-digit', day: '2-digit' })
/** The day a moment falls on in the billing time zone. */
export const billingDay = (at: string | Date = new Date()) => zoned.format(new Date(at))

export function addDays(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}
/** First day of this date's billing week, moved by whole weeks. */
export function weekStart(date: string, weeks = 0): string {
  return addDays(date, weeks * 7 - ((new Date(`${date}T00:00:00Z`).getUTCDay() - weekStarts + 7) % 7))
}
