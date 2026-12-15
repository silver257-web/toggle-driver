// Driving route (Maps) — real road distance and drive time between
// two addresses, through the public OSRM demo server
// (router.project-osrm.org), which routes on the same OpenStreetMap
// data as the map tiles. Free, no API key, no account.
//
// This is a best-effort lookup, exactly like geocoding: it NEVER
// throws and NEVER invents a number. When the route cannot be
// worked out (no coordinates, OSRM down, bad response), callers get
// null and show the trip without miles/minutes instead of guessing.
// Results are cached in memory for the session, so the same trip is
// never routed twice.

import { geocodeAddress } from './geocode'

export interface RouteInfo {
  /** Road distance in miles, one decimal place. */
  miles: number
  /** Drive time in whole minutes. */
  minutes: number
}

const OSRM_URL = 'https://router.project-osrm.org/route/v1/driving'

/** In-memory cache: normalised "pickup|destination" → route, or
 *  null when the route could not be worked out. */
const cache = new Map<string, RouteInfo | null>()

function normalise(address: string): string {
  return address.trim().replace(/\s+/g, ' ').toLowerCase()
}

async function fetchRoute(
  from: { lat: number; lng: number },
  to: { lat: number; lng: number },
): Promise<RouteInfo | null> {
  const url =
    `${OSRM_URL}/${from.lng},${from.lat};${to.lng},${to.lat}` +
    '?overview=false&alternatives=false'
  const response = await fetch(url, { headers: { Accept: 'application/json' } })
  if (!response.ok) return null
  const body: unknown = await response.json()
  const routes = (body as { routes?: unknown })?.routes
  if (!Array.isArray(routes) || routes.length === 0) return null
  const first = routes[0] as { distance?: unknown; duration?: unknown }
  const distance = Number(first.distance)
  const duration = Number(first.duration)
  if (!Number.isFinite(distance) || !Number.isFinite(duration)) return null
  return {
    miles: Math.round((distance / 1609.34) * 10) / 10,
    minutes: Math.max(1, Math.round(duration / 60)),
  }
}

/**
 * Road distance and drive time from the pickup address to the
 * destination address, or null when it cannot be worked out.
 * Addresses are geocoded through the cached Nominatim helper first
 * (same queue and cache as the map). Never throws.
 */
export async function getRoute(
  pickupAddress: string,
  destinationAddress: string,
): Promise<RouteInfo | null> {
  const key = `${normalise(pickupAddress)}|${normalise(destinationAddress)}`
  if (!key.trim() || key === '|') return null
  if (cache.has(key)) return cache.get(key) ?? null
  try {
    const [from, to] = await Promise.all([
      geocodeAddress(pickupAddress),
      geocodeAddress(destinationAddress),
    ])
    if (!from || !to) {
      cache.set(key, null)
      return null
    }
    const route = await fetchRoute(from, to)
    cache.set(key, route)
    return route
  } catch {
    cache.set(key, null)
    return null
  }
}
