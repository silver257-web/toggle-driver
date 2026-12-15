// Manual Dispatch (Stage 7) — the dispatch queue.
//
// An admin picks ONE approved driver for a delivery and confirms.
// There is no automatic matching, no ranking and no broadcasting:
// the driver list is alphabetical, nothing is pre-selected, and
// every assignment needs an explicit human confirm. Driver
// availability is view-only information for the human's choice.
//
// The queue has three sections, derived from delivery status + the
// latest assignment status (see src/lib/dispatchData.ts): deliveries
// waiting for a driver (including ones whose offer was declined),
// assignments waiting for a driver response, and accepted /
// in-progress deliveries. The full assignment history per delivery
// is shown in the review panel — history is never deleted.

import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useAdmin } from '../../hooks/useAdmin'
import { useLiveData } from '../../hooks/useLiveData'
import {
  assignmentStatusLabel,
  assignDelivery,
  loadAssignmentHistory,
  loadDispatchQueue,
  loadEligibleDrivers,
  reassignDelivery,
  vehicleLabel,
  type AssignmentHistoryItem,
  type EligibleDriver,
  type QueueItem,
  type QueueSection,
} from '../../lib/dispatchData'
import { loadDelivery, type DeliveryDetail } from '../../lib/deliveryData'
import {
  combinedEmailNote,
  emailResultNote,
} from '../../lib/emailNotifications'
import {
  formatDateTime,
  friendlyError,
  money,
  timeAgo,
} from '../../lib/format'
import { DeliveryStatusBadge } from '../../components/StatusBadge'
import Field from '../../components/Field'
import PillButton from '../../components/PillButton'
import LoadingScreen from '../../components/LoadingScreen'

const PRIORITY_LABELS: Record<string, string> = {
  standard: 'Standard',
  express: 'Express',
  urgent: 'Urgent',
}

const SECTIONS: Array<{
  key: QueueSection
  title: string
  empty: string
}> = [
  {
    key: 'waiting',
    title: 'Waiting for a driver',
    empty:
      'No deliveries waiting for a driver. Deliveries sent to the dispatch queue appear here.',
  },
  {
    key: 'awaiting_response',
    title: 'Awaiting driver response',
    empty:
      'No assignments waiting for a driver response. Offers made from this queue appear here until the driver accepts or declines.',
  },
  {
    key: 'accepted',
    title: 'Accepted / in progress',
    empty:
      'No accepted deliveries in progress. Deliveries whose driver accepted the offer appear here.',
  },
]

function availabilityText(driver: EligibleDriver): string {
  const availability = driver.availability
  if (!availability) return 'Availability not set'
  const online = availability.is_online ? 'Online' : 'Offline'
  const parts = [online]
  if (availability.service_area) {
    parts.push(`Service area: ${availability.service_area}`)
  } else {
    parts.push('Service area: not set')
  }
  if (availability.available_from || availability.available_until) {
    parts.push(
      `Available ${formatDateTime(availability.available_from)} — ${formatDateTime(availability.available_until)}`,
    )
  }
  return parts.join(' • ')
}

