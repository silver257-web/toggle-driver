// Driver Home map (portal redesign, 2026-12-08) — Leaflet +
// OpenStreetMap, same stack as the rest of the site.
//
// What it shows:
// * The blue toggle pin marks the centre of the driver's zone.
//   There is NO live GPS in this app, so the pin is the zone
//   centre, not a tracked location — the info button says so.
// * Store pins mark the pickup addresses of the driver's current
//   offered / in-progress assignments (geocoded, cached). With no
//   current assignments there are no store pins — an honest empty
//   state, never invented stores. Store pins are the real app's
//   orange ring with a blue toggle centre (Your Zone screenshot).
// * "Change zone" opens the zone picker (the same four zones as
//   sign-up). Picking one saves it to the driver's auth metadata
//   (where sign-up wrote it) and updates the portal immediately.
//   The Zone page drives the same picker from its header "Change"
//   button instead (hideZonePill + the controlled zonePickerOpen
//   props), so there is exactly one picker.
// * Right-edge controls: stores on/off, an info popover, and
//   re-centre on the zone — white rounded squares like the app.

import { useEffect, useRef, useState } from 'react'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import { geocodeAddress, type LatLng } from '../lib/geocode'
import { ZONES } from '../lib/tripFormat'
import { supabase } from '../lib/supabase'
import { useDriver } from '../state/driver'
import LoadingScreen from './LoadingScreen'

export interface StorePin {
  address: string
  label: string
}

interface PortalMapProps {
  zone: string
  storePins: StorePin[]
  /** Map height in pixels. Default 340. */
  height?: number
  /** Hide the "Change zone" pill — the Zone page drives the zone
   *  picker from its own header "Change" button instead. */
  hideZonePill?: boolean
  /** Controlled zone-picker state (Zone page). When omitted, the
   *  pill toggles the picker internally. */
  zonePickerOpen?: boolean
  onZonePickerOpenChange?: (open: boolean) => void
}

const TOGGLE_SVG =
  '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round"><path d="M12 3.5 V9"/><path d="M12 15 V20.5"/><path d="M4.2 7.5 L9 10.2"/><path d="M15 13.8 L19.8 16.5"/><path d="M4.2 16.5 L9 13.8"/><path d="M15 10.2 L19.8 7.5"/><circle cx="12" cy="12" r="2.1" fill="#fff" stroke="none"/></svg>'

/** Store pin (real app, Your Zone screenshot): an orange ring with
 *  a blue toggle centre — the Walmart store mark. One self-contained
 *  SVG; the stylesheet only sizes it and drops the shadow. */
const STORE_SVG =
  '<svg width="34" height="34" viewBox="0 0 34 34">' +
  '<circle cx="17" cy="17" r="15.5" fill="#f5820b" stroke="#fff" stroke-width="2"/>' +
  '<circle cx="17" cy="17" r="10.5" fill="#0071dc"/>' +
  '<g transform="translate(8,8) scale(0.75)" fill="none" stroke="#ffc220" stroke-width="3.2" stroke-linecap="round">' +
  '<path d="M12 3.5 V9"/><path d="M12 15 V20.5"/><path d="M4.2 7.5 L9 10.2"/><path d="M15 13.8 L19.8 16.5"/><path d="M4.2 16.5 L9 13.8"/><path d="M15 10.2 L19.8 7.5"/>' +
  '<circle cx="12" cy="12" r="2.1" fill="#ffc220" stroke="none"/>' +
  '</g></svg>'

function driverPinIcon(): L.DivIcon {
  return L.divIcon({
    className: 'portal-map-driver-pin',
    html: TOGGLE_SVG,
    iconSize: [44, 44],
    iconAnchor: [22, 22],
  })
}

function storePinIcon(): L.DivIcon {
  return L.divIcon({
    className: 'portal-map-store-pin',
    html: STORE_SVG,
    iconSize: [34, 34],
    iconAnchor: [17, 17],
  })
}

