// Admin Dashboard (Stage 5) — live counts from Supabase, no invented
// numbers. Drivers by status, deliveries by status, earnings and
// payout totals (summed in code), and recent activity from the audit
// log. Link cards point at the working sections.

import { Link } from 'react-router-dom'
import { useLiveData } from '../../hooks/useLiveData'
import {
  auditValueText,
  deliveryStatusLabel,
  driverStatusLabel,
  loadAdminDashboard,
  type AdminDashboardData,
} from '../../lib/adminData'
import {
  loadPayoutsUnderReview,
  type PayoutUnderReview,
} from '../../lib/financeData'
import { formatDateTime, money } from '../../lib/format'
import { maskAccountNumber } from '../../lib/driverProfile'
import type { DeliveryStatus, DriverStatus } from '../../lib/database.types'
import LoadingScreen from '../../components/LoadingScreen'

const DRIVER_STATUS_ORDER: DriverStatus[] = [
  'pending',
  'under_review',
  'waitlisted',
  'approved',
  'rejected',
  'suspended',
  'deactivated',
]

const LATER_SECTIONS: Array<{
  to: string
  label: string
  description: string
}> = [
  {
    to: '/admin/deliveries',
    label: 'Deliveries',
    description: 'Create deliveries, review their details, and cancel them.',
  },
  {
    to: '/admin/dispatch',
    label: 'Dispatch',
    description:
      'Send deliveries to the dispatch queue and assign them to drivers by hand.',
  },
  {
    to: '/admin/tracking',
    label: 'Tracking',
    description:
      'Follow each delivery’s timeline, view proof photos, and correct event records.',
  },
  {
    to: '/admin/earnings',
    label: 'Earnings & Payouts',
    description:
      'Record delivery pay, review payouts, and approve them for payment.',
  },
]

/** Simple CSS bar chart (plain div bars — no chart dependency).
 *  Shared with the Reports page (Stage 11). */
export function StatusBars({
  entries,
}: {
  entries: Array<{ label: string; count: number }>
}) {
  const max = Math.max(0, ...entries.map((e) => e.count))
  return (
    <div className="chart">
      {entries.map((entry) => (
        <div className="bar-col" key={entry.label}>
          <span className="bar-val">{entry.count}</span>
          <div
            className="bar"
            style={{
              height: `${max === 0 ? 8 : Math.max(8, (entry.count / max) * 120)}px`,
            }}
          />
          <span className="bar-label">{entry.label}</span>
        </div>
      ))}
    </div>
  )
}