function QueueCard({
  item,
  canDispatch,
  onReview,
}: {
  item: QueueItem
  canDispatch: boolean
  onReview: (item: QueueItem) => void
}) {
  const d = item.delivery
  const latest = item.latestAssignment
  return (
    <div className="card">
      <p>
        <Link to={`/admin/deliveries/${d.id}`}>{d.reference_number}</Link>{' '}
        <DeliveryStatusBadge status={d.status} />{' '}
        {PRIORITY_LABELS[d.priority] ?? d.priority} priority
      </p>
      <p className="offer-meta">
        {d.pickup_address} → {d.destination_address}
      </p>
      <p className="offer-meta">
        Scheduled pickup{' '}
        {d.scheduled_pickup_at
          ? formatDateTime(d.scheduled_pickup_at)
          : 'not set'}{' '}
        • {item.itemCount} {item.itemCount === 1 ? 'item' : 'items'} • Fee{' '}
        {money(d.delivery_fee)} • Driver pay {money(d.driver_compensation)}
      </p>
      {item.section === 'waiting' && item.declined && latest && (
        <p className="offer-meta">
          Declined by {latest.driverName}
          {latest.assignment.responded_at
            ? ` ${timeAgo(latest.assignment.responded_at)}`
            : ''}{' '}
          — needs a new driver. The declined assignment is kept in the
          history.
        </p>
      )}
      {item.section === 'waiting' && !item.declined && (
        <p className="offer-meta">No driver assigned yet.</p>
      )}
      {item.section === 'awaiting_response' && latest && (
        <p className="offer-meta">
          Offered to {latest.driverName} • Assigned{' '}
          {timeAgo(latest.assignment.assigned_at)} — waiting for the driver
          to accept or decline.
        </p>
      )}
      {item.section === 'accepted' && latest && (
        <p className="offer-meta">
          Accepted by {latest.driverName}
          {latest.assignment.responded_at
            ? ` • Accepted ${formatDateTime(latest.assignment.responded_at)}`
            : ''}{' '}
          • Offered {formatDateTime(latest.assignment.assigned_at)}
        </p>
      )}
      {canDispatch && (
        <div className="offer-actions">
          <button
            type="button"
            className="btn btn-inline btn-ghost"
            onClick={() => onReview(item)}
          >
            {item.section === 'waiting'
              ? 'Review & assign'
              : 'Review & reassign'}
          </button>
        </div>
      )}
    </div>
  )
}

// ---------------------------------------------------------- review panel ---

interface ReviewData {
  detail: DeliveryDetail
  drivers: EligibleDriver[]
  history: AssignmentHistoryItem[]
}

