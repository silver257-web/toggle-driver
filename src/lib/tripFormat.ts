// Shared trip formatting for the driver portal redesign
// (2026-12-08) — the Home offer card, the Offers list card and the
// offer detail all render the same trip the same way, from the same
// real delivery data. No sample or placeholder values live here.

import type { DeliveryRow } from './database.types'
import type { LiveOffer } from './driverData'

/**
 * The zones a driver can pick, mirroring the sign-up form's zone
 * list (src/pages/Register.tsx). Kept here so the Home map's
 * "Change zone" picker offers exactly the same choices.
 */
export const ZONES = [
  'Riverside',
  'Downtown',
  'North Hills',
  'Airport / Westside',
] as const

/**
 * Split a stored pickup address into a store line and a street
 * address line. Admins type the pickup as "Store Name #123, street,
 * city, state" — the part before the first comma is the store, the
 * rest is the address. A plain street address with no store name
 * just shows as-is on the store line and has no separate address
 * line. Never invents a store name.
 */
export function parseStoreLine(address: string): {
  store: string
  street: string
} {
  const trimmed = address.trim()
  const comma = trimmed.indexOf(',')
  if (comma === -1) return { store: trimmed, street: '' }
  return {
    store: trimmed.slice(0, comma).trim(),
    street: trimmed.slice(comma + 1).trim(),
  }
}

/** Short time, e.g. "8:38 AM". Returns null for a bad value. */
export function formatTimeShort(value: string | null | undefined): string | null {
  if (!value) return null
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return null
  return d.toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: '2-digit',
  })
}

/**
 * How the pickup time reads on a trip card. A scheduled pickup
 * shows its time ("8:38 AM"); an unscheduled one is ASAP, with the
 * app's standard "arrive within 25 mins" wording from the
 * reference screenshots.
 */
export function pickupTiming(delivery: DeliveryRow): string {
  const time = formatTimeShort(delivery.scheduled_pickup_at)
  return time ?? 'ASAP (arrive within 25 mins)'
}

/**
 * The trip-type tag. Every delivery in this system is a shopping
 * trip; an express (or urgent) priority reads "Express Shopping",
 * anything else reads "Shopping".
 */
export function tripTag(delivery: DeliveryRow): string {
  return delivery.priority === 'express' || delivery.priority === 'urgent'
    ? 'Express Shopping'
    : 'Shopping'
}

/**
 * Stops on a trip. The delivery model has one pickup address and
 * one destination address, so a trip is always 2 stops: 1 pickup
 * and 1 drop-off. Multi-drop-off trips are not something the data
 * model supports — see the Home / Offers reports.
 */
export const TRIP_STOPS = 2
export const TRIP_DROPOFFS = 1

/** "2 stops • 10.2 miles • 37 mins" — miles/minutes are left off
 *  when the route could not be worked out, never guessed. */
export function formatTripLine(
  miles: number | null,
  minutes: number | null,
): string {
  const parts = [`${TRIP_STOPS} stops`]
  if (miles !== null && minutes !== null) {
    parts.push(`${miles.toFixed(1)} miles`, `${minutes} mins`)
  }
  return parts.join(' • ')
}

/**
 * "Popular offer times" — for each hour 6a–9p, how many of the
 * driver's currently eligible offers are in their window during
 * that hour today. An offer with no time window is available all
 * day, so it counts for every hour. An offer whose window does not
 * touch today counts for none. Hours use the driver's local time.
 */
export function popularOfferTimes(offers: LiveOffer[]): number[] {
  const counts = new Array<number>(16).fill(0)
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const tomorrow = new Date(today)
  tomorrow.setDate(today.getDate() + 1)
  for (const { offer } of offers) {
    const start = offer.starts_at ? new Date(offer.starts_at) : today
    const end = offer.ends_at ? new Date(offer.ends_at) : tomorrow
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) continue
    if (end <= today || start >= tomorrow) continue
    for (let h = 6; h <= 21; h++) {
      const hourStart = new Date(today)
      hourStart.setHours(h, 0, 0, 0)
      const hourEnd = new Date(hourStart)
      hourEnd.setHours(h + 1, 0, 0, 0)
      if (start < hourEnd && end > hourStart) counts[h - 6] += 1
    }
  }
  return counts
}

/** Hour labels for the chart axis: 6a, 9a, 12p, 3p, 6p, 9p. */
export const CHART_HOUR_LABELS: Array<{ hour: number; label: string }> = [
  { hour: 6, label: '6a' },
  { hour: 9, label: '9a' },
  { hour: 12, label: '12p' },
  { hour: 15, label: '3p' },
  { hour: 18, label: '6p' },
  { hour: 21, label: '9p' },
]
