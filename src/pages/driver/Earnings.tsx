// Earnings (Stage 4, redesigned 2026-12-08 from the real Toggle Driver
// app screenshot) — READ-ONLY from driver_earnings and
// earnings_adjustments. There is no driver write policy on either
// table, and this page never attempts one.
//
// "Confirmed Earnings" = recorded driver_earnings rows (+
// earnings_adjustments) in the period. Earnings rows are recorded by
// the admin when a delivered delivery's pay is approved — there is NO
// per-earning status. The three states under_review / processing /
// paid_out belong to PAYOUTS, not earnings, so no payout-state filter
// applies to Confirmed Earnings at all.
//
// Structure: the default export is a thin data-loading wrapper; the
// exported EarningsView is a props-driven presentational view (no
// useDriver / useLiveData / load* inside) so a preview harness can
// render the whole page with mock data. All amounts and dates come
// from the driver's real rows — the screenshot's amounts and dates
// are SAMPLE data and are never hardcoded.

import { useRef, useState } from 'react'
import PayoutsSection from '../../components/PayoutsSection'
import StellarWalletPanel from '../../components/StellarWalletPanel'
import PillButton from '../../components/PillButton'
import { useLiveData } from '../../hooks/useLiveData'
import {
  loadEarnings,
  loadPayouts,
} from '../../lib/driverData'
import type {
  EarningsSummary,
  PayoutWithTransactions,
} from '../../lib/driverData'
import { downloadCsv, payoutStatusLabel } from '../../lib/financeData'
import { formatDate, formatDateTime, money } from '../../lib/format'
import {
  currentWeekKey,
  groupEarningsByWeek,
} from '../../lib/portalEarnings'
import type { WeekSummary } from '../../lib/portalEarnings'
import { useDriver } from '../../state/driver'
import type { DriverEarningRow } from '../../lib/database.types'
import LoadingScreen from '../../components/LoadingScreen'
import '../../styles/portal-earnings.css'

const TYPE_LABEL: Record<string, string> = {
  delivery: 'Delivery',
  tip: 'Tip',
  bonus: 'Bonus',
  incentive: 'Incentive',
  adjustment: 'Adjustment',
}

function ChevronIcon() {
  return (
    <svg
      className="earn-chevron"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M9 6l6 6-6 6" />
    </svg>
  )
}

function InfoIcon() {
  return (
    <svg
      className="earn-info-icon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v5" />
      <circle cx="12" cy="7.5" r="1.1" fill="currentColor" stroke="none" />
    </svg>
  )
}

function EarningRowCard({ row }: { row: DriverEarningRow }) {
  return (
    <article className="card trip-done" key={row.id}>
      <div className="offer-top">
        <span>
          {TYPE_LABEL[row.earning_type] ?? row.earning_type} •{' '}
          {formatDate(row.created_at)}
        </span>
        <strong>{money(row.amount)}</strong>
      </div>
      {row.description && <p className="offer-meta">{row.description}</p>}
      <p className="offer-meta">
        {row.payout_id ? 'Included in a payout' : 'Available'}
      </p>
    </article>
  )
}

export interface EarningsViewProps {
  earnings: EarningsSummary
  payouts: PayoutWithTransactions[]
}