function DispatchReview({
  item,
  onClose,
  onDone,
}: {
  item: QueueItem
  onClose: () => void
  onDone: () => void
}) {
  const isReassign = item.section !== 'waiting'
  const currentDriver = item.latestAssignment?.driverName ?? null

  const [selectedDriverId, setSelectedDriverId] = useState('')
  const [note, setNote] = useState('')
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [formError, setFormError] = useState('')

  const { data, loading, error, refresh } = useLiveData<ReviewData>(
    async () => {
      const [detail, drivers, history] = await Promise.all([
        loadDelivery(item.delivery.id),
        loadEligibleDrivers(),
        loadAssignmentHistory(item.delivery.id),
      ])
      return { detail, drivers, history }
    },
    [item.delivery.id],
    'Could not load this delivery. Try again.',
  )

  const selectedDriver = data?.drivers.find(
    (d) => d.driver.id === selectedDriverId,
  )
  const selectedName = selectedDriver
    ? `${selectedDriver.account?.first_name ?? ''} ${selectedDriver.account?.last_name ?? ''}`.trim() ||
      selectedDriver.account?.email ||
      'Unknown driver'
    : ''

  async function runAssign() {
    if (!selectedDriverId) return
    setBusy(true)
    setFormError('')
    setMessage('')
    try {
      if (isReassign) {
        const result = await reassignDelivery(
          item.delivery.id,
          selectedDriverId,
          note,
        )
        setMessage(
          `Delivery ${item.delivery.reference_number} reassigned to ${selectedName}. The new driver and the previous driver have been notified, and the change has been recorded in the audit log.${combinedEmailNote([result.email, result.previousEmail])}`,
        )
      } else {
        const result = await assignDelivery(
          item.delivery.id,
          selectedDriverId,
          note,
        )
        setMessage(
          `Delivery ${item.delivery.reference_number} assigned to ${selectedName}. The driver has been notified, and the assignment has been recorded in the audit log.${emailResultNote(result.email)}`,
        )
      }
      setConfirming(false)
      await refresh()
      onDone()
    } catch (err) {
      setFormError(
        friendlyError(err, 'Could not save that assignment. Try again.'),
      )
      // A partly-saved assignment (for example assigned but not
      // notified) is reported by the error itself; reload so the
      // panel shows the true state.
      await refresh()
    } finally {
      setBusy(false)
    }
  }

  if (loading) {
    return (
      <section>
        <h2 className="section-title">Review delivery</h2>
        <p className="empty"><LoadingScreen size="sm" /></p>
      </section>
    )
  }

  if (error || !data) {
    return (
      <section>
        <h2 className="section-title">Review delivery</h2>
        <p className="error">{error || 'Could not load this delivery.'}</p>
        <button className="link" onClick={() => void refresh()}>
          Try again
        </button>
      </section>
    )
  }

  const { detail, drivers, history } = data
  const delivery = detail.delivery

  return (
    <section>
      <h2 className="section-title">
        {isReassign ? 'Review & reassign' : 'Review & assign'} —{' '}
        {delivery.reference_number}
      </h2>
      <p>
        <DeliveryStatusBadge status={delivery.status} />{' '}
        {PRIORITY_LABELS[delivery.priority] ?? delivery.priority} priority
      </p>

      {message && <p className="status-banner">{message}</p>}
      {formError && <p className="error">{formError}</p>}

      <div className="card">
        <dl className="kv">
          <div>
            <dt>Pickup</dt>
            <dd>
              {delivery.pickup_address}
              {delivery.pickup_contact_name
                ? ` — ${delivery.pickup_contact_name}`
                : ''}
            </dd>
          </div>
          <div>
            <dt>Destination</dt>
            <dd>
              {delivery.destination_address}
              {delivery.destination_contact_name
                ? ` — ${delivery.destination_contact_name}`
                : ''}
            </dd>
          </div>
          <div>
            <dt>Items</dt>
            <dd>
              {detail.items.length === 0
                ? 'No items'
                : detail.items
                    .map((i) => `${i.description} × ${i.quantity}`)
                    .join(', ')}
            </dd>
          </div>
          <div>
            <dt>Scheduled pickup</dt>
            <dd>{formatDateTime(delivery.scheduled_pickup_at)}</dd>
          </div>
          <div>
            <dt>Scheduled delivery</dt>
            <dd>{formatDateTime(delivery.scheduled_delivery_at)}</dd>
          </div>
          <div>
            <dt>Delivery fee</dt>
            <dd>{money(delivery.delivery_fee)}</dd>
          </div>
          <div>
            <dt>Driver pay</dt>
            <dd>{money(delivery.driver_compensation)}</dd>
          </div>
          {delivery.special_handling && (
            <div>
              <dt>Special handling</dt>
              <dd>{delivery.special_handling}</dd>
            </div>
          )}
          {delivery.admin_notes && (
            <div>
              <dt>Admin notes</dt>
              <dd>{delivery.admin_notes}</dd>
            </div>
          )}
        </dl>
      </div>

      <h3 className="section-title">Assignment history</h3>
      {history.length === 0 && (
        <p className="empty">
          No assignments yet — this delivery has never been offered to a
          driver.
        </p>
      )}
      {history.map((row) => (
        <p key={row.assignment.id} className="offer-meta">
          {row.driverName}
          {row.driverEmail ? ` (${row.driverEmail})` : ''} •{' '}
          {assignmentStatusLabel(row.assignment.status)} • Assigned{' '}
          {formatDateTime(row.assignment.assigned_at)}
          {row.assignment.responded_at
            ? ` • Responded ${formatDateTime(row.assignment.responded_at)}`
            : ''}
          {row.assignedByName ? ` • By ${row.assignedByName}` : ''}
          {row.assignment.reassignment_reason
            ? ` • Reason: ${row.assignment.reassignment_reason}`
            : ''}
        </p>
      ))}

      {isReassign && currentDriver && (
        <p className="empty">
          Currently with {currentDriver}. Reassigning keeps the current
          assignment in the history and offers the delivery to the new
          driver instead.
        </p>
      )}

      <h3 className="section-title">
        {isReassign ? 'Choose a new driver' : 'Choose a driver'}
      </h3>
      <p className="field-hint">
        Only approved drivers are listed. Availability is shown for your
        information only — it never assigns a driver on its own. No
        driver is pre-selected and none is recommended: choose one
        yourself.
      </p>
      {drivers.length === 0 && (
        <p className="empty">
          No approved drivers yet — approve a driver first before
          assigning this delivery.
        </p>
      )}
      {drivers.length > 0 && (
        <div role="radiogroup" aria-label="Eligible drivers">
          {drivers.map((d) => {
            const name =
              `${d.account?.first_name ?? ''} ${d.account?.last_name ?? ''}`.trim() ||
              d.account?.email ||
              'Unknown driver'
            return (
              <label key={d.driver.id} className="card" style={{ display: 'block', cursor: 'pointer' }}>
                <input
                  type="radio"
                  name="dispatch-driver"
                  value={d.driver.id}
                  checked={selectedDriverId === d.driver.id}
                  onChange={() => {
                    setSelectedDriverId(d.driver.id)
                    setConfirming(false)
                  }}
                  disabled={busy}
                />{' '}
                <strong>{name}</strong>
                {d.account?.email && (
                  <span className="offer-meta"> ({d.account.email})</span>
                )}
                <span className="offer-meta">
                  <br />
                  {vehicleLabel(d.primaryVehicle)}
                  <br />
                  {availabilityText(d)}
                  <br />
                  {d.activeAssignmentCount}{' '}
                  {d.activeAssignmentCount === 1
                    ? 'active assignment'
                    : 'active assignments'}
                </span>
              </label>
            )
          })}
        </div>
      )}

      {drivers.length > 0 && !confirming && (
        <>
          <Field
            label={
              isReassign
                ? 'Reason for reassignment (required)'
                : 'Note (optional)'
            }
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder={
              isReassign
                ? 'Why is this delivery moving to another driver?'
                : 'Optional note recorded with the assignment'
            }
            disabled={busy}
          />
          <div className="offer-actions">
            <PillButton
              disabled={
                busy ||
                !selectedDriverId ||
                (isReassign && !note.trim())
              }
              onClick={() => {
                setFormError('')
                setConfirming(true)
              }}
            >
              Review {isReassign ? 'reassignment' : 'assignment'}
            </PillButton>
            <button
              type="button"
              className="btn btn-ghost btn-inline"
              disabled={busy}
              onClick={onClose}
            >
              Back to queue
            </button>
          </div>
        </>
      )}

      {confirming && selectedDriver && (
        <div className="card">
          <p>
            {isReassign ? 'Reassign' : 'Assign'} delivery{' '}
            <strong>{delivery.reference_number}</strong> to{' '}
            <strong>{selectedName}</strong>?
          </p>
          <p className="offer-meta">
            Pickup: {delivery.pickup_address} • Driver pay{' '}
            {money(delivery.driver_compensation)}
            {isReassign && currentDriver && (
              <>
                {' '}
                • Currently with {currentDriver}
              </>
            )}
            {note.trim() && (
              <>
                {' '}
                • {isReassign ? 'Reason' : 'Note'}: {note.trim()}
              </>
            )}
          </p>
          <p className="field-hint">
            The driver will be offered this delivery in the Driver Portal
            and notified in the system
            {isReassign ? '; the previous driver will also be notified' : ''}
            . This is a manual assignment — nothing is sent automatically
            to any other driver.
          </p>
          <div className="offer-actions">
            <PillButton disabled={busy} onClick={() => void runAssign()}>
              Confirm {isReassign ? 'reassignment' : 'assignment'}
            </PillButton>
            <button
              type="button"
              className="btn btn-ghost btn-inline"
              disabled={busy}
              onClick={() => setConfirming(false)}
            >
              Back
            </button>
          </div>
        </div>
      )}
    </section>
  )
}

