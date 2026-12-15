// Your Zone (fidelity pass, 2026-12-09) — the real app's "Your
// Zone" screen (screenshot 08): a blue header (back arrow, "Your
// Zone", "Change") over a map with orange store pins. Real data
// only: store pins are the pickup stores of the driver's current
// offered / in-progress trips (same derivation as Home); with no
// current trips the map shows just the zone-centre toggle pin.
// "Change" opens the same zone picker as Home's "Change zone" pill
// (PortalMap's controlled picker props), so there is exactly one
// picker. The "+$6.00" tooltip on one pin in the screenshot is a
// per-store surge marker — no such data exists, so it is not shown.
//
// Structure: ZoneView is the props-driven presentational view (no
// data hooks — the preview harness renders it with mock data); the
// default export loads the live data.

import { useState } from 'react'
import { Link } from 'react-router-dom'
import PortalMap, { type StorePin } from '../../components/PortalMap'
import { useLiveData } from '../../hooks/useLiveData'
import { loadAssignments } from '../../lib/driverData'
import { parseStoreLine } from '../../lib/tripFormat'
import { useDriver } from '../../state/driver'
import LoadingScreen from '../../components/LoadingScreen'

export interface ZoneViewProps {
  zone: string
  storePins: StorePin[]
}

export function ZoneView({ zone, storePins }: ZoneViewProps) {
  const [pickerOpen, setPickerOpen] = useState(false)
  return (
    <section className="portal-zone">
      <div className="portal-zone-head">
        <Link
          to="/driver"
          className="portal-zone-back"
          aria-label="Back to Home"
        >
          ‹
        </Link>
        <h2>Your Zone</h2>
        <button
          type="button"
          className="portal-zone-change"
          onClick={() => setPickerOpen((prev) => !prev)}
          aria-expanded={pickerOpen}
        >
          Change
        </button>
      </div>
      <PortalMap
        zone={zone}
        storePins={storePins}
        height={560}
        hideZonePill
        zonePickerOpen={pickerOpen}
        onZonePickerOpenChange={setPickerOpen}
      />
      <p className="portal-zone-note">
        The blue toggle marks the centre of your zone. Orange pins
        mark pickup stores for your current offers. This map does
        not track your live location.
      </p>
    </section>
  )
}

export default function Zone() {
  const { driver, driverId } = useDriver()

  const { data, loading, error, refresh } = useLiveData(
    async () => {
      if (!driverId) throw new Error('You need to sign in.')
      const assignments = await loadAssignments(driverId)
      const storePins: StorePin[] = assignments
        .filter(
          (a) =>
            (a.assignment.status === 'offered' ||
              a.assignment.status === 'accepted') &&
            a.delivery,
        )
        .map((a) => ({
          address: a.delivery!.pickup_address,
          label: parseStoreLine(a.delivery!.pickup_address).store,
        }))
      return { storePins }
    },
    [driverId],
    'Could not load your zone. Try again.',
  )

  if (loading) {
    return (
      <section>
        <h2 className="section-title">Your Zone</h2>
        <p className="empty">
          <LoadingScreen size="sm" />
        </p>
      </section>
    )
  }

  if (error || !data) {
    return (
      <section>
        <h2 className="section-title">Your Zone</h2>
        <p className="error">{error || 'Could not load your zone.'}</p>
        <button className="link" onClick={() => void refresh()}>
          Try again
        </button>
      </section>
    )
  }

  return (
    <ZoneView zone={driver.zone || 'Riverside'} storePins={data.storePins} />
  )
}
