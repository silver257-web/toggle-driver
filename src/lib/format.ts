// Shared formatting helpers for the Driver Portal (Stage 4).
// No sample or placeholder values live here — everything formats
// real data coming back from Supabase.

import type {
  PayoutRow,
  PayoutStatus,
  PayoutTransactionRow,
} from './database.types'

/** Money as $12.34. Amounts come from numeric(12,2) columns. */
export const money = (n: number): string => `$${Number(n).toFixed(2)}`

/** Short date, e.g. "Dec 1, 2026". Returns '—' for null/blank. */
export function formatDate(value: string | null | undefined): string {
  if (!value) return '—'
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return '—'
  return d.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  })
}

/**
 * Date-only value, e.g. "Jun 15, 1990" (Stage 12 fix, item 17).
 * Date columns (driver date of birth, licence expiry, document
 * expiry) store a calendar date with no time, but `new Date("1990-
 * 06-15")` parses it as UTC midnight — formatting that in a US
 * timezone then shows June 14, one day early, so the admin view
 * disagreed with the driver view. Parsing the date part as UTC and
 * formatting in UTC keeps the stored calendar date exactly.
 * Falls back to formatDate() for values that are not a plain
 * YYYY-MM-DD date (e.g. a timestamptz, which keeps local time).
 */
export function formatDateOnly(value: string | null | undefined): string {
  if (!value) return '—'
  const datePart = value.slice(0, 10)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(datePart)) return formatDate(value)
  const d = new Date(`${datePart}T00:00:00Z`)
  if (Number.isNaN(d.getTime())) return '—'
  return d.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  })
}

/** Date + time, e.g. "Dec 1, 2026, 2:30 PM". Returns '—' for null/blank. */
export function formatDateTime(value: string | null | undefined): string {
  if (!value) return '—'
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return '—'
  return d.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}

/** Short relative time, e.g. "10 min ago", "Yesterday". */
export function timeAgo(value: string | null | undefined): string {
  if (!value) return ''
  const then = new Date(value).getTime()
  if (Number.isNaN(then)) return ''
  const seconds = Math.max(0, Math.floor((Date.now() - then) / 1000))
  if (seconds < 60) return 'Just now'
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours} hr ago`
  const days = Math.floor(hours / 24)
  if (days === 1) return 'Yesterday'
  if (days < 7) return `${days} days ago`
  return formatDate(value)
}

/**
 * The readable message out of any thrown value, or null when there
 * is none. Supabase/PostgREST failures arrive as PLAIN OBJECTS
 * ({ code, message, ... }), not Error instances — `err instanceof
 * Error` is false for them, so a catch that only reads
 * err.message on Errors swallows the real reason and shows a
 * generic fallback instead. That is what hid the KYC video-step
 * save failure ("Could not save this step. Try again.") while the
 * database was really saying something specific. Always read the
 * message through here, never through an instanceof check alone.
 */
export function errorMessage(err: unknown): string | null {
  if (err instanceof Error) {
    const message = err.message.trim()
    return message.length > 0 ? message : null
  }
  if (typeof err === 'string') {
    const message = err.trim()
    return message.length > 0 ? message : null
  }
  if (err && typeof err === 'object') {
    const message = (err as { message?: unknown }).message
    if (typeof message === 'string') {
      const trimmed = message.trim()
      if (trimmed.length > 0) return trimmed
    }
  }
  return null
}

/**
 * Turn any load/save failure into a plain-language message for the
 * driver. Supabase/PostgREST errors are technical ("new row violates
 * row-level security policy…") and must never be shown raw in the UI.
 * Messages we throw ourselves (validation, file checks) are already
 * plain language, so they pass through unchanged.
 */
export function friendlyError(err: unknown, fallback: string): string {
  const message = errorMessage(err)
  if (message) {
    const technical =
      /row-level security|violates|permission denied|42501|PGRST|JWT|relation "|column "|function |duplicate key|foreign key|invalid input syntax|coerce/i.test(
        message,
      )
    if (technical) return fallback
    if (message.length <= 200) return message
    return fallback
  }
  return fallback
}

/** Convert a datetime-local input value ("2026-12-01T14:30") to an
 *  ISO string for a timestamptz column, or null when blank. */
export function localInputToIso(value: string): string | null {
  if (!value.trim()) return null
  const d = new Date(value)
  return Number.isNaN(d.getTime()) ? null : d.toISOString()
}

/** Convert a timestamptz value to a datetime-local input value. */
export function isoToLocalInput(value: string | null | undefined): string {
  if (!value) return ''
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return ''
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** Stored payout status labels (mirrors PAYOUT_STATUS_LABELS in
 *  src/lib/financeData.ts — keep the two in step). */
const PAYOUT_STATUS_LABELS: Record<PayoutStatus, string> = {
  under_review: 'Under review',
  processing: 'Processing',
  paid_out: 'Paid out',
}

/**
 * The DISPLAY status of a payout, derived from its ledger — the one
 * helper both the admin side (src/lib/financeData.ts) and the driver
 * side (src/lib/driverData.ts) use, so a payout never shows one
 * status to an admin and another to its driver. The stored
 * payouts.status is never changed here.
 *
 * Rules, from the payout's transactions (amounts in integer cents):
 * - Refunded + reversed totalling the payout amount → 'Reversed'.
 *   (A payout refunded $5.00 then reversed $15.50 of $20.50 is
 *   Reversed, not Paid out — Stage 12 live test D2.5.)
 * - Fully refunded and nothing reversed → 'Refunded'.
 * - Partly refunded → 'Partially refunded'.
 * - Partly reversed and nothing refunded → 'Partially reversed'.
 * - Otherwise the stored status label. In particular a 'failed'
 *   ledger row (a payout that could not be paid and returned to
 *   under review) never becomes the current state: a failed-then-
 *   paid payout shows 'Paid out', with the failed attempt visible
 *   only in its ledger history.
 */
export function displayPayoutStatus(
  payout: Pick<PayoutRow, 'amount' | 'status'>,
  transactions: Array<
    Pick<PayoutTransactionRow, 'transaction_type' | 'amount'>
  >,
): string {
  const amountCents = Math.round(payout.amount * 100)
  const refundedCents = transactions
    .filter((t) => t.transaction_type === 'refunded')
    .reduce((s, t) => s + Math.round(t.amount * 100), 0)
  const reversedCents = transactions
    .filter((t) => t.transaction_type === 'reversed')
    .reduce((s, t) => s + Math.round(t.amount * 100), 0)
  if (reversedCents > 0 && reversedCents === amountCents - refundedCents) {
    return 'Reversed'
  }
  if (refundedCents > 0 && refundedCents === amountCents) {
    return 'Refunded'
  }
  if (refundedCents > 0 && refundedCents < amountCents) {
    return 'Partially refunded'
  }
  if (reversedCents > 0 && reversedCents < amountCents) {
    return 'Partially reversed'
  }
  return PAYOUT_STATUS_LABELS[payout.status] ?? payout.status
}
