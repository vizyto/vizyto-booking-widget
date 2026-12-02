// The rules of the month calendar and of the hour list, without any rendering:
// which months a horizon covers, which weeks of a month are shown, how full a day
// is, and which part of the day an hour belongs to. One wording and one set of
// numbers with the app (vizyto packages/shared: `getAvailabilityLevel`,
// `slotDayParts`, `BookingMonthCalendar`).
import { monthMatrix, monthOf, ymd } from './dates'

export type AvailabilityLevel = 'high' | 'medium' | 'low' | 'none'

/** The app's thresholds: 12 free starts and more is plenty, 5 and more is some. */
export function availabilityLevel(count: number | null | undefined): AvailabilityLevel {
  if (!count || count <= 0) return 'none'
  if (count >= 12) return 'high'
  return count >= 5 ? 'medium' : 'low'
}

/** The months a horizon (ordered YYYY-MM-DD days) covers, in order. */
export function horizonMonths(days: string[]): { year: number; month: number }[] {
  const seen = new Set<string>()
  const out: { year: number; month: number }[] = []
  for (const d of days) {
    const key = d.slice(0, 7)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(monthOf(d))
  }
  return out
}

/**
 * The cells of one month, Monday first ('' = outside the month), without the
 * weeks that lie wholly before `first` (the first day that can be picked). The
 * week of `first` stays whole, so the grid still reads as a calendar, and the
 * last week always stays, so a month is never empty.
 */
export function monthCells(year: number, month: number, first: string): string[] {
  const weeks = monthMatrix(year, month)
  let live = 0
  while (live < weeks.length - 1 && weeks[live]!.every((d) => !d || d < first)) live++
  return weeks.slice(live).flat()
}

// ---- The week strip (vizyto #1189) -----------------------------------------
// After the customer taps a day the month folds to the week that holds it, so the
// hours come up on a phone. The app's `utils/bookingWeek`, on the horizon instead
// of a month offset: the strip pages only over weeks that hold a horizon day.

const addDays = (d: string, n: number) => {
  const date = new Date(d + 'T00:00:00')
  date.setDate(date.getDate() + n)
  return ymd(date)
}

/** Monday of the week that holds `d`. */
export function weekStartOf(d: string): string {
  return addDays(d, -((new Date(d + 'T00:00:00').getDay() + 6) % 7))
}

/** The seven days of the week that starts on `weekStart`. */
export function weekDates(weekStart: string): string[] {
  return Array.from({ length: 7 }, (_, i) => addDays(weekStart, i))
}

/** Whether `d` lies in the week that starts on `weekStart`. */
export function weekHolds(weekStart: string, d: string): boolean {
  return d >= weekStart && d <= addDays(weekStart, 6)
}

export function shiftWeek(weekStart: string, direction: -1 | 1): string {
  return addDays(weekStart, direction * 7)
}

/** Whether the strip may page that way: the next week still holds a horizon day. */
export function canShiftWeek(weekStart: string, direction: -1 | 1, days: string[]): boolean {
  if (!days.length) return false
  const next = shiftWeek(weekStart, direction)
  return direction < 0 ? addDays(next, 6) >= days[0]! : next <= days[days.length - 1]!
}

/**
 * The day whose month names the strip: the picked day while it is in the strip,
 * else the week's Thursday, so a week across two months is named after the one
 * holding most of it.
 */
export function weekMonthAnchor(weekStart: string, picked: string): string {
  return picked && weekHolds(weekStart, picked) ? picked : addDays(weekStart, 3)
}

/** The time-of-day sections of a slot list. */
export const DAY_PARTS = ['Rano', 'Popołudnie', 'Wieczór'] as const

/** Morning ends at 12:00, evening starts at 18:00 (the slot's LOCAL hour). */
export const dayPartIndex = (hour: number): 0 | 1 | 2 => (hour < 12 ? 0 : hour < 18 ? 1 : 2)
