// Calendar-week grouping helpers for the driver Earnings page
// (redesign 2026-12-08, from the real Toggle Driver app screenshot).
//
// Pure functions over the driver's real earning rows + adjustments —
// no data is invented here. Weeks are calendar weeks, Monday–Sunday,
// grouped by the year of the week's Monday, most recent first. Days
// in the future (after today) always total $0.
//
// "Confirmed Earnings" in our data = recorded driver_earnings rows
// (+ earnings_adjustments) in the period. Earnings rows are recorded
// by the admin when a delivered delivery's pay is approved — there is
// NO per-earning status. The three states under_review / processing
// / paid_out belong to PAYOUTS, not earnings, so no payout-state
// filter applies here at all.

import type {
  DriverEarningRow,
  EarningsAdjustmentRow,
} from './database.types'
import type { EarningsSummary } from './driverData'

const MONTHS = [
  'Jan.',
  'Feb.',
  'Mar.',
  'Apr.',
  'May',
  'Jun.',
  'Jul.',
  'Aug.',
  'Sep.',
  'Oct.',
  'Nov.',
  'Dec.',
]
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']

export interface WeekDayTotal {
  date: Date
  /** 'Mon' … 'Sun'. */
  label: string
  dayNum: number
  amount: number
  /** After today — always $0, never a real value. */
  isFuture: boolean
}

export interface WeekSummary {
  /** Local YYYY-MM-DD of the week's Monday. */
  key: string
  monday: Date
  sunday: Date
  /** 'Jan. 13 - Jan. 19' style. */
  label: string
  total: number
  days: WeekDayTotal[]
  rows: DriverEarningRow[]
  adjustments: EarningsAdjustmentRow[]
}

export interface YearGroup {
  /** Year of the week's Monday. */
  year: number
  weeks: WeekSummary[]
}

/** Monday 00:00 local of the week containing `date`. */
export function startOfWeek(date: Date): Date {
  const d = new Date(date)
  d.setHours(0, 0, 0, 0)
  // JS getDay(): 0 = Sunday … 6 = Saturday. Monday is 1.
  const offset = (d.getDay() + 6) % 7
  d.setDate(d.getDate() - offset)
  return d
}

/** Local YYYY-MM-DD, so a week key never shifts with timezones. */
export function weekKey(monday: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${monday.getFullYear()}-${pad(monday.getMonth() + 1)}-${pad(monday.getDate())}`
}

/** 'Jan. 13' style. */
export function shortDate(d: Date): string {
  return `${MONTHS[d.getMonth()]} ${d.getDate()}`
}

/** 'Jan. 13 - Jan. 19' style — the month is repeated, like the app. */
export function weekRangeLabel(monday: Date, sunday: Date): string {
  return `${shortDate(monday)} - ${shortDate(sunday)}`
}

function dayKey(d: Date): string {
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`
}

/**
 * Group an earnings summary into calendar weeks, most recent first,
 * grouped by the year of each week's Monday. Only weeks with
 * earnings are listed, plus the current week at the top even when
 * it is $0. Weeks after the current week are never listed.
 */
export function groupEarningsByWeek(
  earnings: EarningsSummary,
  now: Date = new Date(),
): YearGroup[] {
  const today = new Date(now)
  today.setHours(0, 0, 0, 0)
  const currentMonday = startOfWeek(now)

  interface WeekBucket {
    monday: Date
    rows: DriverEarningRow[]
    adjustments: EarningsAdjustmentRow[]
  }
  const buckets = new Map<string, WeekBucket>()
  const bucketFor = (monday: Date): WeekBucket => {
    const key = weekKey(monday)
    let bucket = buckets.get(key)
    if (!bucket) {
      bucket = { monday: new Date(monday), rows: [], adjustments: [] }
      buckets.set(key, bucket)
    }
    return bucket
  }

  for (const row of earnings.rows) {
    const created = new Date(row.created_at)
    if (Number.isNaN(created.getTime())) continue
    bucketFor(startOfWeek(created)).rows.push(row)
  }
  for (const adj of earnings.adjustments) {
    const created = new Date(adj.created_at)
    if (Number.isNaN(created.getTime())) continue
    bucketFor(startOfWeek(created)).adjustments.push(adj)
  }
  // The current week is always listed, even at $0.
  bucketFor(currentMonday)

  const weeks: WeekSummary[] = []
  for (const [key, bucket] of buckets) {
    // Never list a week after the current one.
    if (bucket.monday.getTime() > currentMonday.getTime()) continue
    const sunday = new Date(bucket.monday)
    sunday.setDate(bucket.monday.getDate() + 6)

    const days: WeekDayTotal[] = []
    for (let i = 0; i < 7; i++) {
      const date = new Date(bucket.monday)
      date.setDate(bucket.monday.getDate() + i)
      const k = dayKey(date)
      const isFuture = date.getTime() > today.getTime()
      // Future days are always $0 — no values invented.
      const amount = isFuture
        ? 0
        : bucket.rows
            .filter((r) => dayKey(new Date(r.created_at)) === k)
            .reduce((s, r) => s + r.amount, 0) +
          bucket.adjustments
            .filter((a) => dayKey(new Date(a.created_at)) === k)
            .reduce((s, a) => s + a.amount, 0)
      days.push({
        date,
        label: WEEKDAYS[i],
        dayNum: date.getDate(),
        amount,
        isFuture,
      })
    }

    weeks.push({
      key,
      monday: bucket.monday,
      sunday,
      label: weekRangeLabel(bucket.monday, sunday),
      total: days.reduce((s, d) => s + d.amount, 0),
      days,
      rows: bucket.rows,
      adjustments: bucket.adjustments,
    })
  }

  weeks.sort((a, b) => b.monday.getTime() - a.monday.getTime())

  const years: YearGroup[] = []
  for (const week of weeks) {
    const year = week.monday.getFullYear()
    const group = years.find((g) => g.year === year)
    if (group) group.weeks.push(week)
    else years.push({ year, weeks: [week] })
  }
  return years
}

/** The current calendar week's Monday key — used to find its row. */
export function currentWeekKey(now: Date = new Date()): string {
  return weekKey(startOfWeek(now))
}
