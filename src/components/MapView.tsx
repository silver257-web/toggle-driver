// Shared map (Maps) — Leaflet + OpenStreetMap, free, no API key,
// no account, no paid provider. One component for every map on the
// site: driver Home, assignment cards, admin tracking detail and
// admin delivery detail.
//
// What it shows: a pickup pin and a destination pin with a straight
// route line between them, fitted to both pins. Addresses arrive as
// TEXT (deliveries store no coordinates) and are geocoded
// client-side by src/lib/geocode.ts (Nominatim, cached, at most one
// request per second).
//
// What it does NOT show: live driver positions, live GPS, or
// turn-by-turn navigation — none of those exist. See docs/BACKEND.md.
//
// Graceful failure: if an address cannot be placed on the map, the
// map is never rendered half-broken — the component shows the
// addresses as text with a plain-language note instead, and the page
// keeps working. The Leaflet instance is removed on unmount, so
// changing routes never leaks a map.

import { useEffect, useRef, useState } from 'react'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import { geocodeAddress, type LatLng } from '../lib/geocode'
import LoadingScreen from './LoadingScreen'

export interface MapLocation {
  /** Short label for the pin, e.g. "Pickup" or "Destination". */
  label: string
  /** Address text as stored on the delivery. */
  address: string
  /** Coordinates when already known; otherwise geocoded here. */
  coords?: LatLng | null
}

interface MapViewProps {
  pickup?: MapLocation | null
  destination?: MapLocation | null
  /** Place name to centre on when there is no pickup or destination
   *  (the driver's service area / zone). Falls back to a neutral US
   *  view when it cannot be placed either. */
  defaultPlace?: string | null
  /** Plain-language note shown under the map. */
  note?: string
  /** Map height in pixels. Default 220. */
  height?: number
  /** Render the pickup pin as the blue toggle mark (offer detail)
   *  instead of the default "P" letter pin. The destination pin is
   *  unchanged. Defaults to false — every other caller keeps the
   *  letter pins exactly as before. */
  togglePickup?: boolean
  /** Hide the Leaflet zoom control — the offer-detail map strip in
   *  the real app shows a clean map with no +/- buttons. The
   *  attribution stays (the tile licence requires it). Defaults to
   *  false — every other caller keeps the controls. */
  hideZoom?: boolean
}

/** Neutral US view, used when there is nothing to place. */
const US_VIEW: { center: LatLng; zoom: number } = {
  center: { lat: 39.8283, lng: -98.5795 },
  zoom: 4,
}

type Phase =
  | 'loading'
  | 'ready'
  | 'default'
  | 'unavailable'

function pinIcon(letter: string): L.DivIcon {
  return L.divIcon({
    className: 'toggle-map-pin',
    html: `<span>${letter}</span>`,
    iconSize: [30, 30],
    iconAnchor: [15, 15],
  })
}

/** Blue circle with the white toggle mark — the same toggle as
 *  ToggleMark / PortalMap's zone pin, inlined so the map pin needs
 *  no extra stylesheet. Used for the pickup pin on the offer
 *  detail, matching the reference screenshot's toggle pin. */
const TOGGLE_PIN_SVG =
  '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round"><path d="M12 3.5 V9"/><path d="M12 15 V20.5"/><path d="M4.2 7.5 L9 10.2"/><path d="M15 13.8 L19.8 16.5"/><path d="M4.2 16.5 L9 13.8"/><path d="M15 10.2 L19.8 7.5"/><circle cx="12" cy="12" r="2.1" fill="#fff" stroke="none"/></svg>'

function togglePinIcon(): L.DivIcon {
  return L.divIcon({
    className: 'toggle-map-pin',
    html:
      '<span style="width:34px;height:34px;display:flex;align-items:center;justify-content:center;border-radius:50%;background:#0071ce;border:2px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,0.35);">' +
      TOGGLE_PIN_SVG +
      '</span>',
    iconSize: [34, 34],
    iconAnchor: [17, 17],
  })
}