export default function Dashboard() {
  const { data, loading, error, refresh } = useLiveData<AdminDashboardData>(
    () => loadAdminDashboard(),
    [],
    'Could not load the admin dashboard. Try again.',
  )
  const {
    data: payoutsUnderReview,
    loading: payoutsLoading,
    error: payoutsError,
  } = useLiveData<PayoutUnderReview[]>(
    () => loadPayoutsUnderReview(),
    [],
    'Could not load payouts under review. Try again.',
  )

  if (loading) {
    return (
      <section>
        <h1>Admin Dashboard</h1>
        <p className="empty"><LoadingScreen size="sm" /></p>
      </section>
    )
  }

  if (error || !data) {
    return (
      <section>
        <h1>Admin Dashboard</h1>
        <p className="error">{error || 'Could not load the dashboard.'}</p>
        <button className="link" onClick={() => void refresh()}>
          Try again
        </button>
      </section>
    )
  }

  const deliveryEntries = Object.entries(data.deliveriesByStatus)
    .map(([status, count]) => ({
      label: deliveryStatusLabel(status as DeliveryStatus),
      count,
    }))
    .sort((a, b) => b.count - a.count)

  return (
    <section>
      <h1>Admin Dashboard</h1>

      <div className="stat-row">
        <div className="stat">
          <strong>{data.totalDrivers}</strong>
          <span>Drivers</span>
        </div>
        <div className="stat">
          <strong>{data.needsReviewCount}</strong>
          <span>Need review</span>
        </div>
        <div className="stat">
          <strong>{data.totalDeliveries}</strong>
          <span>Deliveries</span>
        </div>
        <div className="stat">
          <strong>{money(data.totalEarnings)}</strong>
          <span>Total earnings</span>
        </div>
        <div className="stat">
          <strong>{money(data.totalPayouts)}</strong>
          <span>Total payouts</span>
        </div>
        <div className="stat">
          <strong>{money(data.underReviewPayouts)}</strong>
          <span>Payouts under review</span>
        </div>
        <div className="stat">
          <strong>{data.activeOffersCount}</strong>
          <span>Active offers</span>
        </div>
        <div className="stat">
          <strong>{data.notificationsSentCount}</strong>
          <span>Notifications sent</span>
        </div>
        <div className="stat">
          <strong>{data.openTicketsCount}</strong>
          <span>Open tickets</span>
        </div>
        {data.kycAvailable && (
          <div className="stat">
            <strong>{data.kycPendingCount}</strong>
            <span>KYC pending</span>
          </div>
        )}
      </div>

      <h2 className="section-title">Payouts under review</h2>
      {payoutsLoading && <p className="empty"><LoadingScreen size="sm" /></p>}
      {!payoutsLoading && payoutsError && (
        <p className="error">{payoutsError}</p>
      )}
      {!payoutsLoading &&
        !payoutsError &&
        (payoutsUnderReview ?? []).length === 0 && (
          <p className="empty">
            No payouts waiting for approval — approving a delivered
            delivery creates its payout here.
          </p>
        )}
      {!payoutsLoading &&
        !payoutsError &&
        (payoutsUnderReview ?? []).map((item) => (
          <p key={item.payout.payout.id} className="offer-meta">
            <Link
              to={`/admin/earnings/payouts/${item.payout.payout.id}`}
            >
              {item.payout.deliveryReference ?? 'Payout'}
            </Link>{' '}
            • {item.payout.driverName} •{' '}
            {money(item.payout.payout.amount)} •{' '}
            {item.bankName && item.accountLast4
              ? `${item.bankName} ${maskAccountNumber(item.accountLast4)}`
              : 'No payment details on file yet'}{' '}
            • {formatDateTime(item.payout.payout.created_at)}
          </p>
        ))}

      <h2 className="section-title">Identity verification</h2>
      {!data.kycAvailable && (
        <p className="empty">
          Identity verification is not set up yet — migration 0017 has
          not been applied to the database.
        </p>
      )}
      {data.kycAvailable && data.kycPendingCount === 0 && (
        <p className="empty">
          No identity verification submissions waiting for review.{' '}
          <Link to="/admin/kyc">Open the queue</Link>
        </p>
      )}
      {data.kycAvailable && data.kycPendingCount > 0 && (
        <p className="offer-meta">
          <Link to="/admin/kyc">
            {data.kycPendingCount} identity verification submission
            {data.kycPendingCount === 1 ? '' : 's'} waiting for review
          </Link>{' '}
          — a driver cannot be approved until their identity
          verification is approved.
        </p>
      )}

      <h2 className="section-title">Drivers by status</h2>
      {data.totalDrivers === 0 ? (
        <p className="empty">No drivers yet.</p>
      ) : (
        <StatusBars
          entries={DRIVER_STATUS_ORDER.map((status) => ({
            label: driverStatusLabel(status),
            count: data.driversByStatus[status],
          }))}
        />
      )}

      <h2 className="section-title">Deliveries by status</h2>
      {data.totalDeliveries === 0 ? (
        <p className="empty">No deliveries yet.</p>
      ) : (
        <StatusBars entries={deliveryEntries} />
      )}

      <h2 className="section-title">Recent activity</h2>
      {data.recentAudit.length === 0 &&
        data.recentDrivers.length === 0 &&
        data.recentDeliveries.length === 0 && (
          <p className="empty">
            No activity yet — new drivers, deliveries and admin actions
            will appear here.
          </p>
        )}
      {data.recentAudit.map((row) => (
        <p key={row.log.id} className="offer-meta">
          {row.log.action} — {row.actorName} •{' '}
          {auditValueText(row.log.new_value)} •{' '}
          {formatDateTime(row.log.created_at)}
        </p>
      ))}
      {data.recentDrivers.map((item) => (
        <p key={item.driver.id} className="offer-meta">
          New driver application: {item.account?.email ?? 'Unknown'} •{' '}
          {driverStatusLabel(item.driver.status)} •{' '}
          {formatDateTime(item.driver.created_at)}
        </p>
      ))}
      {data.recentDeliveries.map((delivery) => (
        <p key={delivery.id} className="offer-meta">
          New delivery: {delivery.reference_number} •{' '}
          {deliveryStatusLabel(delivery.status)} •{' '}
          {formatDateTime(delivery.created_at)}
        </p>
      ))}

      <h2 className="section-title">Sections</h2>
      <div className="admin-grid">
        <Link className="card admin-link-card" to="/admin/drivers">
          <h3>Drivers</h3>
          <p className="offer-meta">
            Review applications, approve drivers, and manage driver
            accounts.
          </p>
        </Link>
        <Link className="card admin-link-card" to="/admin/kyc">
          <h3>Identity verification</h3>
          <p className="offer-meta">
            {data.kycAvailable
              ? `${data.kycPendingCount} submission${data.kycPendingCount === 1 ? '' : 's'} waiting for review — a person reviews each SSN, ID photo and video.`
              : 'Not set up yet — migration 0017 has not been applied.'}
          </p>
        </Link>
        <Link className="card admin-link-card" to="/admin/audit-logs">
          <h3>Audit Logs</h3>
          <p className="offer-meta">
            Every recorded admin action, newest first.
          </p>
        </Link>
        <Link className="card admin-link-card" to="/admin/offers">
          <h3>Offers</h3>
          <p className="offer-meta">
            {data.activeOffersCount} active offer
            {data.activeOffersCount === 1 ? '' : 's'} — create targeted
            offers with a reward for approved drivers.
          </p>
        </Link>
        <Link className="card admin-link-card" to="/admin/notifications">
          <h3>Notifications</h3>
          <p className="offer-meta">
            {data.notificationsSentCount} notification
            {data.notificationsSentCount === 1 ? '' : 's'} sent in the
            app — send targeted messages to approved drivers.
          </p>
        </Link>
        <Link className="card admin-link-card" to="/admin/support">
          <h3>Support</h3>
          <p className="offer-meta">
            {data.openTicketsCount} open ticket
            {data.openTicketsCount === 1 ? '' : 's'} — answer driver
            support requests.
          </p>
        </Link>
        <Link className="card admin-link-card" to="/admin/reports">
          <h3>Reports</h3>
          <p className="offer-meta">
            Live figures on drivers, deliveries, earnings, payouts,
            offers, support and admin activity, with CSV export.
          </p>
        </Link>
        {LATER_SECTIONS.map((section) => (
          <Link
            key={section.to}
            className="card admin-link-card"
            to={section.to}
          >
            <h3>{section.label}</h3>
            <p className="offer-meta">{section.description}</p>
          </Link>
        ))}
      </div>
    </section>
  )
}