export function EarningsView({ earnings, payouts }: EarningsViewProps) {
  const yearGroups = groupEarningsByWeek(earnings)
  const currentKey = currentWeekKey()
  // The current week is always the first week of the first year
  // group, but find it by key so the band never points at the
  // wrong week.
  const currentWeek: WeekSummary | null =
    yearGroups
      .flatMap((g) => g.weeks)
      .find((w) => w.key === currentKey) ?? null
  const [expandedWeek, setExpandedWeek] = useState<string | null>(null)
  const summaryRef = useRef<HTMLDivElement>(null)

  const nextPayout = payouts.find((p) =>
    ['under_review', 'processing'].includes(p.payout.status),
  )

  // Tapping the dark-blue band expands the current week's row in
  // the summary below and scrolls it into view.
  function showCurrentWeekDetail() {
    if (!currentWeek) return
    setExpandedWeek(currentWeek.key)
    summaryRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  // CSV export of the per-delivery earnings list below, same
  // downloadCsv helper as the admin Earnings page. The description
  // names the delivery ("Delivery pay — DLV-..."), so no separate
  // delivery column is needed.
  function exportCsv() {
    downloadCsv(
      'my-earnings.csv',
      ['Date', 'Type', 'Description', 'Amount', 'Status'],
      earnings.rows.map((row) => [
        formatDateTime(row.created_at),
        TYPE_LABEL[row.earning_type] ?? row.earning_type,
        row.description ?? '',
        row.amount.toFixed(2),
        row.payout_id ? 'Included in a payout' : 'Available',
      ]),
    )
  }

  const currentMax =
    currentWeek == null
      ? 0
      : Math.max(0, ...currentWeek.days.map((d) => d.amount))

  return (
    <section className="portal-earnings">
      <h2 className="section-title">Earnings</h2>

      {/* Blue header band: Confirmed Earnings for the current
          calendar week (Mon–Sun), teal bars with the amount above
          each bar and the day + date below. Days after today show
          $0 — no values are invented. */}
      {currentWeek && (
        <>
          <div className="portal-band earn-band">
            <h3>Confirmed Earnings for Current Week</h3>
            <div className="earn-bars">
              {currentWeek.days.map((day) => (
                <div
                  className={`earn-bar-col${day.isFuture ? ' future' : ''}`}
                  key={day.label}
                >
                  <span className="earn-bar-val">{money(day.amount)}</span>
                  <div
                    className="earn-bar"
                    style={{
                      height: `${
                        currentMax === 0
                          ? 6
                          : Math.max(6, (day.amount / currentMax) * 84)
                      }px`,
                    }}
                  />
                  <span className="earn-bar-label">
                    <span className="earn-bar-day">{day.label}</span>
                    <span className="earn-bar-date">{day.dayNum}</span>
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* Dark-blue band: the current-week summary. Tapping it
              expands that week's row in the summary and scrolls
              to it. */}
          <button
            type="button"
            className="portal-band-dark earn-dark"
            onClick={showCurrentWeekDetail}
            aria-label={`Current week ${currentWeek.label}, confirmed earnings ${money(currentWeek.total)}. Show week detail.`}
          >
            <span className="earn-dark-left">
              <span>Current Week</span>
              <strong>{currentWeek.label}</strong>
            </span>
            <span className="earn-dark-right">
              <span>Confirmed Earnings</span>
              <strong>{money(currentWeek.total)}</strong>
            </span>
            <ChevronIcon />
          </button>
        </>
      )}

      {/* Weekly Earnings Summary: calendar weeks Mon–Sun, grouped
          by the year of the week's Monday, most recent first. Only
          weeks with earnings are listed, plus the current week at
          the top even at $0. Tapping a row expands it in place to
          that week's daily breakdown and its per-delivery rows. */}
      <div className="earn-summary" ref={summaryRef}>
        <div className="earn-summary-head">
          <h3>Weekly Earnings Summary</h3>
          <InfoIcon />
        </div>
        <p className="earn-summary-sub">
          For more details about your earnings, including when you can
          expect to get them, you can visit the Toggle Driver™ portal.
        </p>
        {yearGroups.map((group) => (
          <div key={group.year}>
            <h4 className="earn-year">{group.year}</h4>
            {group.weeks.map((week) => {
              const expanded = expandedWeek === week.key
              return (
                <div key={week.key}>
                  <button
                    type="button"
                    className="earn-week-row"
                    aria-expanded={expanded}
                    onClick={() =>
                      setExpandedWeek(expanded ? null : week.key)
                    }
                  >
                    <span className="earn-week-range">{week.label}</span>
                    <span className="earn-week-amount">
                      {money(week.total)}
                      <ChevronIcon />
                    </span>
                  </button>
                  {expanded && (
                    <div className="earn-week-detail">
                      <p className="earn-detail-label">Daily breakdown</p>
                      {week.days.map((day) => (
                        <div
                          className={`earn-day-row${day.isFuture ? ' future' : ''}`}
                          key={day.label}
                        >
                          <span>
                            {day.label} {day.dayNum}
                          </span>
                          <strong>{money(day.amount)}</strong>
                        </div>
                      ))}
                      {week.rows.length > 0 && (
                        <>
                          <p className="earn-detail-label">
                            Per-delivery earnings
                          </p>
                          {week.rows.map((row) => (
                            <EarningRowCard key={row.id} row={row} />
                          ))}
                        </>
                      )}
                      {week.adjustments.length > 0 && (
                        <>
                          <p className="earn-detail-label">Adjustments</p>
                          {week.adjustments.map((adj) => (
                            <article className="card trip-done" key={adj.id}>
                              <div className="offer-top">
                                <span>{adj.reason}</span>
                                <strong>{money(adj.amount)}</strong>
                              </div>
                              <p className="offer-meta">
                                {formatDate(adj.created_at)}
                              </p>
                            </article>
                          ))}
                        </>
                      )}
                      {week.rows.length === 0 &&
                        week.adjustments.length === 0 && (
                          <p className="empty">
                            No earnings recorded this week yet.
                          </p>
                        )}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        ))}
      </div>

      {/* Balance breakdown, kept from the old page (was the navy
          earnings panel): what is available, what is already in a
          payout, and the split by earning type. */}
      <div className="portal-card earn-balance">
        <h3>Your balance</h3>
        <dl className="offer-breakdown big">
          <div>
            <dt>Available balance</dt>
            <dd>{money(earnings.available)}</dd>
          </div>
          <div>
            <dt>Already in payouts</dt>
            <dd>{money(earnings.inPayouts)}</dd>
          </div>
        </dl>
        <h3 className="earnings-panel-sub">Breakdown by type</h3>
        {Object.keys(earnings.byType).length === 0 ? (
          <p className="empty">No earnings recorded yet.</p>
        ) : (
          <dl className="offer-breakdown big">
            {Object.entries(earnings.byType).map(([type, amount]) => (
              <div key={type}>
                <dt>{TYPE_LABEL[type] ?? type}</dt>
                <dd>{money(amount)}</dd>
              </div>
            ))}
          </dl>
        )}
      </div>

      {/* Payouts live here (merged 2026-12-05): the payout ledger +
          step tracker, unchanged behaviour. */}
      <PayoutsSection payouts={payouts} />
      <StellarWalletPanel />

      <div className="card payout">
        <strong>Next payout</strong>
        {nextPayout ? (
          <p>
            {money(nextPayout.payout.amount)} •{' '}
            {payoutStatusLabel(nextPayout.payout.status)}
            {nextPayout.deliveryReference
              ? ` • Delivery ${nextPayout.deliveryReference}`
              : ''}
          </p>
        ) : (
          <p>
            No payout is in progress yet. Payouts are created per
            delivery when the operations team approves a delivered
            delivery — see the Payouts section above for history.
          </p>
        )}
      </div>

      <h2 className="section-title">Per-delivery earnings</h2>
      <div className="offer-actions">
        <PillButton
          variant="navy"
          className="btn-inline"
          disabled={earnings.rows.length === 0}
          onClick={exportCsv}
        >
          Export CSV
        </PillButton>
      </div>
      {earnings.rows.length === 0 && (
        <p className="empty">
          No earnings yet — earnings appear here once you complete a
          delivery.
        </p>
      )}
      {earnings.rows.map((row) => (
        <EarningRowCard key={row.id} row={row} />
      ))}

      {earnings.adjustments.length > 0 && (
        <>
          <h2 className="section-title">Adjustments</h2>
          {earnings.adjustments.map((adj) => (
            <article className="card trip-done" key={adj.id}>
              <div className="offer-top">
                <span>{adj.reason}</span>
                <strong>{money(adj.amount)}</strong>
              </div>
              <p className="offer-meta">{formatDate(adj.created_at)}</p>
            </article>
          ))}
        </>
      )}
    </section>
  )
}

export default function Earnings() {
  const { driverId } = useDriver()

  const { data, loading, error, refresh } = useLiveData(
    async () => {
      if (!driverId) throw new Error('You need to sign in.')
      const [earnings, payouts] = await Promise.all([
        loadEarnings(driverId),
        loadPayouts(driverId),
      ])
      return { earnings, payouts }
    },
    [driverId],
    'Could not load your earnings. Try again.',
  )

  if (loading) {
    return (
      <section>
        <h2 className="section-title">Earnings</h2>
        <p className="empty"><LoadingScreen size="sm" /></p>
      </section>
    )
  }

  if (error || !data) {
    return (
      <section>
        <h2 className="section-title">Earnings</h2>
        <p className="error">{error || 'Could not load your earnings.'}</p>
        <button className="link" onClick={() => void refresh()}>
          Try again
        </button>
      </section>
    )
  }

  return <EarningsView earnings={data.earnings} payouts={data.payouts} />
}
