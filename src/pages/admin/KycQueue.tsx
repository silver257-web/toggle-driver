// Identity verification queue (KYC) — drivers whose SSN, ID photo
// and video are waiting for a human review. Rows link to the
// per-driver review page.
//
// Gated on kyc.view or kyc.approve: without either, the page says so
// plainly instead of showing the queue. A Super Admin holds both;
// Operations Manager, Driver Support and Compliance Manager hold
// kyc.view (masked details only — no full SSN, no decisions).
// Finance Manager and Dispatch Manager hold neither.
//
// While migration 0017 is not applied yet, the queue says plainly
// that identity verification is not set up yet instead of failing.

import { Link } from 'react-router-dom'
import { useAdmin } from '../../hooks/useAdmin'
import { useLiveData } from '../../hooks/useLiveData'
import {
  kycNeedsReview,
  kycStatusLabel,
  kycStatusTone,
  loadKycQueueSafe,
} from '../../lib/adminData'
import type { KycQueueRow } from '../../lib/kycData'
import { formatDateTime } from '../../lib/format'
import { StatusBadge } from '../../components/StatusBadge'
import LoadingScreen from '../../components/LoadingScreen'

export default function KycQueue() {
  const { hasPermission } = useAdmin()
  const canView =
    hasPermission('kyc.view') || hasPermission('kyc.approve')

  const { data, loading, error, refresh } = useLiveData<{
    available: boolean
    rows: KycQueueRow[]
  }>(
    () => loadKycQueueSafe(),
    [],
    'Could not load the identity verification queue. Try again.',
  )

  if (!canView) {
    return (
      <section>
        <h1>Identity verification</h1>
        <p className="empty">
          You don&apos;t have permission to review identity
          verification. Ask a Super Admin to grant it to your role.
        </p>
      </section>
    )
  }

  if (loading) {
    return (
      <section>
        <h1>Identity verification</h1>
        <p className="empty"><LoadingScreen size="sm" /></p>
      </section>
    )
  }

  if (error || !data) {
    return (
      <section>
        <h1>Identity verification</h1>
        <p className="error">
          {error || 'Could not load the identity verification queue.'}
        </p>
        <button className="link" onClick={() => void refresh()}>
          Try again
        </button>
      </section>
    )
  }

  if (!data.available) {
    return (
      <section>
        <h1>Identity verification</h1>
        <p className="empty">
          Identity verification is not set up yet — migration 0017 has
          not been applied to the database. Drivers cannot submit
          their SSN, ID photo and video until it is.
        </p>
      </section>
    )
  }

  // The queue RPC also returns decided rows (rejected, approved)
  // for the record — the working queue is the rows still needing a
  // reviewer or the driver.
  const rows = data.rows.filter((row) => kycNeedsReview(row.status))

  return (
    <section>
      <h1>Identity verification</h1>
      <p>
        Drivers waiting for their identity check. A person reviews
        each one — no automatic face matching is used. Approving a
        driver&apos;s identity verification puts them on the
        waitlist; a Super Admin then approves them from the waitlist
        to give them portal access.
      </p>

      {rows.length === 0 && (
        <p className="empty">
          No identity verification submissions waiting for review.
        </p>
      )}

      {rows.length > 0 && (
        <div className="table-scroll">
          <table className="admin-table">
            <thead>
              <tr>
                <th>Driver</th>
                <th>Email</th>
                <th>Status</th>
                <th>Submitted</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const driverName =
                  `${row.first_name ?? ''} ${row.last_name ?? ''}`.trim() ||
                  row.email
                return (
                  <tr key={row.driver_id}>
                    <td>
                      <Link to={`/admin/kyc/${row.driver_id}`}>
                        {driverName}
                      </Link>
                    </td>
                    <td>{row.email}</td>
                    <td>
                      {row.status === 'pending' &&
                      row.documents_complete === false ? (
                        // Step 3 submitted, Step 4 documents not
                        // finished — the driver still has to
                        // complete KYC; not awaiting review.
                        <StatusBadge
                          label="Incomplete — Step 4 not finished"
                          tone="neutral"
                        />
                      ) : (
                        <StatusBadge
                          label={kycStatusLabel(row.status)}
                          tone={kycStatusTone(row.status)}
                        />
                      )}
                    </td>
                    <td>
                      {row.submitted_at
                        ? formatDateTime(row.submitted_at)
                        : '—'}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}
