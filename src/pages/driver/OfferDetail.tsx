// Offer detail (driver portal redesign, 2026-12-08) — one offered
// trip, rebuilt from Ann's reference screenshot of the real Toggle
// Driver app, in English and from real data only:
//
// * Back arrow to /driver/offers; a map strip (MapView, ~180px)
//   with the blue toggle pickup pin; "2 stops • X miles • Y mins"
//   centred below it (OSRM route — miles/mins are left off when
//   the route cannot be worked out, never guessed).
// * "Estimated Total" = driver_compensation, the driver's pay for
//   the trip. The breakdown shows the Delivery row, plus a Tip row
//   only when tip earning rows already exist for the delivery —
//   for an offered trip there are none yet (tips are recorded only
//   after delivery), so the total is the delivery pay. There is NO
//   surge field and NO extra-earnings field in the database, so
//   those rows from the screenshot are deliberately omitted.
// * Stops: the delivery model has one pickup and one destination,
//   so a trip is always 2 stops / 1 drop-off. The shopping stop
//   shows the timing (ASAP, or the scheduled pickup time), the
//   store line from pickup_address (parseStoreLine — never an
//   invented store name) and the trip tag. There is NO estimated
//   shopping-time field in the database, so the screenshot's
//   "12 mins estimated shopping time" line is deliberately omitted.
// * The screenshot is cut off before the bottom: it is completed
//   in the same style with the remaining drop-off stop, then
//   START TRIP (accept + go to /driver/assignments) and a Decline
//   option at the bottom.
//
// Structure: OfferDetailView is the props-driven presentational
// view (no data hooks — the preview harness renders it with mock
// data); the default export loads the live assignment and wires
// the actions.

import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import MapView from '../../components/MapView'
import { NavIcon } from '../../components/NavIcons'
import ToggleMark from '../../components/ToggleMark'
import { useTripRoute } from '../../components/TripOfferCard'
import { useLiveData } from '../../hooks/useLiveData'
import {
  loadAssignments,
  loadEarnings,
  respondToAssignment,
  type AssignmentWithDelivery,
} from '../../lib/driverData'
import type { RouteInfo } from '../../lib/route'
import {
  formatTripLine,
  parseStoreLine,
  pickupTiming,
  TRIP_STOPS,
  tripTag,
} from '../../lib/tripFormat'
import { friendlyError, money } from '../../lib/format'
import { useDriver } from '../../state/driver'
import LoadingScreen from '../../components/LoadingScreen'
import '../../styles/portal-offers.css'

export interface OfferDetailViewProps {
  item: AssignmentWithDelivery
  /** Tip earning rows already recorded for this delivery, if any
   *  (only possible after delivery — normally zero). */
  tipAmount: number
  /** Road route pickup → destination, or 'loading' while the
   *  lookup runs. Miles/mins are omitted when null. */
  route: RouteInfo | null | 'loading'
  busy: boolean
  /** Accept the assignment. */
  onAccept: (assignmentId: string) => void
  /** Decline the assignment (offered trips only). */
  onDecline: (assignmentId: string) => void
  /** Go to the trip tracking page (accepted trips). */
  onGoToTrips: () => void
}

