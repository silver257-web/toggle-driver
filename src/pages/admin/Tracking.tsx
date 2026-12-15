// Tracking (Stage 8) — deliveries in progress plus recently
// delivered / failed ones, with current status, assigned driver,
// last event + time, and proof status.
//
// This is the delivery EVENT record — a list, with no map on this
// page and no live driver position. Location tracking is a future
// phase; drivers do not record location. The full timeline, proof
// viewing, auditable corrections and the delivery's pickup /
// destination map live on the per-delivery page (/admin/tracking/:id).

import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useLiveData } from '../../hooks/useLiveData'
import { deliveryStatusLabel } from '../../lib/adminData'
import {
  TRACKED_STATUSES,
  eventTypeLabel,
  isInProgress,
  listTracking,
  proofStatusLabel,
  type TrackingListItem,
} from '../../lib/trackingData'
import { formatDateTime, timeAgo } from '../../lib/format'
import { DeliveryStatusBadge, StatusBadge } from '../../components/StatusBadge'
import type { DeliveryStatus } from '../../lib/database.types'
import LoadingScreen from '../../components/LoadingScreen'

const PROOF_TONE: Record<string, 'approved' | 'pending' | 'neutral'> = {
  uploaded: 'approved',
  pending: 'pending',
  not_yet_due: 'neutral',
}

function TrackingCard({ item }: { item: TrackingListItem }) {
  const d = item.delivery
  const last = item.latestEvent
  return (
    <div className="card">
      <p>
        <Link to={`/admin/tracking/${d.id}`}>{d.reference_number}</Link>{' '}
        <DeliveryStatusBadge status={d.status} />{' '}
        <StatusBadge
          label={`Proof: ${proofStatusLabel(item.proofStatus)}`}
          tone={PROOF_TONE[item.proofStatus]}
        />
      </p>
      <p className="offer-meta">
        {d.pickup_address} → {d.destination_address}
      </p>
      <p className="offer-meta">
        Driver: {item.driverName ?? 'Not assigned yet'}
      </p>
      {last ? (
        <p className="offer-meta">
          Last event: {eventTypeLabel(last.event_type)}
          {last.status_after
            ? ` — ${deliveryStatusLabel(last.status_after as DeliveryStatus)}`
            : ''}{' '}
          • {formatDateTime(last.created_at)} ({timeAgo(last.created_at)})
          {last.is_correction ? ' • Correction' : ''}
        </p>
      ) : (
        <p className="offer-meta">
          No delivery events recorded yet.
        </p>
      )}
      <p className="offer-meta">
        {item.proofCount === 0
          ? item.proofStatus === 'pending'
            ? 'Proof is due — the delivery is past pickup and no proof photo has been uploaded yet.'
            : item.proofStatus === 'not_yet_due'
              ? 'Proof is not due yet — the delivery has not reached pickup.'
              : 'No proof photos.'
          : `${item.proofCount} ${item.proofCount === 1 ? 'proof photo' : 'proof photos'} uploaded.`}
      </p>
      <div className="offer-actions">
        <Link
          to={`/admin/tracking/${d.id}`}
          className="btn btn-inline btn-ghost"
        >
          View timeline
        </Link>
        <Link
          to={`/admin/deliveries/${d.id}`}
          className="btn btn-inline btn-ghost"
        >
          Delivery details
        </Link>
      </div>
    </div>
  )
}

export default function Tracking() {
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState('all')
  const [date, setDate] = useState('')

  const { data, loading, error, refresh } = useLiveData<TrackingListItem[]>(
    () => listTracking({ search, status, date }),
    [search, status, date],
    'Could not load tracking. Try again.',
  )

  const items = data ?? []
  const inProgress = items.filter((i) => isInProgress(i.delivery.status))
  const finished = items.filter((i) => !isInProgress(i.delivery.status))
  const filtered = search || status !== 'all' || date

  return (
    <section>
      <h1>Tracking</h1>
      <p>
        Deliveries in progress and recently finished, from the delivery
        event record the driver logs. This page is a list — open a
        delivery to see its pickup and destination on a map. There is
        no live driver position here: this page shows what has been
        recorded, not where a driver is right now. Location tracking
        is a future phase.
      </p>

      <div className="search-row">
        <label className="field search-field">
          <span>Search by reference, address, contact or driver name</span>
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Reference, address or driver"
          />
        </label>
        <label className="field">
          <span>Status</span>
          <select value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="all">All statuses</option>
            {TRACKED_STATUSES.map((s) => (
              <option key={s} value={s}>
                {deliveryStatusLabel(s)}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Created date</span>
          <input
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
        </label>
      </div>

      {loading && <p className="empty"><LoadingScreen size="sm" /></p>}

      {!loading && error && (
        <>
          <p className="error">{error}</p>
          <button className="link" onClick={() => void refresh()}>
            Try again
          </button>
        </>
      )}

      {!loading && !error && items.length === 0 && (
        <p className="empty">
          {filtered
            ? 'No deliveries match this search.'
            : 'No deliveries in progress or recently finished — deliveries appear here once they are assigned to a driver.'}
        </p>
      )}

      {!loading && !error && inProgress.length > 0 && (
        <>
          <h2 className="section-title">
            In progress ({inProgress.length})
          </h2>
          {inProgress.map((item) => (
            <TrackingCard key={item.delivery.id} item={item} />
          ))}
        </>
      )}

      {!loading && !error && inProgress.length === 0 && items.length > 0 && (
        <p className="empty">No deliveries in progress right now.</p>
      )}

      {!loading && !error && finished.length > 0 && (
        <>
          <h2 className="section-title">
            Recently delivered / failed ({finished.length})
          </h2>
          {finished.map((item) => (
            <TrackingCard key={item.delivery.id} item={item} />
          ))}
        </>
      )}

      {!loading && !error && items.length > 0 && finished.length === 0 && (
        <p className="empty">
          No recently delivered or failed deliveries to show.
        </p>
      )}

      <p className="field-hint">
        Proof status: Uploaded means at least one proof photo is on
        file; Pending means the delivery is past pickup and no proof
        photo has been uploaded yet; Not yet due means the delivery has
        not reached pickup. Open a delivery to see its full timeline,
        its proof photos, and — for admins with the tracking.manage
        permission — to correct a tracking record.
      </p>
      <p className="field-hint">
        In-progress statuses shown here: Assigned, Accepted, Heading to
        pickup, Arrived at pickup, Picked up, On the way, Arrived at
        destination. Recently finished: Delivered and Failed, newest
        first (first 100).
      </p>
      <p className="field-hint">
        Delivered and failed deliveries that are older than the 100 most
        recent are not listed here; their full timeline is still
        available from the delivery page in Delivery Management.
      </p>
      <p className="field-hint">
        The in-progress list above is a summary only: the status shown
        comes from the delivery record, and the last event comes from
        the driver's event log. They can disagree briefly — the event
        log is the record of what the driver reported.
      </p>
    </section>
  )
}