export default function MapView({
  pickup,
  destination,
  defaultPlace,
  note,
  height = 220,
  togglePickup = false,
  hideZoom = false,
}: MapViewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const mapRef = useRef<L.Map | null>(null)
  const [phase, setPhase] = useState<Phase>('loading')
  const [points, setPoints] = useState<{
    pickup?: LatLng
    destination?: LatLng
    centre?: LatLng
  }>({})

  const pickupAddress = pickup?.address ?? ''
  const destinationAddress = destination?.address ?? ''

  // Resolve coordinates for whatever this map needs to show.
  useEffect(() => {
    let cancelled = false

    async function resolve() {
      setPhase('loading')
      if (pickupAddress || destinationAddress) {
        const [pickupCoords, destinationCoords] = await Promise.all([
          pickup?.coords ?? (pickupAddress ? geocodeAddress(pickupAddress) : Promise.resolve(null)),
          destination?.coords ??
            (destinationAddress
              ? geocodeAddress(destinationAddress)
              : Promise.resolve(null)),
        ])
        if (cancelled) return
        if (!pickupCoords && !destinationCoords) {
          // Neither end could be placed — show the addresses as text
          // instead of a map with nothing on it.
          setPoints({})
          setPhase('unavailable')
          return
        }
        setPoints({
          pickup: pickupCoords ?? undefined,
          destination: destinationCoords ?? undefined,
        })
        setPhase('ready')
        return
      }
      if (defaultPlace) {
        const centre = await geocodeAddress(defaultPlace)
        if (cancelled) return
        if (centre) {
          setPoints({ centre })
          setPhase('ready')
          return
        }
      }
      // No delivery and no placeable service area — the neutral US
      // view is the intended default, not a failure.
      setPoints({})
      setPhase('default')
    }

    void resolve()
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pickupAddress, destinationAddress, defaultPlace])

  // Build the Leaflet map once coordinates (or the default view) are
  // known, and remove it on unmount or when the points change.
  useEffect(() => {
    if (phase !== 'ready' && phase !== 'default') return
    const container = containerRef.current
    if (!container) return

    const map = L.map(container, {
      scrollWheelZoom: false,
      attributionControl: true,
      zoomControl: !hideZoom,
    })
    mapRef.current = map
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '© OpenStreetMap contributors',
    }).addTo(map)

    const placed: Array<[number, number]> = []
    if (points.pickup) {
      L.marker([points.pickup.lat, points.pickup.lng], {
        icon: togglePickup ? togglePinIcon() : pinIcon('P'),
      })
        .addTo(map)
        .bindPopup(
          `<strong>${pickup?.label ?? 'Pickup'}</strong><br>${pickupAddress}`,
        )
      placed.push([points.pickup.lat, points.pickup.lng])
    }
    if (points.destination) {
      L.marker([points.destination.lat, points.destination.lng], {
        icon: pinIcon('D'),
      })
        .addTo(map)
        .bindPopup(
          `<strong>${destination?.label ?? 'Destination'}</strong><br>${destinationAddress}`,
        )
      placed.push([points.destination.lat, points.destination.lng])
    }
    if (placed.length === 2) {
      L.polyline(placed, { color: '#0071CE', weight: 4 }).addTo(map)
      map.fitBounds(L.latLngBounds(placed), { padding: [30, 30] })
    } else if (placed.length === 1) {
      map.setView(placed[0], 12)
    } else if (points.centre) {
      map.setView([points.centre.lat, points.centre.lng], 11)
    } else {
      map.setView([US_VIEW.center.lat, US_VIEW.center.lng], US_VIEW.zoom)
    }

    return () => {
      map.remove()
      mapRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, points])

  if (phase === 'unavailable') {
    return (
      <div className="map-wrap">
        <div className="map-fallback" style={{ minHeight: height }}>
          <p>
            <strong>
              Map not available for this address — showing addresses
              instead.
            </strong>
          </p>
          {pickupAddress && (
            <p>
              {pickup?.label ?? 'Pickup'}: {pickupAddress}
            </p>
          )}
          {destinationAddress && (
            <p>
              {destination?.label ?? 'Destination'}: {destinationAddress}
            </p>
          )}
          <p className="field-hint">
            The map could not place this address. The addresses above
            are still correct — try again later if the map is needed.
          </p>
        </div>
        {note && <p className="map-note">{note}</p>}
      </div>
    )
  }

  return (
    <div className="map-wrap">
      {phase === 'loading' ? (
        <div
          className="map-loading"
          style={{ height }}
          aria-label="Loading map"
        >
          <LoadingScreen size="sm" />
        </div>
      ) : (
        <div
          ref={containerRef}
          className="map-container"
          style={{ height }}
          role="img"
          aria-label={
            pickupAddress && destinationAddress
              ? `Map from ${pickupAddress} to ${destinationAddress}`
              : defaultPlace
                ? `Map of ${defaultPlace}`
                : 'Map'
          }
        />
      )}
      {note && <p className="map-note">{note}</p>}
    </div>
  )
}
