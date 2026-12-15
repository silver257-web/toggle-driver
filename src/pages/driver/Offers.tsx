// Offers (Stage 4, rebuilt 2026-12-08) — trip offers first, then
// the promo/bonus offers, then offer history. Nothing is dropped:
//
// * Trip offers: delivery_assignments with status 'offered' (the
//   delivery not cancelled), rendered with the shared TripOfferCard
//   variant 'list'. Tapping the card or chevron opens the offer
//   detail (/driver/offers/:assignmentId); START TRIP accepts the
//   assignment and goes to /driver/assignments; Decline declines
//   it. Tips are the tip earning rows already recorded for the
//   delivery — for an offered trip there are none yet, so the card
//   shows the delivery pay only (same rule as Home).
// * Bonus offers: the existing promo/bonus offers (driver_offers +
//   offer_responses) exactly as before, under "Bonus offers".
// * "Your offer history" is unchanged (Stage 12 fix, item 33).
//
// Structure: OffersView is the props-driven presentational view
// (no data hooks — the preview harness renders it with mock data);
// the default export loads the live data and wires the actions.

import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import OfferCard from '../../components/OfferCard'
import PortalMap, { type StorePin } from '../../components/PortalMap'
import ToggleMark from '../../components/ToggleMark'
import TripOfferCard from '../../components/TripOfferCard'
import { useLiveData } from '../../hooks/useLiveData'
import {
  loadAssignments,
  loadAvailability,
  loadEarnings,
  loadOffers,
  respondToAssignment,
  respondToOffer,
  type AssignmentWithDelivery,
  type LiveOffer,
} from '../../lib/driverData'
import { formatTimeShort, parseStoreLine } from '../../lib/tripFormat'
import type { RouteInfo } from '../../lib/route'
import { supabase } from '../../lib/supabase'
import type { OfferResponseRow } from '../../lib/database.types'
import { formatDateTime, friendlyError } from '../../lib/format'
import { useDriver } from '../../state/driver'
import LoadingScreen from '../../components/LoadingScreen'
import '../../styles/portal-offers.css'

const RESPONSE_LABELS: Record<OfferResponseRow['status'], string> = {
  accepted: 'Accepted',
  declined: 'Declined',
  pending: 'Pending',
  expired: 'Expired',
}

const RESPONSE_BADGE: Record<OfferResponseRow['status'], string> = {
  accepted: 'approved',
  declined: 'rejected',
  pending: 'pending',
  expired: 'neutral',
}

/** One offered trip on the list, with the tip earning rows already
 *  recorded for its delivery (zero for an offered trip — tips are
 *  recorded only after delivery). */
export interface OfferListTrip {
  item: AssignmentWithDelivery
  tipAmount: number
}

export interface OffersViewProps {
  /** Offered assignments, newest first. */
  trips: OfferListTrip[]
  /** Active bonus/promo offers the driver is eligible for. */
  bonusOffers: LiveOffer[]
  /** Every response the driver has given, newest first — null
   *  while the history could not be loaded. */
  history: OfferResponseRow[] | null
  /** Offer title by offer id, for history rows whose offer is
   *  still visible. */
  historyTitles: Map<string, string>
  /** End of the driver's availability window ("7:30 PM"), or null
   *  when none is set — the band then links to Profile instead of
   *  inventing a time. */
  offersUntil: string | null
  /** The driver's zone name, for the no-offers map. */
  zone: string
  /** Pickup stores of the driver's current offered / in-progress
   *  trips (same derivation as the Zone page) — the pins on the
   *  no-offers map. Empty when there are no current trips. */
  storePins: StorePin[]
  /** Road-route override by assignment id — used ONLY by the
   *  screenshot preview harness, so the preview can show the real
   *  cards with a route without waiting on the live OSRM lookup.
   *  Production never passes this. */
  routeOverrides?: Map<string, RouteInfo>
  busy: boolean
  onAcceptTrip: (assignmentId: string) => void
  onDeclineTrip: (assignmentId: string) => void
  onOpenTrip: (assignmentId: string) => void
  onAnswerBonus: (offerId: string, response: 'accepted' | 'declined') => void
}

