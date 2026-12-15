// Incentive Programs (fidelity pass, 2026-12-09) — the real app's
// "Incentive Programs" screen (screenshot 06): a list of programs
// with an icon, a title, a reward and (where the data has one) an
// expiry. Real data only: the driver's active bonus offers
// (driver_offers, via loadOffers) ARE the programs — title,
// description, reward (incentive_amount) and ends_at. There is NO
// trips-target field in the database, so no progress bar is shown
// (the screenshot's "4/8 trips" progress cannot be reproduced
// honestly). Past incentives come from incentive earning rows.
// With no active programs and no past incentives, an honest empty
// state — never an invented program.
//
// Structure: IncentivesView is the props-driven presentational view
// (no data hooks — the preview harness renders it with mock data);
// the default export loads the live data.

import { NavIcon } from '../../components/NavIcons'
import { useLiveData } from '../../hooks/useLiveData'
import {
  loadEarnings,
  loadOffers,
  type LiveOffer,
} from '../../lib/driverData'
import type { DriverEarningRow } from '../../lib/database.types'
import { formatDate, money } from '../../lib/format'
import { useDriver } from '../../state/driver'
import LoadingScreen from '../../components/LoadingScreen'

export interface IncentivesViewProps {
  /** Active bonus/promo offers the driver is eligible for. */
  programs: LiveOffer[]
  /** Incentive earning rows already recorded, newest first. */
  pastIncentives: DriverEarningRow[]
}

export function IncentivesView({
  programs,
  pastIncentives,
}: IncentivesViewProps) {
  return (
    <section>
      <h2 className="section-title">Incentive Programs</h2>
      {programs.length === 0 ? (
        <p className="empty">
          No incentive programs right now — check back soon. New
          programs appear here when they launch.
        </p>
      ) : (
        programs.map(({ offer }) => (
          <article key={offer.id} className="card portal-incentive">
            <span className="portal-incentive-icon" aria-hidden="true">
              <NavIcon name="incentives" size={24} />
            </span>
            <div className="portal-incentive-body">
              <h3>{offer.title}</h3>
              {offer.description && <p>{offer.description}</p>}
              <p className="portal-incentive-reward">
                Earn {money(offer.incentive_amount)}
              </p>
              {offer.ends_at && (
                <p className="portal-incentive-expiry">
                  Ends {formatDate(offer.ends_at)}
                </p>
              )}
            </div>
          </article>
        ))
      )}

      {pastIncentives.length > 0 && (
        <>
          <h2 className="section-title">Past incentives</h2>
          {pastIncentives.map((row) => (
            <article key={row.id} className="card trip-done">
              <div className="offer-top">
                <span>
                  {row.description ?? 'Incentive'} •{' '}
                  {formatDate(row.created_at)}
                </span>
                <strong>{money(row.amount)}</strong>
              </div>
            </article>
          ))}
        </>
      )}
    </section>
  )
}

export default function Incentives() {
  const { driverId } = useDriver()

  const { data, loading, error, refresh } = useLiveData(
    async () => {
      if (!driverId) throw new Error('You need to sign in.')
      const [offers, earnings] = await Promise.all([
        loadOffers(driverId),
        loadEarnings(driverId),
      ])
      const pastIncentives = earnings.rows.filter(
        (r) => r.earning_type === 'incentive',
      )
      return { offers, pastIncentives }
    },
    [driverId],
    'Could not load incentive programs. Try again.',
  )

  if (loading) {
    return (
      <section>
        <h2 className="section-title">Incentive Programs</h2>
        <p className="empty">
          <LoadingScreen size="sm" />
        </p>
      </section>
    )
  }

  if (error || !data) {
    return (
      <section>
        <h2 className="section-title">Incentive Programs</h2>
        <p className="error">
          {error || 'Could not load incentive programs.'}
        </p>
        <button className="link" onClick={() => void refresh()}>
          Try again
        </button>
      </section>
    )
  }

  return (
    <IncentivesView
      programs={data.offers}
      pastIncentives={data.pastIncentives}
    />
  )
}
