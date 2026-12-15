// Driver Home (portal redesign, 2026-12-08; online state +
// TOGGLE NOW colour, 2026-12-09) — rebuilt from Ann's reference
// screenshots of the real Toggle Driver app, all in English.
// Phone-first, exactly like the screenshots:
//
// * No active trip, offline: the zone map (blue toggle pin on the
//   zone centre, store pins for current offers, "Change zone" pill,
//   map controls) with a white bottom sheet below it — TOGGLE NOW
//   (#5878c8, Ann 2026-12-09), then "Popular offer times: today".
// * No active trip, online: the TOGGLE NOW button is gone and the
//   sheet shows "Searching for offers near you" with a spinning
//   ring, the "Getting more offers" row (links to Profile
//   availability), then the popular-times chart. A "Go offline"
//   button brings TOGGLE NOW back.
// * Active trip (an accepted trip in progress, otherwise an
//   offered trip waiting for an answer): "Get offers until" plus
//   the trip card, no map — the reference's second screenshot.
//
// There is deliberately NO "Needs attention" insurance card on
// Home (removed 2026-12-09 — Ann: it is not for every driver).
//
// What moved where (nothing is lost, it just lives on its own
// page now — the old Home showed everything at once):
// * Stat tiles (today / total earnings, balances, counts) —
//   Earnings page.
// * "Earnings: last 7 days" chart — Earnings page.
// * Recent activity — History and Notifications pages.
// * "Next offer for you" (promo offers) — Offers page, which now
//   lists trip offers first and bonus offers below.
// * The map still shows the active delivery's pickup and
//   destination through the trip card's route; the old
//   pickup→destination route line lives on the Assignments page.
//
// The driver gate is unchanged: an unapproved or waitlisted
// driver sees ONLY the application status card here — no map,
// TOGGLE NOW or trip card — exactly as before.

import { useEffect, useState } from 'react'
import { Link, useOutletContext } from 'react-router-dom'
import ApplicationStatusCard from '../../components/ApplicationStatusCard'
import { NavIcon } from '../../components/NavIcons'
import PortalMap, { type StorePin } from '../../components/PortalMap'
import PopularTimesChart from '../../components/PopularTimesChart'
import TripOfferCard from '../../components/TripOfferCard'
import { useLiveData } from '../../hooks/useLiveData'
import type { DriverAccessContext } from '../../components/RequireDriverAccess'
import {
  loadAssignments,
  loadAvailability,
  loadEarnings,
  loadOffers,
  respondToAssignment,
  type AssignmentWithDelivery,
  type EarningsSummary,
  type LiveOffer,
} from '../../lib/driverData'
import type { DriverAvailabilityRow } from '../../lib/database.types'
import { formatTimeShort, parseStoreLine } from '../../lib/tripFormat'
import { friendlyError } from '../../lib/format'
import { useDriver } from '../../state/driver'
import LoadingScreen from '../../components/LoadingScreen'

export default function DashboardHome() {
  const { driver, online, setOnline, userId, driverId, flash } = useDriver()
  // The summary the access gate already loaded to let this
  // driver in — shared through the Outlet context so Home's
  // first paint is the status card or the dashboard, never the
  // dashboard flashing before "We're reviewing your
  // information" (Ann, 2026-12-11).
  const { summary, access } =
    useOutletContext<DriverAccessContext>() ?? {
      summary: null,
      access: null,
    }
  const [busy, setBusy] = useState(false)

  const { data, loading, error, refresh } = useLiveData(
    async () => {
      if (!userId || !driverId) throw new Error('You need to sign in.')
      const [offers, earnings, assignments, availability] =
        await Promise.all([
          loadOffers(driverId),
          loadEarnings(driverId),
          loadAssignments(driverId),
          loadAvailability(driverId),
        ])
      return { offers, earnings, assignments, availability }
    },
    [userId, driverId],
    'Could not load your dashboard. Try again.',
  )

  async function answerAssignment(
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
      flash(
        friendlyError(
          err,
          'Could not save your answer. Try again.',
        ),
      )
    } finally {
      setBusy(false)
    }
  }

  // Application status only, until an admin approves the driver
  // (2026-12-05): an unapproved driver sees JUST the status card on
  // Home — no map, TOGGLE NOW button, trip card or chart, which are
  // meaningless before approval. This runs as soon as the
  // application summary is known, even while the dashboard data is
  // still loading, so the driver never waits on (or fails on) data
  // they are not going to see. Accepted drivers fall through to the
  // full home below. The summary comes from the access gate, so
  // it is known on the first paint — no dashboard flash before
  // the status card. There is deliberately NO
  // "approved" message: an approved driver goes straight into the
  // full portal, so nothing is shown. A driver who has not finished
  // the form is sent to it by the access gate, so the "not finished"
  // banner below only shows if they somehow land on Home anyway.
  if (summary && access !== 'accepted') {
    return (
      <section>
        <ApplicationStatusCard summary={summary} />
        {access === 'needsKyc' &&
          summary.kycStatus !== 'rejected' &&
          summary.kycStatus !== 'needs_info' && (
            <p className="status-banner">
              Your driver application is not finished yet —{' '}
              <Link to="/driver/kyc">complete your KYC application</Link>{' '}
              to submit it.
            </p>
          )}
      </section>
    )
  }

  if (loading) {
    return (
      <section>
        <h2 className="section-title">Home</h2>
        <p className="empty"><LoadingScreen size="sm" /></p>
      </section>
    )
  }

  if (error || !data) {
    return (
      <section>
        <h2 className="section-title">Home</h2>
        <p className="error">{error || 'Could not load your dashboard.'}</p>
        <button className="link" onClick={() => void refresh()}>
          Try again
        </button>
      </section>
    )
  }

  const { offers, earnings, assignments, availability } = data

  return (
    <HomeView
      zone={driver.zone || 'Riverside'}
      online={online}
      setOnline={setOnline}
      offers={offers}
      assignments={assignments}
      earnings={earnings}
      availability={availability}
      busy={busy}
      onAnswer={(id, response) => void answerAssignment(id, response)}
      flash={flash}
    />
  )
}