export function OffersView({
  trips,
  bonusOffers,
  history,
  historyTitles,
  offersUntil,
  zone,
  storePins,
  routeOverrides,
  busy,
  onAcceptTrip,
  onDeclineTrip,
  onOpenTrip,
  onAnswerBonus,
}: OffersViewProps) {
  const openBonus = bonusOffers.filter((o) => !o.response)
  const answeredBonus = bonusOffers.filter((o) => o.response)

  return (
    <section>
      {/* Blue header band (real Trips screen, 01/11/19): title,
          "Until …" pill and OFFERS / COMPLETED tabs. "Completed"
          links to History, where completed trips already live. */}
      <div className="portal-offers-band">
        <div className="portal-offers-band-top">
          <h2>Offers</h2>
          {offersUntil ? (
            <span className="portal-offers-until">
              <ToggleMark size={14} /> Until {offersUntil}
            </span>
          ) : (
            <Link to="/driver/profile" className="portal-offers-until">
              Set end time
            </Link>
          )}
        </div>
        <div className="portal-offers-tabs">
          <span className="portal-offers-tab active" aria-current="page">
            Offers
          </span>
          <Link to="/driver/history" className="portal-offers-tab">
            Completed
          </Link>
        </div>
      </div>

      <div className="portal-offers-section">
        <h2 className="section-title">Trip offers</h2>
        {trips.map(({ item, tipAmount }) => (
          <TripOfferCard
            key={item.assignment.id}
            item={item}
            variant="list"
            tipAmount={tipAmount}
            routeOverride={routeOverrides?.get(item.assignment.id)}
            busy={busy}
            onOpen={onOpenTrip}
            onAccept={onAcceptTrip}
            onDecline={onDeclineTrip}
          />
        ))}
        {trips.length === 0 && (
          <div className="portal-no-offers">
            {/* No-offers state (real app, reference 26 "No Offers
                Area"): the zone map with the explainer card over
                its foot. Shown ONLY when there are no offered trips
                — the moment one exists, the list above renders
                instead. The reference draws an orange-outlined
                area on the map, but there is no boundary polygon
                in our data (zones are names with a centre pin), so
                no outline is invented — the card sits over the
                normal zone map with its real store pins. Heading
                is Ann's exact wording. */}
            <PortalMap
              zone={zone}
              storePins={storePins}
              height={400}
              hideZonePill
            />
            <div className="portal-no-offers-card">
              <span className="portal-no-offers-chip">
                No offers in your current area
              </span>
              <p>
                To keep pickup parking available for customers and
                drivers with active orders, we don&rsquo;t send
                offers in your current area.
              </p>
              <p>
                Try parking further away from pickup to qualify for
                offers again.
              </p>
            </div>
          </div>
        )}
      </div>

      {/* Bonus offers — shown only when there is something to show.
          The empty state (house illustration + "No open offers")
          was removed at Ann's request (2026-12-09): with no open
          and no answered bonus offers the whole section stays
          hidden instead of dangling an empty heading. */}
      {(openBonus.length > 0 || answeredBonus.length > 0) && (
        <div className="portal-offers-section">
          <h2 className="section-title">Bonus offers</h2>
          {openBonus.map((liveOffer) => (
            <OfferCard
              key={liveOffer.offer.id}
              liveOffer={liveOffer}
              busy={busy}
              onAccept={(id) => onAnswerBonus(id, 'accepted')}
              onDecline={(id) => onAnswerBonus(id, 'declined')}
            />
          ))}
          {answeredBonus.length > 0 && (
            <>
              <h2 className="section-title">Answered offers</h2>
              {answeredBonus.map((liveOffer) => (
                <OfferCard
                  key={liveOffer.offer.id}
                  liveOffer={liveOffer}
                  onAccept={() => undefined}
                  onDecline={() => undefined}
                />
              ))}
            </>
          )}
        </div>
      )}

      <h2 className="section-title">Your offer history</h2>
      <p className="page-intro">
        Every answer you have given to an offer, including offers that
        are no longer open.
      </p>
      {!history && (
        <p className="empty">
          Your offer history could not be loaded — the answered offers
          above are still shown.
        </p>
      )}
      {history && history.length === 0 && (
        <p className="empty">
          No offer answers yet — answers you give will appear here.
        </p>
      )}
      {history &&
        history.map((response) => (
          <div key={response.id} className="card history-row">
            <div>
              <strong>
                {historyTitles.get(response.offer_id) ??
                  'An offer that is no longer available'}
              </strong>
              <p className="offer-meta">
                {response.responded_at
                  ? formatDateTime(response.responded_at)
                  : ''}
              </p>
            </div>
            <span
              className={`status-badge ${RESPONSE_BADGE[response.status] ?? 'neutral'}`}
            >
              {RESPONSE_LABELS[response.status] ?? response.status}
            </span>
          </div>
        ))}
    </section>
  )
}