export default function PortalMap({
  zone,
  storePins,
  height = 340,
  hideZonePill = false,
  zonePickerOpen,
  onZonePickerOpenChange,
}: PortalMapProps) {
  const { setDriver, flash } = useDriver()
  const containerRef = useRef<HTMLDivElement | null>(null)
  const mapRef = useRef<L.Map | null>(null)
  const pinsLayerRef = useRef<L.LayerGroup | null>(null)
  const [centre, setCentre] = useState<LatLng | null>(null)
  const [loading, setLoading] = useState(true)
  const [showStores, setShowStores] = useState(true)
  const [showInfo, setShowInfo] = useState(false)
  const [showZonesInternal, setShowZonesInternal] = useState(false)
  // Controlled when the caller passes zonePickerOpen (Zone page
  // header), uncontrolled otherwise (the "Change zone" pill).
  const showZones = zonePickerOpen ?? showZonesInternal
  function setShowZones(next: boolean) {
    if (onZonePickerOpenChange) onZonePickerOpenChange(next)
    else setShowZonesInternal(next)
  }
  const [zoneBusy, setZoneBusy] = useState(false)
  const [zoneError, setZoneError] = useState('')

  // Centre on the driver's zone (same "Zone, Illinois, USA" place
  // the old Home map used as its default).
  useEffect(() => {
    let cancelled = false
    setLoading(true)
    void geocodeAddress(`${zone || 'Riverside'}, Illinois, USA`).then(
      (coords) => {
        if (cancelled) return
        setCentre(coords)
        setLoading(false)
      },
    )
    return () => {
      cancelled = true
    }
  }, [zone])

  // Build the Leaflet map once the centre is known.
  useEffect(() => {
    if (!centre) return
    const container = containerRef.current
    if (!container) return
    const map = L.map(container, {
      scrollWheelZoom: false,
      attributionControl: true,
      zoomControl: false,
    })
    mapRef.current = map
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '© OpenStreetMap contributors',
    }).addTo(map)
    map.setView([centre.lat, centre.lng], 14)
    L.marker([centre.lat, centre.lng], { icon: driverPinIcon() })
      .addTo(map)
      .bindPopup('<strong>You are here</strong><br>Your zone centre')
    const pins = L.layerGroup().addTo(map)
    pinsLayerRef.current = pins
    return () => {
      map.remove()
      mapRef.current = null
      pinsLayerRef.current = null
    }
  }, [centre])

  // Store pins: geocode each unique pickup address (cached, queued
  // by the geocode helper) and place a pin. A failed lookup just
  // leaves that store off the map — never a broken pin.
  useEffect(() => {
    const pins = pinsLayerRef.current
    if (!pins) return
    pins.clearLayers()
    if (!showStores || storePins.length === 0) return
    let cancelled = false
    const seen = new Set<string>()
    const unique = storePins.filter((p) => {
      const key = p.address.trim().toLowerCase()
      if (!key || seen.has(key)) return false
      seen.add(key)
      return true
    })
    void Promise.all(
      unique.map(async (pin) => ({
        pin,
        coords: await geocodeAddress(pin.address),
      })),
    ).then((placed) => {
      if (cancelled) return
      for (const { pin, coords } of placed) {
        if (!coords) continue
        L.marker([coords.lat, coords.lng], { icon: storePinIcon() })
          .addTo(pins)
          .bindPopup(`<strong>${pin.label}</strong><br>${pin.address}`)
      }
    })
    return () => {
      cancelled = true
    }
  }, [storePins, showStores, centre])

  function recenter() {
    if (mapRef.current && centre) {
      mapRef.current.setView([centre.lat, centre.lng], 14)
    }
  }

  async function changeZone(next: string) {
    if (next === zone || zoneBusy) return
    setZoneBusy(true)
    setZoneError('')
    try {
      // The zone lives in the driver's auth metadata, written there
      // by sign-up — the same place the portal reads it from.
      const { error } = await supabase.auth.updateUser({
        data: { zone: next },
      })
      if (error) throw error
      setDriver({ zone: next })
      setShowZones(false)
      flash(`Zone changed to ${next}.`)
    } catch {
      setZoneError('Could not change your zone. Try again.')
    } finally {
      setZoneBusy(false)
    }
  }

  return (
    <div className="portal-map-wrap">
      {loading ? (
        <div className="map-loading" style={{ height }} aria-label="Loading map">
          <LoadingScreen size="sm" />
        </div>
      ) : (
        <div
          ref={containerRef}
          className="map-container portal-map"
          style={{ height }}
          role="img"
          aria-label={`Map of ${zone || 'your zone'}`}
        />
      )}

      {!hideZonePill && (
        <button
          type="button"
          className="portal-map-zone-pill"
          onClick={() => {
            setShowZones(!showZones)
            setShowInfo(false)
          }}
        >
          Change zone
        </button>
      )}

      <div className="portal-map-controls" role="group" aria-label="Map controls">
        <button
          type="button"
          className={`portal-map-control${showStores ? ' active' : ''}`}
          aria-label={showStores ? 'Hide store pins' : 'Show store pins'}
          title={showStores ? 'Hide store pins' : 'Show store pins'}
          onClick={() => setShowStores((prev) => !prev)}
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <path d="M4 20 V12 M10 20 V8 M16 20 v-5 M22 20 H2" />
          </svg>
        </button>
        <button
          type="button"
          className="portal-map-control"
          aria-label="About this map"
          title="About this map"
          onClick={() => {
            setShowInfo((prev) => !prev)
            setShowZones(false)
          }}
        >
          <span aria-hidden="true">i</span>
        </button>
        <button
          type="button"
          className="portal-map-control"
          aria-label="Centre map on your zone"
          title="Centre map on your zone"
          onClick={recenter}
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
            <circle cx="12" cy="12" r="6.5" />
            <circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none" />
            <path d="M12 2.5 V6 M12 18 V21.5 M2.5 12 H6 M18 12 h3.5" strokeLinecap="round" />
          </svg>
        </button>
      </div>

      {showInfo && (
        <div className="portal-map-popover">
          <p>
            The blue toggle marks the centre of your zone. Pins mark
            pickup stores for your current offers. This map does not
            track your live location.
          </p>
          <button
            type="button"
            className="link"
            onClick={() => setShowInfo(false)}
          >
            Close
          </button>
        </div>
      )}

      {showZones && (
        <div className="portal-map-zones" role="dialog" aria-label="Change zone">
          <p className="portal-map-zones-title">Change zone</p>
          {ZONES.map((z) => (
            <button
              key={z}
              type="button"
              className={`portal-map-zone-option${z === zone ? ' current' : ''}`}
              disabled={zoneBusy}
              onClick={() => void changeZone(z)}
            >
              {z}
              {z === zone && <span> • Current</span>}
            </button>
          ))}
          {zoneError && <p className="error">{zoneError}</p>}
          <button
            type="button"
            className="link"
            onClick={() => setShowZones(false)}
          >
            Cancel
          </button>
        </div>
      )}
    </div>
  )
}
