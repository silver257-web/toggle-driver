// Reports (Stage 11) — live figures from the real tables, with
// date-range filters and CSV export.
//
// Sections: driver operations, delivery operations, financial
// operations, offers & notifications, support, and admin activity
// from audit_logs. Every figure comes from a live query in
// src/lib/supportData.ts — no invented numbers, and empty tables
// produce zeros and honest empty states. Money is summed in integer
// cents. Charts are the same plain CSS bars as the admin dashboard
// — no charts library.
//
// Viewing reports needs the reports.view permission (UI /
// data-layer only — no RLS policy references it). Without it the
// page explains that instead of loading figures.

import { useState } from 'react'
import { useAdmin } from '../../hooks/useAdmin'
import { useLiveData } from '../../hooks/useLiveData'
import { auditValueText } from '../../lib/adminData'
import { downloadCsv, fromCents } from '../../lib/financeData'
import { formatDateTime, money } from '../../lib/format'
import { loadReportData, type ReportData } from '../../lib/supportData'
import { StatusBars } from './Dashboard'
import PillButton from '../../components/PillButton'
import LoadingScreen from '../../components/LoadingScreen'

type Preset = '7' | '30' | '90' | 'all' | 'custom'

const PRESETS: Array<{ key: Preset; label: string }> = [
  { key: '7', label: 'Last 7 days' },
  { key: '30', label: 'Last 30 days' },
  { key: '90', label: 'Last 90 days' },
  { key: 'all', label: 'All time' },
]

function isoDate(daysAgo: number): string {
  const d = new Date()
  d.setDate(d.getDate() - daysAgo)
  return d.toISOString().slice(0, 10)
}

function rangeForPreset(preset: Preset): { from: string | null; to: string | null } {
  if (preset === 'all' || preset === 'custom') return { from: null, to: null }
  return { from: isoDate(Number(preset) - 1), to: isoDate(0) }
}

