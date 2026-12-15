// Tracking timeline (Stage 8) — one delivery's full event history,
// its proof of delivery photos, and auditable corrections.
//
// The timeline is READ-ONLY: original events are never edited or
// deleted from this page. A correction is a NEW event row that points
// back at the original (is_correction, corrects_event_id); the
// original stays visible, marked as corrected, next to its
// correction.
//
// A correction fixes the EVENT RECORD only — it does NOT move the
// delivery status (status moves stay in Delivery Management), and it
// cannot fix an event's timestamp, which is set by the server when
// the row is written. The correction form says both of these plainly.
//
// A delivered delivery can also be APPROVED from this page (after
// the proof photos have been checked): approving creates the
// delivery's payout in state 'under review' (per-delivery payout
// model — see src/lib/financeData.ts approveDelivery). Earnings
// must already be recorded for the delivery, and approval needs the
// payouts.process permission.

import { useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { useAdmin } from '../../hooks/useAdmin'
import { useLiveData } from '../../hooks/useLiveData'
import { deliveryStatusLabel } from '../../lib/adminData'
import { approveDelivery, fromCents } from '../../lib/financeData'
import {
  createCorrection,
  createProofViewUrl,
  eventTypeLabel,
  loadDeliveryTimeline,
  type DeliveryTimeline,
  type TimelineEvent,
} from '../../lib/trackingData'
import { formatDateTime, friendlyError, money, timeAgo } from '../../lib/format'
import { DeliveryStatusBadge } from '../../components/StatusBadge'
import Field from '../../components/Field'
import MapView from '../../components/MapView'
import PillButton from '../../components/PillButton'
import {
  loadAssignmentHistory,
  loadEligibleDrivers,
  reassignDelivery,
  type AssignmentHistoryItem,
  type EligibleDriver,
} from '../../lib/dispatchData'
import { combinedEmailNote } from '../../lib/emailNotifications'
import type { DeliveryStatus } from '../../lib/database.types'
import LoadingScreen from '../../components/LoadingScreen'

/** Delivery statuses that are still in progress: the delivery can
 *  be reassigned and keeps its current progress step (Stage 12 fix,
 *  F10). Terminal deliveries (delivered / failed / cancelled) cannot
 *  be reassigned. */
const REASSIGNABLE_STATUSES: DeliveryStatus[] = [
  'assigned',
  'accepted',
  'en_route_to_pickup',
  'arrived_at_pickup',
  'picked_up',
  'in_transit',
  'arrived_at_destination',
]

/** Every delivery status, offered as a corrected event type /
 *  status after. The original event's own values are pre-selected. */
const ALL_STATUSES: DeliveryStatus[] = [
  'pending',
  'awaiting_assignment',
  'assigned',
  'accepted',
  'en_route_to_pickup',
  'arrived_at_pickup',
  'picked_up',
  'in_transit',
  'arrived_at_destination',
  'delivered',
  'failed',
  'cancelled',
]

function TimelineRow({
  item,
  index,
  canCorrect,
  onCorrect,
}: {
  item: TimelineEvent
  index: number
  canCorrect: boolean
  onCorrect: (item: TimelineEvent) => void
}) {
  const e = item.event
  if (e.is_correction) {
    return (
      <li className="timeline-row">
        <span className="timeline-num">{index + 1}</span>
        <div className="card">
          <p>
            <strong>Correction</strong>{' '}
            <span className="status-badge under_review">Corrected record</span>
          </p>
          <p className="offer-meta">
            {eventTypeLabel(e.event_type)}
            {e.status_after
              ? ` — ${deliveryStatusLabel(e.status_after)}`
              : ''}{' '}
            • Recorded by {item.recordedByName} •{' '}
            <span className="timeline-time">
              {formatDateTime(e.created_at)} ({timeAgo(e.created_at)})
            </span>
          </p>
          {e.correction_reason && (
            <p className="offer-meta">Reason: {e.correction_reason}</p>
          )}
          {e.note && <p className="offer-meta">Corrected note: {e.note}</p>}
          <p className="field-hint">
            This correction supersedes the earlier event in the record
            — the original event is kept, marked as corrected, and never
            changed or removed.
          </p>
        </div>
      </li>
    )
  }
  return (
    <li className="timeline-row">
      <span className="timeline-num">{index + 1}</span>
      <div className="card">
        <p>
          <strong>{eventTypeLabel(e.event_type)}</strong>{' '}
          {e.status_after &&
            deliveryStatusLabel(e.status_after) !==
              eventTypeLabel(e.event_type) && (
              <DeliveryStatusBadge status={e.status_after} />
            )}{' '}
          {item.hasCorrection && (
            <span className="status-badge pending">
              Corrected — see correction below
            </span>
          )}
        </p>
        <p className="offer-meta">
          Recorded by {item.recordedByName} •{' '}
          <span className="timeline-time">
            {formatDateTime(e.created_at)} ({timeAgo(e.created_at)})
          </span>
        </p>
        {e.note && <p className="offer-meta">Note: {e.note}</p>}
        {e.latitude !== null && e.longitude !== null && (
          <p className="offer-meta">
            Recorded position: {e.latitude}, {e.longitude} (numbers only —
            the map above shows the delivery's pickup and destination, not
            a live driver position).
          </p>
        )}
        {canCorrect && (
          <div className="offer-actions">
            <button
              type="button"
              className="btn btn-inline btn-ghost"
              onClick={() => onCorrect(item)}
            >
              Correct this event
            </button>
          </div>
        )}
      </div>
    </li>
  )
}

function CorrectionForm({
  item,
  deliveryReference,
  onDone,
  onCancel,
}: {
  item: TimelineEvent
  deliveryReference: string
  onDone: () => void
  onCancel: () => void
}) {
  const original = item.event
  const [eventType, setEventType] = useState(original.event_type)
  const [statusAfter, setStatusAfter] = useState<DeliveryStatus>(
    original.status_after ?? 'accepted',
  )
  const [note, setNote] = useState(original.note ?? '')
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [formError, setFormError] = useState('')
  const [message, setMessage] = useState('')

  async function submit() {
    setBusy(true)
    setFormError('')
    setMessage('')
    try {
      await createCorrection(original.id, {
        eventType,
        statusAfter,
        note,
        reason,
      })
      setMessage(
        `Correction saved for delivery ${deliveryReference}. The original event is unchanged and marked as corrected, and the correction has been recorded in the audit log.`,
      )
      onDone()
    } catch (err) {
      setFormError(
        friendlyError(err, 'Could not save that correction. Try again.'),
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="card">
      <h3 className="section-title">
        Correct event — {eventTypeLabel(original.event_type)} •{' '}
        {formatDateTime(original.created_at)}
      </h3>
      <p className="field-hint">
        A correction adds a NEW event to the timeline. The original
        event above stays exactly as it is — it is never edited or
        deleted — and is marked as corrected.
      </p>
      <p className="field-hint">
        What a correction can and cannot do: it can fix the event type,
        the status after, and the note. It cannot fix the event's
        timestamp — the time shown is set by the server when the event
        was recorded and cannot be changed. And it does NOT move the
        delivery status: if the delivery itself needs a different
        status, change it from Delivery Management.
      </p>

      {message && <p className="status-banner">{message}</p>}
      {formError && <p className="error">{formError}</p>}

      <label className="field">
        <span>Corrected event type</span>
        <select
          value={eventType}
          onChange={(e) => setEventType(e.target.value)}
          disabled={busy}
        >
          {ALL_STATUSES.map((s) => (
            <option key={s} value={s}>
              {deliveryStatusLabel(s)}
            </option>
          ))}
          {!ALL_STATUSES.includes(eventType as DeliveryStatus) && (
            <option value={eventType}>{eventTypeLabel(eventType)}</option>
          )}
        </select>
      </label>
      <label className="field">
        <span>Corrected status after</span>
        <select
          value={statusAfter}
          onChange={(e) => setStatusAfter(e.target.value as DeliveryStatus)}
          disabled={busy}
        >
          {ALL_STATUSES.map((s) => (
            <option key={s} value={s}>
              {deliveryStatusLabel(s)}
            </option>
          ))}
        </select>
      </label>
      <Field
        label="Corrected note"
        value={note}
        onChange={(e) => setNote(e.target.value)}
        placeholder="The corrected note for this event"
        disabled={busy}
      />
      <Field
        label="Reason for the correction (required)"
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        placeholder="Why is this event record wrong?"
        disabled={busy}
      />
      <div className="offer-actions">
        <PillButton
          disabled={busy || !reason.trim() || !eventType.trim()}
          onClick={() => void submit()}
        >
          Save correction
        </PillButton>
        <button
          type="button"
          className="btn btn-ghost btn-inline"
          disabled={busy}
          onClick={onCancel}
        >
          Cancel
        </button>
      </div>
    </div>
  )
}

export default function TrackingDetail() {
  const { id } = useParams<{ id: string }>()
  const { hasPermission } = useAdmin()
  const canCorrect = hasPermission('tracking.manage')
  const canApprove = hasPermission('payouts.process')
  // Reassigning needs both permissions (checked again in the data
  // layer by reassignDelivery).
  const canReassign =
    hasPermission('dispatch.assign') && hasPermission('deliveries.manage')

  const [correcting, setCorrecting] = useState<TimelineEvent | null>(null)
  const [message, setMessage] = useState('')
  const [proofError, setProofError] = useState('')
  const [openingProofId, setOpeningProofId] = useState<string | null>(null)
  const [confirmingApprove, setConfirmingApprove] = useState(false)
  const [approving, setApproving] = useState(false)
  const [approveError, setApproveError] = useState('')

  // Reassign form (Stage 12 fix, F10)
  const [selectedDriverId, setSelectedDriverId] = useState('')
  const [reassignReason, setReassignReason] = useState('')
  const [confirmingReassign, setConfirmingReassign] = useState(false)
  const [reassigning, setReassigning] = useState(false)
  const [reassignError, setReassignError] = useState('')

  const { data, loading, error, refresh } = useLiveData<DeliveryTimeline>(
    async () => {
      if (!id) throw new Error('No delivery selected.')
      return loadDeliveryTimeline(id)
    },
    [id],
    'Could not load this delivery timeline. Try again.',
  )

  // Current assignment + approved drivers for the reassign control.
  const {
    data: reassignData,
    loading: reassignLoading,
    error: reassignErrorLoading,
    refresh: refreshReassign,
  } = useLiveData<{
    history: AssignmentHistoryItem[]
    drivers: EligibleDriver[]
  }>(
    async () => {
      if (!id) throw new Error('No delivery selected.')
      const [history, drivers] = await Promise.all([
        loadAssignmentHistory(id),
        loadEligibleDrivers(),
      ])
      return { history, drivers }
    },
    [id],
    'Could not load drivers for reassignment. Try again.',
  )

  async function openProof(storagePath: string, proofId: string) {
    setProofError('')
    setOpeningProofId(proofId)
    try {
      const url = await createProofViewUrl(storagePath)
      if (!url) {
        setProofError(
          'That proof photo could not be opened. Try again.',
        )
        return
      }
      window.open(url, '_blank', 'noopener,noreferrer')
    } finally {
      setOpeningProofId(null)
    }
  }

  async function runApprove() {
    if (!id) return
    setApproving(true)
    setApproveError('')
    setMessage('')
    try {
      const { amountCents } = await approveDelivery(id)
      setConfirmingApprove(false)
      setMessage(
        `Delivery ${data?.delivery.reference_number} approved. A payout of ${money(fromCents(amountCents))} was created and is under review — a Super Admin approves it from the Earnings page.`,
      )
      await refresh()
    } catch (err) {
      setApproveError(
        friendlyError(err, 'Could not approve this delivery. Try again.'),
      )
    } finally {
      setApproving(false)
    }
  }

  async function runReassign(selectedName: string) {
    if (!id || !selectedDriverId) return
    setReassigning(true)
    setReassignError('')
    setMessage('')
    try {
      const result = await reassignDelivery(
        id,
        selectedDriverId,
        reassignReason,
      )
      setConfirmingReassign(false)
      setReassignReason('')
      setSelectedDriverId('')
      setMessage(
        `Delivery ${data?.delivery.reference_number} reassigned to ${selectedName}. The new driver and the previous driver have been notified, and the change has been recorded in the audit log.${combinedEmailNote([result.email, result.previousEmail])}`,
      )
      await Promise.all([refresh(), refreshReassign()])
    } catch (err) {
      setReassignError(
        friendlyError(err, 'Could not reassign this delivery. Try again.'),
      )
    } finally {
      setReassigning(false)
    }
  }

  if (loading) {
    return (
      <section>
        <h1>Tracking</h1>
        <p className="empty"><LoadingScreen size="sm" /></p>
      </section>
    )
  }

  if (error || !data) {
    return (
      <section>
        <h1>Tracking</h1>
        <p className="error">{error || 'Could not load this timeline.'}</p>
        <button className="link" onClick={() => void refresh()}>
          Try again
        </button>
      </section>
    )
  }

  const { delivery, events, corrections, proofs } = data

  // Reassign state (Stage 12 fix, F10): the latest active
  // assignment (offered / accepted) names the current driver; the
  // delivery keeps its progress step when reassigned.
  const isReassignable = REASSIGNABLE_STATUSES.includes(delivery.status)
  const latestAssignment = (reassignData?.history ?? []).find((h) =>
    ['offered', 'accepted'].includes(h.assignment.status),
  )
  const currentDriverName = latestAssignment?.driverName ?? null
  const currentDriverId = latestAssignment?.assignment.driver_id ?? null
  const reassignDrivers = (reassignData?.drivers ?? []).filter(
    (d) => d.driver.id !== currentDriverId,
  )
  const selectedReassignDriver = reassignDrivers.find(
    (d) => d.driver.id === selectedDriverId,
  )
  const selectedReassignName = selectedReassignDriver
    ? `${selectedReassignDriver.account?.first_name ?? ''} ${selectedReassignDriver.account?.last_name ?? ''}`.trim() ||
      selectedReassignDriver.account?.email ||
      'Unknown driver'
    : ''

  return (
    <section>
      <p className="offer-meta">
        <Link to="/admin/tracking">← Back to Tracking</Link> •{' '}
        <Link to={`/admin/deliveries/${delivery.id}`}>
          Delivery details
        </Link>
      </p>
      <h1>{delivery.reference_number}</h1>
      <p>
        <DeliveryStatusBadge status={delivery.status} />
      </p>
      <p className="offer-meta">
        {delivery.pickup_address} → {delivery.destination_address}
      </p>
      <MapView
        pickup={{ label: 'Pickup', address: delivery.pickup_address }}
        destination={{
          label: 'Destination',
          address: delivery.destination_address,
        }}
        height={280}
        note="Pickup and destination for this delivery. This is not a live driver position — the timeline below is the event record the driver logs."
      />
      <p className="offer-meta">
        Created {formatDateTime(delivery.created_at)}
      </p>

      {message && <p className="status-banner">{message}</p>}

      {!canCorrect && (
        <p className="empty">
          You do not have the tracking.manage permission, so you can view
          this timeline but cannot correct a tracking record. Ask a Super
          Admin to grant it to your role.
        </p>
      )}

      <h2 className="section-title">Timeline</h2>
      <p className="field-hint">
        Every event the driver recorded, in the order it happened. The
        original events are never edited or deleted from here — a
        correction adds a new event below the one it corrects.
      </p>
      {events.length === 0 && (
        <p className="empty">
          No delivery events recorded yet — the driver has not logged any
          progress on this delivery.
        </p>
      )}
      <ol className="timeline">
        {events.map((item, index) => (
          <TimelineRow
            key={item.event.id}
            item={item}
            index={index}
            canCorrect={canCorrect && !item.event.is_correction}
            onCorrect={(selected) => {
              setCorrecting(selected)
              setMessage('')
            }}
          />
        ))}
      </ol>

      {correcting && (
        <CorrectionForm
          item={correcting}
          deliveryReference={delivery.reference_number}
          onDone={() => {
            setCorrecting(null)
            setMessage(
              `Correction saved for delivery ${delivery.reference_number}. The original event is unchanged and marked as corrected, and the correction has been recorded in the audit log.`,
            )
            void refresh()
          }}
          onCancel={() => setCorrecting(null)}
        />
      )}

      {corrections.length > 0 && (
        <>
          <h2 className="section-title">
            Corrections ({corrections.length})
          </h2>
          <p className="field-hint">
            Each correction is a new event row, recorded by the admin
            named on it, with the reason and the corrected details. The
            original events they correct are still in the timeline above,
            marked as corrected.
          </p>
          {corrections.map((item) => (
            <p key={item.event.id} className="offer-meta">
              Correction by {item.recordedByName} •{' '}
              {formatDateTime(item.event.created_at)} •{' '}
              {eventTypeLabel(item.event.event_type)}
              {item.event.status_after
                ? ` — ${deliveryStatusLabel(item.event.status_after)}`
                : ''}{' '}
              • Reason: {item.event.correction_reason ?? '—'}
            </p>
          ))}
        </>
      )}

      <h2 className="section-title">Proof of delivery</h2>
      <p className="field-hint">
        Photos the driver uploaded for this delivery. Each photo opens
        through a fresh link that stops working after 60 seconds — no
        permanent link to a proof photo is shown or stored here.
      </p>
      {proofError && <p className="error">{proofError}</p>}
      {proofs.length === 0 && (
        <p className="empty">
          No proof photos uploaded for this delivery yet.
        </p>
      )}
      {proofs.map((item) => (
        <div key={item.proof.id} className="card">
          <p>
            <strong>{item.proof.file_name ?? 'Proof photo'}</strong>{' '}
            <span className="status-badge neutral">{item.stepLabel}</span>
          </p>
          <p className="offer-meta">
            Uploaded by {item.uploadedByName} •{' '}
            {formatDateTime(item.proof.submitted_at)} (
            {timeAgo(item.proof.submitted_at)})
          </p>
          {item.proof.notes && (
            <p className="offer-meta">Notes: {item.proof.notes}</p>
          )}
          <p className="field-hint">
            The step shown ({item.stepLabel}) comes from the nearest
            delivery event before this photo was uploaded — the photo
            itself carries no step, so no step is guessed when the
            record does not support one.
          </p>
          <div className="offer-actions">
            <button
              type="button"
              className="btn btn-inline btn-ghost"
              disabled={openingProofId === item.proof.id}
              onClick={() =>
                void openProof(item.proof.storage_path, item.proof.id)
              }
            >
              {openingProofId === item.proof.id
                ? 'Opening…'
                : 'View photo'}
            </button>
          </div>
        </div>
      ))}

      <p className="field-hint">
        Corrections need the tracking.manage permission and are recorded
        in the audit log (action tracking.correct). A correction fixes
        the event record only — it never moves the delivery status and
        never changes an event's timestamp. To move the delivery
        status, use Delivery Management.
      </p>

      {delivery.status === 'delivered' && (
        <>
          <h2 className="section-title">Approve delivery</h2>
          <p className="field-hint">
            Approving this delivery creates its payout: the amount is
            the delivery's recorded earnings plus any adjustments
            linked to them, and the payout starts under review. A
            Super Admin then approves it from the Earnings page. The
            approval is recorded in the timeline above and in the
            audit log.
          </p>
          {approveError && <p className="error">{approveError}</p>}
          {!canApprove && (
            <p className="empty">
              Approving a delivery needs the payouts.process permission.
              Ask a Super Admin to grant it to your role.
            </p>
          )}
          {canApprove && !confirmingApprove && (
            <div className="offer-actions">
              <PillButton onClick={() => setConfirmingApprove(true)}>
                Approve delivery
              </PillButton>
            </div>
          )}
          {canApprove && confirmingApprove && (
            <div className="card">
              <p>
                <strong>Approve delivery {delivery.reference_number}?</strong>{' '}
                This creates a payout for the driver from the earnings
                already recorded for this delivery.
              </p>
              <p className="field-hint">
                Earnings must already be recorded for this delivery —
                if they have not been, approve from the Earnings page
                after recording them. A delivery that already has a
                payout cannot be approved again.
              </p>
              <div className="offer-actions">
                <PillButton disabled={approving} onClick={() => void runApprove()}>
                  {approving ? 'Approving…' : 'Confirm approval'}
                </PillButton>
                <button
                  type="button"
                  className="btn btn-ghost btn-inline"
                  disabled={approving}
                  onClick={() => setConfirmingApprove(false)}
                >
                  Back
                </button>
              </div>
            </div>
          )}
        </>
      )}

      {/* Stage 12 fix (F10) — reassign an in-progress delivery from
          the tracking page. Previously the reassign refusal pointed
          here for a tracking correction, but no reassign control
          existed on this page at all. A reassignment keeps the
          delivery's current progress step; terminal deliveries
          cannot be reassigned. */}
      {isReassignable && (
        <>
          <h2 className="section-title">Reassign delivery</h2>
          <p className="field-hint">
            Move this delivery to a different approved driver. The
            delivery keeps its current progress step, the new driver
            and the previous driver are notified, and the change is
            recorded in the audit log.
          </p>
          {reassignError && <p className="error">{reassignError}</p>}
          {!canReassign && (
            <p className="empty">
              Reassigning a delivery needs the dispatch.assign and
              deliveries.manage permissions. Ask a Super Admin to grant
              them to your role.
            </p>
          )}
          {canReassign && reassignLoading && (
            <p className="empty"><LoadingScreen size="sm" /></p>
          )}
          {canReassign && !reassignLoading && reassignErrorLoading && (
            <p className="error">{reassignErrorLoading}</p>
          )}
          {canReassign && !reassignLoading && !reassignErrorLoading && (
            <>
              <p className="offer-meta">
                Currently with{' '}
                {currentDriverName ?? 'no driver assigned yet'} •{' '}
                {delivery.reference_number}
              </p>
              {reassignDrivers.length === 0 && (
                <p className="empty">
                  No other approved drivers are available to reassign
                  this delivery to.
                </p>
              )}
              {reassignDrivers.length > 0 && !confirmingReassign && (
                <div className="card">
                  <label className="field">
                    <span>Reassign to</span>
                    <select
                      value={selectedDriverId}
                      onChange={(e) => setSelectedDriverId(e.target.value)}
                      disabled={reassigning}
                    >
                      <option value="">Choose a driver…</option>
                      {reassignDrivers.map((d) => {
                        const name =
                          `${d.account?.first_name ?? ''} ${d.account?.last_name ?? ''}`.trim() ||
                          d.account?.email ||
                          'Unknown driver'
                        return (
                          <option key={d.driver.id} value={d.driver.id}>
                            {name}
                          </option>
                        )
                      })}
                    </select>
                  </label>
                  <Field
                    label="Reason for reassignment (required)"
                    value={reassignReason}
                    onChange={(e) => setReassignReason(e.target.value)}
                    placeholder="Why is this delivery being reassigned?"
                    disabled={reassigning}
                  />
                  <div className="offer-actions">
                    <PillButton
                      disabled={
                        reassigning ||
                        !selectedDriverId ||
                        !reassignReason.trim()
                      }
                      onClick={() => setConfirmingReassign(true)}
                    >
                      Review reassignment
                    </PillButton>
                  </div>
                </div>
              )}
              {confirmingReassign && (
                <div className="card">
                  <p>
                    <strong>
                      Reassign delivery {delivery.reference_number} from{' '}
                      {currentDriverName ?? 'no driver'} to{' '}
                      {selectedReassignName}?
                    </strong>
                  </p>
                  <p className="field-hint">
                    Reason: {reassignReason.trim()} • The delivery
                    keeps its current progress step, and both drivers
                    will be notified.
                  </p>
                  <div className="offer-actions">
                    <PillButton
                      disabled={reassigning}
                      onClick={() => void runReassign(selectedReassignName)}
                    >
                      {reassigning ? 'Reassigning…' : 'Confirm reassignment'}
                    </PillButton>
                    <button
                      type="button"
                      className="btn btn-ghost btn-inline"
                      disabled={reassigning}
                      onClick={() => setConfirmingReassign(false)}
                    >
                      Back
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </>
      )}
    </section>
  )
}
