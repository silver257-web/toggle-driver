// Geocoding (Maps) — address text to coordinates, client-side,
// through OpenStreetMap Nominatim. Free, no API key, no account.
//
// Fair-use rules this module follows (Nominatim usage policy):
// * At most 1 request per second — requests are queued and spaced
//   at least 1,100 ms apart, so several maps on one page never
//   burst.
// * Results are cached in memory for the session, so the same
//   address is never geocoded twice.
// * The browser sends the site as the Referer automatically; no
//   key or token is involved.
//
// Limits, stated plainly: Nominatim is a shared public service, so
// it can be slow or briefly unavailable, and it can only find an
// address that OpenStreetMap knows. A failed or empty lookup is NOT
// an error the page should show — callers treat a null result as
// "no coordinates for this address" and fall back to showing the
// address as text (see MapView). Nothing here ever throws for a
// network or empty result.

export interface LatLng {
  lat: number
  lng: number
}

const NOMINATIM_URL = 'https://nominatim.openstreetmap.org/search'

/** In-memory cache: normalised address → coordinates, or null when
 *  Nominatim found nothing for it. */
const cache = new Map<string, LatLng | null>()

/** The queue: one request at a time, spaced ≥ 1,100 ms apart. */
let queue: Promise<void> = Promise.resolve()

function normalise(address: string): string {
  return address.trim().replace(/\s+/g, ' ').toLowerCase()
}

async function fetchOne(address: string): Promise<LatLng | null> {
  const url = `${NOMINATIM_URL}?format=json&limit=1&q=${encodeURIComponent(address)}`
  const response = await fetch(url, {
    headers: { Accept: 'application/json' },
  })
  if (!response.ok) return null
  const results: unknown = await response.json()
  if (!Array.isArray(results) || results.length === 0) return null
  const first = results[0] as { lat?: unknown; lon?: unknown }
  const lat = Number(first.lat)
  const lng = Number(first.lon)
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null
  return { lat, lng }
}

/**
 * Geocode one address to coordinates, or null when Nominatim cannot
 * place it. Results are cached in memory; requests are queued at
 * most one per second. Never throws — any failure resolves to null
 * so the map can degrade gracefully instead of breaking the page.
 */
export function geocodeAddress(address: string): Promise<LatLng | null> {
  const key = normalise(address)
  if (!key) return Promise.resolve(null)
  if (cache.has(key)) return Promise.resolve(cache.get(key) ?? null)

  const work = queue.then(async () => {
    try {
      let result = await fetchOne(address)
      if (!result) {
        // Admin-typed pickup addresses usually start with the store
        // name and number ("Walmart RIVERSIDE #1234, 100 Riverside
        // Road, ..."), which Nominatim cannot place as a whole. Try
        // again with just the street part after the first comma —
        // still spaced ≥ 1,100 ms from the previous request, so the
        // fair-use rule holds. A miss on both is cached as null.
        const afterComma = address.split(',').slice(1).join(',').trim()
        if (afterComma) {
          await new Promise((resolve) => setTimeout(resolve, 1100))
          result = await fetchOne(afterComma)
        }
      }
      cache.set(key, result)
      return result
    } catch {
      // Network failure, blocked request, bad JSON — no coordinates,
      // and not cached as a miss, so a later visit retries.
      return null
    } finally {
      // Space the next queued request at least 1,100 ms after this
      // one finished.
      await new Promise((resolve) => setTimeout(resolve, 1100))
    }
  })
  // Keep the chain alive even if a step rejects (it should not —
  // fetchOne's failures are caught above — but a broken chain would
  // stall every later geocode).
  queue = work.then(
    () => undefined,
    () => undefined,
  )
  return work
}

/** Clear the in-memory cache (used by tests / manual re-checks). */
export function clearGeocodeCache(): void {
  cache.clear()
}
