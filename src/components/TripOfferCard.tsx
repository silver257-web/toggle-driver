// Trip offer card (driver portal redesign, 2026-12-08) — the one
// card format used everywhere a trip is offered: the active trip on
// Home, the offer list on the Offers page. It renders one delivery
// assignment from real data only:
//
// * Total = the delivery's driver_compensation (the driver's pay
//   for the trip — the base amount recorded by the admin; tips and
//   incentives are separate earning rows recorded after delivery,
//   so for an offered or in-progress trip there is no tip to show).
//   The "Total includes" box lists the Delivery pay, plus a Tip row
//   only when tip earning rows already exist for the delivery.
//   There is NO points system in the database, so the reference
//   screenshots' "1 point" chip is deliberately not rendered.
// * Stops: the delivery model has one pickup and one destination,
//   so a trip is always 2 stops / 1 drop-off.
// * Miles/minutes come from the real road route (OSRM) between the
//   pickup and destination addresses. While the route is loading —
//   or when it cannot be worked out — the card shows stops only,
//   never a guessed distance.
// * Store line: the pickup address as stored (see parseStoreLine).

import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  formatTripLine,
  parseStoreLine,
  pickupTiming,
  TRIP_DROPOFFS,
  tripTag,
} from '../lib/tripFormat'
import { getRoute, type RouteInfo } from '../lib/route'
import type { AssignmentWithDelivery } from '../lib/driverData'
import { money } from '../lib/format'
import { NavIcon } from './NavIcons'
import ToggleMark from './ToggleMark'

export type TripCardVariant = 'home' | 'list'

interface TripOfferCardProps {
  item: AssignmentWithDelivery
  variant: TripCardVariant
  /** Tip earning rows already recorded for this delivery, if any
   *  (only possible after delivery — normally absent). */
  tipAmount?: number
  /** Road route override — used ONLY by the screenshot preview
   *  harness, so the preview can show the real card with a route
   *  without waiting on the live OSRM lookup. Production never
   *  passes this. */
  routeOverride?: RouteInfo | null
  /** Open the offer detail (Offers list card / chevron). */
  onOpen?: (assignmentId: string) => void
  /** Accept the assignment. */
  onAccept: (assignmentId: string) => void
  /** Decline the assignment (offered trips only). */
  onDecline?: (assignmentId: string) => void
  busy?: boolean
}

/** Road route for one trip, or null when it cannot be worked out.
 *  'loading' while the lookup is running. Never throws. */
export function useTripRoute(
  pickupAddress: string,
  destinationAddress: string,
  routeOverride?: RouteInfo | null,
): RouteInfo | null | 'loading' {
  const [route, setRoute] = useState<RouteInfo | null | 'loading'>(
    routeOverride !== undefined ? (routeOverride ?? null) : 'loading',
  )
  useEffect(() => {
    if (routeOverride !== undefined) {
      setRoute(routeOverride ?? null)
      return
    }
    let cancelled = false
    setRoute('loading')
    void getRoute(pickupAddress, destinationAddress).then((result) => {
      if (!cancelled) setRoute(result)
    })
    return () => {
      cancelled = true
    }
  }, [pickupAddress, destinationAddress, routeOverride])
  return route
}

export default function TripOfferCard({
  item,
  variant,
  tipAmount = 0,
  routeOverride,
  onOpen,
  onAccept,
  onDecline,
  busy,
}: TripOfferCardProps) {
  const navigate = useNavigate()
  const { assignment, delivery, items } = item
  const route = useTripRoute(
    delivery?.pickup_address ?? '',
    delivery?.destination_address ?? '',
    routeOverride,
  )

  if (!delivery) {
    return (
      <article className="card portal-trip-card">
        <p className="offer-meta">
          Assignment {assignment.status} — delivery details are no
          longer shown for this assignment.
        </p>
      </article>
    )
  }

  const store = parseStoreLine(delivery.pickup_address)
  const miles = route === 'loading' || route === null ? null : route.miles
  const minutes = route === 'loading' || route === null ? null : route.minutes
  const isOffered = assignment.status === 'offered'
  const itemCount = items.reduce((s, it) => s + it.quantity, 0)
  const total = delivery.driver_compensation + tipAmount
  const timing = pickupTiming(delivery)
  const timingShort =
    timing === 'ASAP (arrive within 25 mins)' ? 'ASAP' : timing

  const goToTrips = () => navigate('/driver/assignments')

  const body = (
    <>
      <div className="portal-trip-total">
        <span className="portal-trip-amount">{money(total)}</span>
        {variant === 'list' && (
          <span className="portal-trip-estimate">estimate</span>
        )}
        {variant === 'list' && onOpen && (
          <button
            type="button"
            className="portal-trip-chevron"
            aria-label="Open offer detail"
            onClick={() => onOpen(assignment.id)}
          >
            ›
          </button>
        )}
      </div>

      {variant === 'home' && (
        <div className="portal-trip-includes">
          <p className="portal-trip-includes-title">Total includes</p>
          <p className="portal-trip-includes-row">
            <span>Delivery pay</span>
            <strong>{money(delivery.driver_compensation)}</strong>
          </p>
          {tipAmount > 0 && (
            <p className="portal-trip-includes-row">
              <span>
                <span className="portal-tip-diamond">◆</span> Estimated
                tip
              </span>
              <strong>{money(tipAmount)}</strong>
            </p>
          )}
        </div>
      )}

      <p className="portal-trip-line">
        <strong>{formatTripLine(miles, minutes)}</strong>
      </p>

      <div className="portal-trip-row">
        <span className="portal-trip-toggle">
          <ToggleMark size={22} />
        </span>
        <div>
          <p className="portal-trip-main">
            {variant === 'home'
              ? `${timing} • Pickup`
              : `${timingShort} • Shopping`}
          </p>
          <p className="portal-trip-sub">{store.store}</p>
        </div>
      </div>

      <div className="portal-trip-row">
        <span className="portal-trip-person">
          <NavIcon name="profile" size={18} />
        </span>
        <p className="portal-trip-main">
          {TRIP_DROPOFFS === 1 ? '1 drop-off' : `${TRIP_DROPOFFS} drop-offs`}
          {variant === 'list' && itemCount > 0 ? ` • ${itemCount} items` : ''}
        </p>
      </div>

      {variant === 'list' && (
        <p className="portal-trip-tag">{tripTag(delivery)}</p>
      )}
    </>
  )

  return (
    <article
      className={`card portal-trip-card portal-trip-card--${variant}`}
      onClick={
        variant === 'list' && onOpen
          ? () => onOpen(assignment.id)
          : undefined
      }
    >
      {body}
      {isOffered ? (
        <div className="portal-trip-actions">
          <button
            type="button"
            className="portal-pill-btn"
            disabled={busy}
            onClick={(e) => {
              e.stopPropagation()
              onAccept(assignment.id)
              goToTrips()
            }}
          >
            START TRIP
          </button>
          {onDecline && (
            <button
              type="button"
              className="link portal-trip-decline"
              disabled={busy}
              onClick={(e) => {
                e.stopPropagation()
                onDecline(assignment.id)
              }}
            >
              Decline
            </button>
          )}
        </div>
      ) : (
        <div className="portal-trip-actions">
          <button
            type="button"
            className="portal-pill-btn"
            onClick={goToTrips}
          >
            RESUME TRIP
          </button>
        </div>
      )}
    </article>
  )
}