export function OfferDetailView({
  item,
  tipAmount,
  route,
  busy,
  onAccept,
  onDecline,
  onGoToTrips,
}: OfferDetailViewProps) {
  const { assignment, delivery, items } = item

  if (!delivery) {
    return (
      <section>
        <Link to="/driver/offers" className="portal-offer-back">
          ‹ <span>Offers</span>
        </Link>
        <h2 className="section-title">Offer detail</h2>
        <p className="empty">
          This trip&apos;s delivery details are no longer available.
        </p>
        <p>
          <Link to="/driver/offers">Back to Offers</Link>
        </p>
      </section>
    )
  }

  const store = parseStoreLine(delivery.pickup_address)
  const miles = route === 'loading' || route === null ? null : route.miles
  const minutes =
    route === 'loading' || route === null ? null : route.minutes
  const total = delivery.driver_compensation + tipAmount
  const timing = pickupTiming(delivery)
  const timingShort =
    timing === 'ASAP (arrive within 25 mins)' ? 'ASAP' : timing
  const itemCount = items.length
  const itemQty = items.reduce((s, it) => s + it.quantity, 0)
  const isOffered = assignment.status === 'offered'
  const isAccepted = assignment.status === 'accepted'

  return (
    <section>
      <Link to="/driver/offers" className="portal-offer-back">
        ‹ <span>Offers</span>
      </Link>

      <div className="portal-detail-map">
        <MapView
          pickup={{ label: 'Pickup', address: delivery.pickup_address }}
          destination={{
            label: 'Drop-off',
            address: delivery.destination_address,
          }}
          height={180}
          togglePickup
          hideZoom
        />
      </div>

      <p className="portal-detail-tripline">
        {formatTripLine(miles, minutes)}
        {route === 'loading' && (
          <>
            {' '}
            <span className="portal-detail-tripline-loading">
              (working out distance and time…)
            </span>
          </>
        )}
      </p>

      <div className="portal-detail-total">
        <p className="portal-detail-total-title">
          Estimated Total{' '}
          <span
            className="portal-detail-info"
            title="Delivery pay plus any tips already recorded. Customers may add tips later."
          >
            i
          </span>
        </p>
        <span className="portal-detail-total-amount">{money(total)}</span>
      </div>

      <div className="portal-detail-breakdown">
        <p className="portal-detail-breakdown-row">
          <span>Delivery</span>
          <strong>{money(delivery.driver_compensation)}</strong>
        </p>
        {tipAmount > 0 && (
          <p className="portal-detail-breakdown-row">
            <span>
              <span className="portal-tip-diamond">◆</span> Estimated tip
            </span>
            <strong>{money(tipAmount)}</strong>
          </p>
        )}
      </div>

      <p className="portal-detail-note">
        Customers may add tips later. After offer acceptance, customers
        may add items including heavy/bulky items. You&apos;ll be
        notified and can cancel.
      </p>

      <hr className="portal-detail-divider" />

      <div className="portal-detail-stops-head">
        <h3>{TRIP_STOPS} stops</h3>
        <p>
          {itemCount} {itemCount === 1 ? 'item' : 'items'} ({itemQty}{' '}
          qty)
        </p>
      </div>

      <div className="portal-detail-stops">
        <div className="portal-detail-stop">
          <span className="portal-detail-stop-icon portal-trip-toggle">
            <ToggleMark size={22} />
          </span>
          <div className="portal-detail-stop-body">
            <p className="portal-detail-stop-title">Shopping</p>
            <p className="portal-detail-stop-line">{timingShort}</p>
            <p className="portal-detail-stop-line">{store.store}</p>
            {store.street && (
              <p className="portal-detail-stop-line portal-detail-stop-line--muted">
                {store.street}
              </p>
            )}
            <p className="portal-trip-tag">{tripTag(delivery)}</p>
          </div>
        </div>

        <div className="portal-detail-stop">
          <span className="portal-detail-stop-icon portal-trip-person">
            <NavIcon name="profile" size={18} />
          </span>
          <div className="portal-detail-stop-body">
            <p className="portal-detail-stop-title">Drop-off</p>
            {delivery.destination_contact_name && (
              <p className="portal-detail-stop-line">
                {delivery.destination_contact_name}
              </p>
            )}
            <p className="portal-detail-stop-line portal-detail-stop-line--muted">
              {delivery.destination_address}
            </p>
          </div>
        </div>
      </div>

      {isOffered && (
        <div className="portal-detail-actions">
          <button
            type="button"
            className="portal-pill-btn"
            disabled={busy}
            onClick={() => onAccept(assignment.id)}
          >
            START TRIP
          </button>
          <button
            type="button"
            className="link portal-trip-decline"
            disabled={busy}
            onClick={() => onDecline(assignment.id)}
          >
            Decline
          </button>
        </div>
      )}
      {isAccepted && (
        <div className="portal-detail-actions">
          <button
            type="button"
            className="portal-pill-btn"
            onClick={onGoToTrips}
          >
            RESUME TRIP
          </button>
        </div>
      )}
      {!isOffered && !isAccepted && (
        <p className="empty">
          This offer is no longer open (status: {assignment.status}).
        </p>
      )}
    </section>
  )
}

export default function OfferDetail() {
  const { assignmentId } = useParams<{ assignmentId: string }>()
  const { driverId, flash } = useDriver()
  const navigate = useNavigate()
  const [busy, setBusy] = useState(false)

  const { data, loading, error, refresh } = useLiveData(
    async () => {
      if (!driverId) throw new Error('You need to sign in.')
      const [assignments, earnings] = await Promise.all([
        loadAssignments(driverId),
        loadEarnings(driverId),
      ])
      const item =
        assignments.find((a) => a.assignment.id === assignmentId) ?? null
      const tipAmount =
        item?.delivery
          ? earnings.rows
              .filter(
                (r) =>
                  r.earning_type === 'tip' &&
                  r.delivery_id === item.delivery!.id,
              )
              .reduce((s, r) => s + r.amount, 0)
          : 0
      return { item, tipAmount }
    },
    [driverId, assignmentId],
    'Could not load this offer. Try again.',
  )

  // Road route for the found trip — safe with empty addresses
  // (getRoute returns null), so this hook runs unconditionally.
  const route = useTripRoute(
    data?.item?.delivery?.pickup_address ?? '',
    data?.item?.delivery?.destination_address ?? '',
  )

  async function answer(
    response: 'accepted' | 'declined',
  ) {
    if (!assignmentId) return
    setBusy(true)
    try {
      await respondToAssignment(assignmentId, response)
      if (response === 'accepted') {
        flash('Trip accepted — see Trips for the next step.')
        navigate('/driver/assignments')
      } else {
        flash('Trip declined.')
        navigate('/driver/offers')
      }
    } catch (err) {
      flash(friendlyError(err, 'Could not save your answer. Try again.'))
    } finally {
      setBusy(false)
    }
  }

  if (loading) {
    return (
      <section>
        <h2 className="section-title">Offer detail</h2>
        <p className="empty"><LoadingScreen size="sm" /></p>
      </section>
    )
  }

  if (error || !data) {
    return (
      <section>
        <h2 className="section-title">Offer detail</h2>
        <p className="error">{error || 'Could not load this offer.'}</p>
        <button className="link" onClick={() => void refresh()}>
          Try again
        </button>
        <p>
          <Link to="/driver/offers">Back to Offers</Link>
        </p>
      </section>
    )
  }

  if (!data.item) {
    return (
      <section>
        <h2 className="section-title">Offer detail</h2>
        <p className="error">
          This offer could not be found. It may have been withdrawn or
          reassigned.
        </p>
        <p>
          <Link to="/driver/offers">Back to Offers</Link>
        </p>
      </section>
    )
  }

  return (
    <OfferDetailView
      item={data.item}
      tipAmount={data.tipAmount}
      route={route}
      busy={busy}
      onAccept={() => void answer('accepted')}
      onDecline={() => void answer('declined')}
      onGoToTrips={() => navigate('/driver/assignments')}
    />
  )
}