/** The accepted driver's Home, as a presentational component —
 *  same pattern as OffersView / NotificationsView / ProfileView:
 *  the live page above loads the data, this renders it, and the
 *  screenshot preview harness renders it with mock data. */
export interface HomeViewProps {
  zone: string
  online: boolean
  setOnline: (online: boolean) => void
  offers: LiveOffer[]
  assignments: AssignmentWithDelivery[]
  earnings: EarningsSummary
  availability: DriverAvailabilityRow | null
  busy: boolean
  onAnswer: (
    assignmentId: string,
    response: 'accepted' | 'declined',
  ) => void
  flash: (message: string) => void
}

export function HomeView({
  zone,
  online,
  setOnline,
  offers,
  assignments,
  earnings,
  availability,
  busy,
  onAnswer,
  flash,
}: HomeViewProps) {
  // The trip on Home: the first accepted trip still in progress,
  // otherwise the first trip waiting for an answer. With neither,
  // Home is the map + TOGGLE NOW + chart.
  const activeTrip: AssignmentWithDelivery | null =
    assignments.find(
      (a) =>
        a.assignment.status === 'accepted' &&
        a.delivery &&
        a.latestEvent?.status_after !== 'delivered' &&
        a.latestEvent?.status_after !== 'failed',
    ) ??
    assignments.find(
      (a) => a.assignment.status === 'offered' && a.delivery,
    ) ??
    null

  // Store pins: the pickup stores of the driver's current offered
  // and in-progress trips. Nothing else is pinned — with no current
  // trips the map shows just the toggle pin.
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

  // Tips already recorded for the active trip, if any (only
  // possible after delivery — normally zero for a trip in progress).
  const activeTip =
    activeTrip?.delivery
      ? earnings.rows
          .filter(
            (r) =>
              r.earning_type === 'tip' &&
              r.delivery_id === activeTrip.delivery!.id,
          )
          .reduce((s, r) => s + r.amount, 0)
      : 0

  // "Get offers until": the end of the driver's availability window
  // as set on their Profile. With no end time set, the pill links
  // there instead of inventing one.
  const offersUntil = availability?.available_until
    ? formatTimeShort(availability.available_until)
    : null

  return (
    <section className="portal-home">
      {activeTrip ? (
        <div className="portal-home-active">
          {online && (
            <p className="portal-until">
              Get offers until{' '}
              {offersUntil ? (
                <span className="portal-until-pill">{offersUntil}</span>
              ) : (
                <Link to="/driver/profile" className="portal-until-pill">
                  Set end time
                </Link>
              )}
            </p>
          )}
          <TripOfferCard
            item={activeTrip}
            variant="home"
            tipAmount={activeTip}
            busy={busy}
            onAccept={(id) => void onAnswer(id, 'accepted')}
            onDecline={(id) => void onAnswer(id, 'declined')}
          />
        </div>
      ) : (
        <>
          <PortalMap
            zone={zone}
            storePins={storePins}
            height={420}
          />
          <div className="portal-sheet">
            <span className="portal-sheet-handle" aria-hidden="true" />
            {online ? (
              <>
                {/* Online (Ann's 2026-12-09 photo): the TOGGLE NOW
                    button is gone. The sheet shows the searching
                    line with its spinning ring, the "Getting more
                    offers" row (to Profile availability — the
                    closest equivalent of the app's location
                    setting; this site has no live GPS), then the
                    popular-times chart. "Go offline" brings
                    TOGGLE NOW back. */}
                <p className="portal-searching">
                  <span>Searching for offers near you</span>
                  <span
                    className="portal-searching-spinner"
                    aria-hidden="true"
                  />
                </p>
                <Link to="/driver/profile" className="portal-more-offers">
                  <span
                    className="portal-more-offers-icon"
                    aria-hidden="true"
                  >
                    <NavIcon name="gear" size={24} />
                  </span>
                  <span className="portal-more-offers-text">
                    <strong>Getting more offers</strong>
                    <span>
                      Setting your location access to always sharing
                      helps get more offers.
                    </span>
                  </span>
                  <span
                    className="portal-more-offers-chevron"
                    aria-hidden="true"
                  >
                    ›
                  </span>
                </Link>
                <PopularTimesChart offers={offers} />
                <button
                  type="button"
                  className="portal-go-offline"
                  onClick={() => {
                    setOnline(false)
                    flash('You are offline.')
                  }}
                >
                  Go offline
                </button>
              </>
            ) : (
              <>
                <button
                  className="portal-toggle-now"
                  onClick={() => {
                    setOnline(true)
                    flash('You are online — offers coming in.')
                  }}
                >
                  TOGGLE NOW
                </button>
                <PopularTimesChart offers={offers} />
              </>
            )}
          </div>
        </>
      )}
    </section>
  )
}