export default function Offers() {
  const { driver, driverId, flash } = useDriver()
  const navigate = useNavigate()
  const [busy, setBusy] = useState(false)

  const { data, loading, error, refresh } = useLiveData(
    async () => {
      if (!driverId) throw new Error('You need to sign in.')
      const [offers, assignments, earnings, availability] =
        await Promise.all([
          loadOffers(driverId),
          loadAssignments(driverId),
          loadEarnings(driverId),
          loadAvailability(driverId),
        ])
      // Trip offers: assignments still offered, whose delivery is
      // visible and not cancelled. (A declined/cancelled assignment
      // hides its delivery under RLS, so delivery === null also
      // drops it.)
      const trips: OfferListTrip[] = assignments
        .filter(
          (a) =>
            a.assignment.status === 'offered' &&
            a.delivery &&
            a.delivery.status !== 'cancelled',
        )
        .map((item) => ({
          item,
          tipAmount: earnings.rows
            .filter(
              (r) =>
                r.earning_type === 'tip' &&
                r.delivery_id === item.delivery!.id,
            )
            .reduce((s, r) => s + r.amount, 0),
        }))
      return { offers, trips, availability, assignments }
    },
    [driverId],
    'Could not load your offers. Try again.',
  )

  // Every response this driver has given, newest first — the
  // history, including answers to offers that are no longer active.
  const { data: history } = useLiveData<OfferResponseRow[]>(
    async () => {
      if (!driverId) throw new Error('You need to sign in.')
      const { data: rows, error: rowsError } = await supabase
        .from('offer_responses')
        .select('*')
        .eq('driver_id', driverId)
        .order('responded_at', { ascending: false, nullsFirst: false })
      if (rowsError) throw rowsError
      return (rows ?? []) as OfferResponseRow[]
    },
    [driverId],
    'Could not load your offer history. Try again.',
  )

  async function answerOffer(offerId: string, response: 'accepted' | 'declined') {
    if (!driverId) return
    setBusy(true)
    try {
      await respondToOffer(offerId, driverId, response)
      flash(response === 'accepted' ? 'Offer accepted.' : 'Offer declined.')
      await refresh()
    } catch (err) {
      flash(friendlyError(err, 'Could not save your answer. Try again.'))
    } finally {
      setBusy(false)
    }
  }

  async function answerTrip(
    assignmentId: string,
    response: 'accepted' | 'declined',
  ) {
    setBusy(true)
    try {
      await respondToAssignment(assignmentId, response)
      flash(
        response === 'accepted'
          ? 'Trip accepted — see Trips for the next step.'
          : 'Trip declined.',
      )
      await refresh()
    } catch (err) {
      flash(friendlyError(err, 'Could not save your answer. Try again.'))
    } finally {
      setBusy(false)
    }
  }

  if (loading) {
    return (
      <section>
        <h2 className="section-title">Offers</h2>
        <p className="empty"><LoadingScreen size="sm" /></p>
      </section>
    )
  }

  if (error || !data) {
    return (
      <section>
        <h2 className="section-title">Offers</h2>
        <p className="error">{error || 'Could not load your offers.'}</p>
        <button className="link" onClick={() => void refresh()}>
          Try again
        </button>
      </section>
    )
  }

  // Store pins for the no-offers map — the pickup stores of the
  // driver's current offered / in-progress trips, same derivation
  // as the Zone page. Empty when there are no current trips.
  const storePins: StorePin[] = (data?.assignments ?? [])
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

  return (
    <OffersView
      trips={data.trips}
      bonusOffers={data.offers}
      history={history}
      historyTitles={new Map(data.offers.map((o) => [o.offer.id, o.offer.title]))}
      offersUntil={
        data.availability?.available_until
          ? formatTimeShort(data.availability.available_until)
          : null
      }
      zone={driver.zone || 'Riverside'}
      storePins={storePins}
      busy={busy}
      onAcceptTrip={(id) => void answerTrip(id, 'accepted')}
      onDeclineTrip={(id) => void answerTrip(id, 'declined')}
      onOpenTrip={(id) => navigate(`/driver/offers/${id}`)}
      onAnswerBonus={(id, response) => void answerOffer(id, response)}
    />
  )
}