export default function Reports() {
  const { hasPermission, adminLoading } = useAdmin()
  const canView = hasPermission('reports.view')
  const [preset, setPreset] = useState<Preset>('30')
  const [from, setFrom] = useState<string | null>(
    rangeForPreset('30').from,
  )
  const [to, setTo] = useState<string | null>(rangeForPreset('30').to)

  const { data, loading, error, refresh } = useLiveData<ReportData | null>(
    () => (canView ? loadReportData({ from, to }) : Promise.resolve(null)),
    [from, to, canView],
    'Could not load reports. Try again.',
  )

  function applyPreset(next: Preset) {
    setPreset(next)
    const range = rangeForPreset(next)
    setFrom(range.from)
    setTo(range.to)
  }

  function exportCsv(
    filename: string,
    headers: string[],
    rows: (string | number)[][],
  ) {
    downloadCsv(filename, headers, rows)
  }

  if (!adminLoading && !canView) {
    return (
      <section>
        <h1>Reports</h1>
        <p className="empty">
          Reports need the reports.view permission. You can see the
          rest of the Control Center, but report figures are not
          available to you. Ask a Super Admin to grant reports.view to
          your role.
        </p>
      </section>
    )
  }

  return (
    <section>
      <h1>Reports</h1>
      <p className="page-intro">
        Live figures from drivers, deliveries, earnings, payouts,
        offers, notifications, support tickets and the audit log. Use
        the date range to narrow the “in range” figures and the
        charts; driver, delivery and offer status breakdowns are
        current totals, and the payout breakdown covers payouts
        created in the range.
      </p>

      <div className="offer-actions">
        {PRESETS.map((p) => (
          <PillButton
            key={p.key}
            variant={preset === p.key ? 'primary' : 'outline-light'}
            onClick={() => applyPreset(p.key)}
          >
            {p.label}
          </PillButton>
        ))}
      </div>
      <div className="inline-form">
        <label className="field">
          <span>From</span>
          <input
            type="date"
            value={from ?? ''}
            onChange={(e) => {
              setPreset('custom')
              setFrom(e.target.value || null)
            }}
          />
        </label>
        <label className="field">
          <span>To</span>
          <input
            type="date"
            value={to ?? ''}
            onChange={(e) => {
              setPreset('custom')
              setTo(e.target.value || null)
            }}
          />
        </label>
      </div>
      {(from || to) && (
        <p className="offer-meta">
          Showing {from ?? 'the start'} to {to ?? 'today'}.
        </p>
      )}

      {loading && <p className="empty"><LoadingScreen size="sm" /></p>}

      {!loading && error && (
        <>
          <p className="error">{error}</p>
          <button className="link" onClick={() => void refresh()}>
            Try again
          </button>
        </>
      )}

      {!loading && !error && data && (
        <>
          <h2 className="section-title">Driver operations</h2>
          <div className="stat-row">
            <div className="stat">
              <strong>{data.totalDrivers}</strong>
              <span>Drivers total</span>
            </div>
            <div className="stat">
              <strong>{data.newDriversInRange}</strong>
              <span>New in range</span>
            </div>
          </div>
          {data.totalDrivers === 0 ? (
            <p className="empty">No drivers yet.</p>
          ) : (
            <StatusBars entries={data.driversByStatus} />
          )}
          <div className="offer-actions">
            <PillButton
              variant="outline-light"
              onClick={() =>
                exportCsv(
                  'drivers-by-status.csv',
                  ['Status', 'Drivers'],
                  data.driversByStatus.map((e) => [e.label, e.count]),
                )
              }
            >
              Download drivers by status (CSV)
            </PillButton>
          </div>

          <h2 className="section-title">Delivery operations</h2>
          <div className="stat-row">
            <div className="stat">
              <strong>{data.totalDeliveries}</strong>
              <span>Deliveries total</span>
            </div>
            <div className="stat">
              <strong>{data.newDeliveriesInRange}</strong>
              <span>New in range</span>
            </div>
          </div>
          {data.totalDeliveries === 0 ? (
            <p className="empty">No deliveries yet.</p>
          ) : (
            <StatusBars entries={data.deliveriesByStatus} />
          )}
          <div className="offer-actions">
            <PillButton
              variant="outline-light"
              onClick={() =>
                exportCsv(
                  'deliveries-by-status.csv',
                  ['Status', 'Deliveries'],
                  data.deliveriesByStatus.map((e) => [e.label, e.count]),
                )
              }
            >
              Download deliveries by status (CSV)
            </PillButton>
          </div>

          <h2 className="section-title">
            Deliveries &amp; earnings over time (
            {data.seriesBucket === 'day' ? 'per day' : 'per week'})
          </h2>
          {data.series.every((p) => p.deliveries === 0 && p.earningsCents === 0) ? (
            <p className="empty">
              No deliveries or earnings in this range yet.
            </p>
          ) : (
            <>
              <StatusBars
                entries={data.series.map((p) => ({
                  label: p.label,
                  count: p.deliveries,
                }))}
              />
              <p className="offer-meta">
                Bars show deliveries created; earnings in the range:{' '}
                {money(fromCents(data.earningsCents))}.
              </p>
            </>
          )}

          <h2 className="section-title">Financial operations</h2>
          <div className="stat-row">
            <div className="stat">
              <strong>{money(fromCents(data.earningsCents))}</strong>
              <span>Earnings in range</span>
            </div>
            <div className="stat">
              <strong>{money(fromCents(data.totalPayoutsCents))}</strong>
              <span>Payouts in range</span>
            </div>
          </div>
          {data.earningsByType.length === 0 ? (
            <p className="empty">No earnings in this range yet.</p>
          ) : (
            <table className="admin-table">
              <thead>
                <tr>
                  <th>Earning type</th>
                  <th className="num">Amount</th>
                </tr>
              </thead>
              <tbody>
                {data.earningsByType.map((row) => (
                  <tr key={row.label}>
                    <td>{row.label}</td>
                    <td className="num">{money(fromCents(row.cents))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {data.payoutsByStatus.length === 0 ? (
            <p className="empty">No payouts in this range yet.</p>
          ) : (
            <table className="admin-table">
              <thead>
                <tr>
                  <th>Payout status</th>
                  <th className="num">Count</th>
                  <th className="num">Amount</th>
                </tr>
              </thead>
              <tbody>
                {data.payoutsByStatus.map((row) => (
                  <tr key={row.label}>
                    <td>{row.label}</td>
                    <td className="num">{row.count}</td>
                    <td className="num">{money(fromCents(row.cents))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <div className="offer-actions">
            <PillButton
              variant="outline-light"
              onClick={() =>
                exportCsv(
                  'financial-operations.csv',
                  ['Section', 'Label', 'Count', 'Amount'],
                  [
                    ...data.earningsByType.map((e) => [
                      'Earnings',
                      e.label,
                      '',
                      money(fromCents(e.cents)),
                    ]),
                    ...data.payoutsByStatus.map((p) => [
                      'Payouts',
                      p.label,
                      p.count,
                      money(fromCents(p.cents)),
                    ]),
                  ],
                )
              }
            >
              Download financial operations (CSV)
            </PillButton>
          </div>

          <h2 className="section-title">Offers &amp; notifications</h2>
          <div className="stat-row">
            <div className="stat">
              <strong>{data.totalOffers}</strong>
              <span>Offers total</span>
            </div>
            <div className="stat">
              <strong>{data.notificationsSent}</strong>
              <span>Notifications sent in range</span>
            </div>
          </div>
          {data.totalOffers === 0 ? (
            <p className="empty">No offers yet.</p>
          ) : (
            <>
              <StatusBars entries={data.offersByStatus} />
              {data.offerResponses.length > 0 && (
                <p className="offer-meta">
                  Driver responses:{' '}
                  {data.offerResponses
                    .map((r) => `${r.label} ${r.count}`)
                    .join(' • ')}
                </p>
              )}
            </>
          )}
          <div className="offer-actions">
            <PillButton
              variant="outline-light"
              onClick={() =>
                exportCsv(
                  'offers-by-status.csv',
                  ['Status', 'Offers'],
                  data.offersByStatus.map((e) => [e.label, e.count]),
                )
              }
            >
              Download offers by status (CSV)
            </PillButton>
          </div>

          <h2 className="section-title">Support</h2>
          <div className="stat-row">
            <div className="stat">
              <strong>{data.totalTickets}</strong>
              <span>Tickets total</span>
            </div>
            <div className="stat">
              <strong>{data.newTicketsInRange}</strong>
              <span>New in range</span>
            </div>
            <div className="stat">
              <strong>{data.openTickets}</strong>
              <span>Open or in progress</span>
            </div>
          </div>
          {data.totalTickets === 0 ? (
            <p className="empty">No support tickets yet.</p>
          ) : (
            <>
              <StatusBars entries={data.ticketsByStatus} />
              {data.ticketsByCategory.length > 0 && (
                <p className="offer-meta">
                  By category:{' '}
                  {data.ticketsByCategory
                    .map((c) => `${c.label} ${c.count}`)
                    .join(' • ')}
                </p>
              )}
            </>
          )}
          <div className="offer-actions">
            <PillButton
              variant="outline-light"
              onClick={() =>
                exportCsv(
                  'tickets-by-status.csv',
                  ['Status', 'Tickets'],
                  data.ticketsByStatus.map((e) => [e.label, e.count]),
                )
              }
            >
              Download tickets by status (CSV)
            </PillButton>
          </div>

          <h2 className="section-title">Admin activity</h2>
          <div className="stat-row">
            <div className="stat">
              <strong>{data.totalAuditActions}</strong>
              <span>Admin actions in range</span>
            </div>
          </div>
          {data.auditByAction.length === 0 ? (
            <p className="empty">
              No admin actions recorded in this range yet.
            </p>
          ) : (
            <>
              <StatusBars
                entries={data.auditByAction
                  .slice(0, 10)
                  .map((a) => ({ label: a.action, count: a.count }))}
              />
              <div className="offer-actions">
                <PillButton
                  variant="outline-light"
                  onClick={() =>
                    exportCsv(
                      'admin-activity.csv',
                      ['Action', 'Count'],
                      data.auditByAction.map((a) => [a.action, a.count]),
                    )
                  }
                >
                  Download admin activity (CSV)
                </PillButton>
              </div>
            </>
          )}
          {data.recentAudit.map((row) => (
            <p key={row.log.id} className="offer-meta">
              {row.log.action} — {row.actorName} •{' '}
              {auditValueText(row.log.new_value)} •{' '}
              {formatDateTime(row.log.created_at)}
            </p>
          ))}
        </>
      )}
    </section>
  )
}