// ------------------------------------------------------------- queue -------

export default function Dispatch() {
  const { hasPermission } = useAdmin()
  const canAssign = hasPermission('dispatch.assign')
  const canManageDeliveries = hasPermission('deliveries.manage')
  const canDispatch = canAssign && canManageDeliveries
  const missing = [
    !canAssign ? 'dispatch.assign' : null,
    !canManageDeliveries ? 'deliveries.manage' : null,
  ].filter((p): p is string => Boolean(p))

  const [search, setSearch] = useState('')
  const [section, setSection] = useState('all')
  const [priority, setPriority] = useState('all')
  const [selected, setSelected] = useState<QueueItem | null>(null)

  const { data, loading, error, refresh } = useLiveData<QueueItem[]>(
    () => loadDispatchQueue({ search, section, priority }),
    [search, section, priority],
    'Could not load the dispatch queue. Try again.',
  )

  const items = data ?? []
  const counts = new Map<QueueSection, number>()
  for (const item of items) {
    counts.set(item.section, (counts.get(item.section) ?? 0) + 1)
  }

  return (
    <section>
      <h1>Manual Dispatch</h1>
      <p>
        Assign deliveries to approved drivers by hand. There is no
        automatic matching or broadcasting — every assignment is made by
        an administrator who picks one driver and confirms.
      </p>

      {!canDispatch && (
        <p className="empty">
          Assigning deliveries needs the{' '}
          {missing.join(' and ')} permission
          {missing.length > 1 ? 's' : ''}. You can view the queue, but
          the assign and reassign controls are not available to you. Ask
          a Super Admin to grant {missing.length > 1 ? 'them' : 'it'} to
          your role.
        </p>
      )}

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
          <span>Section</span>
          <select value={section} onChange={(e) => setSection(e.target.value)}>
            <option value="all">All sections</option>
            <option value="waiting">Waiting for a driver</option>
            <option value="awaiting_response">
              Awaiting driver response
            </option>
            <option value="accepted">Accepted / in progress</option>
          </select>
        </label>
        <label className="field">
          <span>Priority</span>
          <select
            value={priority}
            onChange={(e) => setPriority(e.target.value)}
          >
            <option value="all">All priorities</option>
            <option value="standard">Standard</option>
            <option value="express">Express</option>
            <option value="urgent">Urgent</option>
          </select>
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
          {search || section !== 'all' || priority !== 'all'
            ? 'No deliveries match this search.'
            : 'The dispatch queue is empty — send a delivery to the dispatch queue from Delivery Management to start.'}
        </p>
      )}

      {!loading &&
        !error &&
        items.length > 0 &&
        SECTIONS.filter(
          (s) => section === 'all' || section === s.key,
        ).map((s) => {
          const sectionItems = items.filter((i) => i.section === s.key)
          if (sectionItems.length === 0) return null
          return (
            <div key={s.key}>
              <h2 className="section-title">
                {s.title} ({counts.get(s.key) ?? 0})
              </h2>
              {sectionItems.map((item) => (
                <QueueCard
                  key={item.delivery.id}
                  item={item}
                  canDispatch={canDispatch}
                  onReview={(reviewed) => {
                    setSelected(reviewed)
                  }}
                />
              ))}
            </div>
          )
        })}

      {!loading &&
        !error &&
        items.length > 0 &&
        SECTIONS.filter(
          (s) => section === 'all' || section === s.key,
        ).every((s) => items.filter((i) => i.section === s.key).length === 0) && (
          <p className="empty">No deliveries in this section.</p>
        )}

      {selected && (
        <DispatchReview
          item={selected}
          onClose={() => setSelected(null)}
          onDone={() => {
            setSelected(null)
            void refresh()
          }}
        />
      )}

      <p className="field-hint">
        Delivery statuses shown here come from the live tables. A
        driver accepting or declining only changes their assignment —
        the delivery status itself moves when an administrator assigns
        it or changes it from Delivery Management.
      </p>
      <p className="field-hint">
        Full delivery details, including the audit trail, are on the{' '}
        <Link to="/admin/deliveries">Delivery Management</Link> page.
      </p>
    </section>
  )
}
