// Assignment card (Stage 4) — one delivery assignment with its
// delivery, items and progress.
//
// RLS design, read this before changing the buttons:
// * Accept / Decline only updates the assignment row's status to
//   'accepted' / 'declined' — the only update a driver may make.
// * Delivery progress is NEVER an update to deliveries.status (there
//   is no driver UPDATE policy on deliveries). Each step inserts a
//   delivery_events row; the current step is derived from the latest
//   event. deliveries.status is moved by admins / server-side code in
//   later stages.
// * A problem is reported as a support ticket whose subject carries
//   the delivery reference number — support_tickets has no delivery
//   column (see reportAssignmentProblem in src/lib/driverData.ts).
// * Proof photos go to the private proof-of-delivery bucket (signed
//   URLs only) and are recorded in proof_of_delivery.

import { useState, type FormEvent } from 'react'
import {
  DELIVERY_STEPS,
  stepIndexForEvent,
  type AssignmentWithDelivery,
} from '../lib/driverData'
import type { DeliveryStatus } from '../lib/database.types'
import { formatDateTime, money } from '../lib/format'
import MapView from './MapView'
import PillButton from './PillButton'
import LoadingScreen from './LoadingScreen'
import { ArrowCircle } from './FlatArt'

interface AssignmentCardProps {
  item: AssignmentWithDelivery
  onRespond: (assignmentId: string, response: 'accepted' | 'declined') => void
  onAdvance: (item: AssignmentWithDelivery, nextStatus: DeliveryStatus) => void
  onReportProblem: (item: AssignmentWithDelivery, problem: string) => void
  onUploadProof: (
    item: AssignmentWithDelivery,
    file: File,
    stage: 'picked_up' | 'delivered',
  ) => Promise<string | null>
  busy?: boolean
}

const STEP_LABEL: Record<string, string> = {
  accepted: 'Accepted',
  en_route_to_pickup: 'Heading to pickup',
  arrived_at_pickup: 'Arrived at pickup',
  picked_up: 'Picked up',
  in_transit: 'On the way',
  arrived_at_destination: 'Arrived at destination',
  delivered: 'Delivered',
  failed: 'Failed',
}

export default function AssignmentCard({
  item,
  onRespond,
  onAdvance,
  onReportProblem,
  onUploadProof,
  busy,
}: AssignmentCardProps) {
  const { assignment, delivery, items, events, latestEvent } = item
  const [showProblem, setShowProblem] = useState(false)
  const [problem, setProblem] = useState('')
  const [uploadingProof, setUploadingProof] = useState(false)
  const [proofError, setProofError] = useState('')
  const [proofLinks, setProofLinks] = useState<
    Array<{ label: string; url: string }>
  >([])

  const stepIndex = stepIndexForEvent(latestEvent)
  const isFailed = stepIndex === -2
  const isDelivered = latestEvent?.status_after === 'delivered'
  // Steps done so far: 'accepted' counts as done once the assignment
  // is accepted, even before any event row exists.
  const doneIndex = stepIndex === -1 ? 0 : stepIndex
  const nextStep =
    !isFailed && !isDelivered && assignment.status === 'accepted'
      ? DELIVERY_STEPS[doneIndex + 1] ?? null
      : null

  async function handleProof(
    file: File | undefined,
    stage: 'picked_up' | 'delivered',
  ) {
    if (!file) return
    setUploadingProof(true)
    setProofError('')
    try {
      const url = await onUploadProof(item, file, stage)
      if (url) {
        setProofLinks((prev) => [
          ...prev,
          { label: stage === 'picked_up' ? 'Pickup photo' : 'Delivery photo', url },
        ])
      }
    } catch (err) {
      setProofError(
        err instanceof Error ? err.message : 'Photo upload failed. Try again.',
      )
    } finally {
      setUploadingProof(false)
    }
  }

  function submitProblem(e: FormEvent) {
    e.preventDefault()
    if (!problem.trim()) return
    onReportProblem(item, problem.trim())
    setProblem('')
    setShowProblem(false)
  }

  // Declined / cancelled / reassigned assignments: RLS hides the
  // delivery once the assignment leaves offered / accepted /
  // completed, so there are no delivery details to show — only the
  // assignment itself.
  if (!delivery) {
    return (
      <article className="card">
        <div className="offer-top">
          <span className="offer-type">Assignment</span>
          <span>{formatDateTime(assignment.assigned_at)}</span>
        </div>
        <p className="offer-meta">
          Status: {assignment.status}
          {assignment.responded_at
            ? ` • Answered ${formatDateTime(assignment.responded_at)}`
            : ''}
        </p>
        <p className="empty">
          Delivery details are no longer shown for this assignment.
        </p>
      </article>
    )
  }

  return (
    <article className="card">
      <div className="offer-top">
        <span className="offer-type">
          Delivery {delivery.reference_number} • {delivery.priority}
        </span>
        <span className="offer-estimate">
          Pay <strong>{money(delivery.driver_compensation)}</strong>
        </span>
      </div>
      <h3>{delivery.destination_address}</h3>
      <p className="offer-store">Pickup: {delivery.pickup_address}</p>
      <p className="offer-meta">
        Assigned {formatDateTime(assignment.assigned_at)}
        {assignment.status === 'offered' ? ' • Awaiting your answer' : ''}
        {delivery.scheduled_pickup_at
          ? ` • Pickup by ${formatDateTime(delivery.scheduled_pickup_at)}`
          : ''}
      </p>

      <MapView
        pickup={{ label: 'Pickup', address: delivery.pickup_address }}
        destination={{
          label: 'Destination',
          address: delivery.destination_address,
        }}
        height={200}
      />

      <div className="divider" />
      <dl className="offer-breakdown">
        <div>
          <dt>Pickup contact</dt>
          <dd>
            {delivery.pickup_contact_name ?? '—'}
            {delivery.pickup_contact_phone
              ? ` • ${delivery.pickup_contact_phone}`
              : ''}
          </dd>
        </div>
        <div>
          <dt>Destination contact</dt>
          <dd>
            {delivery.destination_contact_name ?? '—'}
            {delivery.destination_contact_phone
              ? ` • ${delivery.destination_contact_phone}`
              : ''}
          </dd>
        </div>
        {delivery.pickup_instructions && (
          <div>
            <dt>Pickup instructions</dt>
            <dd>{delivery.pickup_instructions}</dd>
          </div>
        )}
        {delivery.delivery_instructions && (
          <div>
            <dt>Delivery instructions</dt>
            <dd>{delivery.delivery_instructions}</dd>
          </div>
        )}
        {delivery.special_handling && (
          <div>
            <dt>Special handling</dt>
            <dd>{delivery.special_handling}</dd>
          </div>
        )}
      </dl>

      {items.length > 0 && (
        <>
          <div className="divider" />
          <p className="offer-meta">Items</p>
          <ul className="missing-list">
            {items.map((it) => (
              <li key={it.id}>
                {it.quantity} × {it.description}
                {it.special_handling ? ` (${it.special_handling})` : ''}
              </li>
            ))}
          </ul>
        </>
      )}

      {assignment.status === 'offered' && (
        <div className="offer-actions">
          <PillButton
            variant="ghost"
            disabled={busy}
            onClick={() => onRespond(assignment.id, 'declined')}
          >
            Decline
          </PillButton>
          <PillButton
            disabled={busy}
            onClick={() => onRespond(assignment.id, 'accepted')}
          >
            Accept
          </PillButton>
        </div>
      )}

      {assignment.status === 'accepted' && !isFailed && !isDelivered && (
        <>
          <div className="divider" />
          <ol className="stops" aria-label="Delivery progress">
            {DELIVERY_STEPS.map((step, i) => (
              <li
                key={step.status}
                className={i <= doneIndex ? 'done' : i === doneIndex + 1 ? 'current' : ''}
              >
                <div>
                  <strong>{step.label}</strong>
                  {i <= doneIndex && <p>Done</p>}
                  {i === doneIndex + 1 && <p>Next step</p>}
                </div>
                {i <= doneIndex && <span className="done-mark">✓ Done</span>}
              </li>
            ))}
          </ol>
          {nextStep && (
            <div className="offer-actions">
              <PillButton
                disabled={busy}
                onClick={() => onAdvance(item, nextStep.status)}
              >
                <ArrowCircle />
                {nextStep.action}
              </PillButton>
              <PillButton
                variant="ghost"
                disabled={busy}
                onClick={() => onAdvance(item, 'failed')}
              >
                Report failed
              </PillButton>
            </div>
          )}
          {(nextStep?.status === 'picked_up' ||
            nextStep?.status === 'delivered') && (
            <div className="proof-row">
              <label className="file-input-label">
                {uploadingProof ? (
                  <>
                    <LoadingScreen size="sm" /> Uploading…
                  </>
                ) : nextStep.status === 'picked_up' ? (
                  'Add pickup photo (optional)'
                ) : (
                  'Add delivery photo (optional)'
                )}
                <input
                  type="file"
                  accept=".jpg,.jpeg,.png,image/jpeg,image/png"
                  disabled={uploadingProof || busy}
                  onChange={(e) => {
                    void handleProof(
                      e.target.files?.[0],
                      nextStep.status as 'picked_up' | 'delivered',
                    )
                    e.target.value = ''
                  }}
                />
              </label>
              {proofError && <p className="error">{proofError}</p>}
            </div>
          )}
          {proofLinks.map((link) => (
            <p key={link.url} className="offer-meta">
              {link.label} saved —{' '}
              <a href={link.url} target="_blank" rel="noopener noreferrer">
                View photo
              </a>{' '}
              (link lasts 60 seconds)
            </p>
          ))}
        </>
      )}

      {isDelivered && (
        <p className="offer-meta">
          <strong className="status-approved">Delivered</strong>
          {latestEvent
            ? ` • ${formatDateTime(latestEvent.created_at)}`
            : ''}
        </p>
      )}
      {isFailed && (
        <p className="offer-meta">
          <strong className="status-rejected">Delivery failed</strong>
          {latestEvent?.note ? ` • ${latestEvent.note}` : ''}
          {latestEvent
            ? ` • ${formatDateTime(latestEvent.created_at)}`
            : ''}
        </p>
      )}

      {events.length > 0 && (
        <>
          <div className="divider" />
          <p className="offer-meta">Progress log</p>
          <ul className="missing-list">
            {events.map((ev) => (
              <li key={ev.id}>
                {STEP_LABEL[ev.status_after ?? ev.event_type] ??
                  ev.event_type}{' '}
                • {formatDateTime(ev.created_at)}
                {ev.note ? ` • ${ev.note}` : ''}
              </li>
            ))}
          </ul>
        </>
      )}

      {assignment.status === 'accepted' && !isDelivered && (
        <>
          <div className="offer-actions">
            <PillButton
              variant="ghost"
              onClick={() => setShowProblem((prev) => !prev)}
            >
              {showProblem ? 'Close problem report' : 'Report a problem'}
            </PillButton>
          </div>
          {showProblem && (
            <form onSubmit={submitProblem} className="inline-form">
              <label className="field">
                <span>What is the problem?</span>
                <textarea
                  rows={3}
                  placeholder="Describe the problem with this delivery…"
                  value={problem}
                  onChange={(e) => setProblem(e.target.value)}
                />
              </label>
              <p className="field-hint">
                This opens a support ticket linked to delivery{' '}
                {delivery.reference_number}. Support will reply on the
                Support page.
              </p>
              <PillButton type="submit" disabled={!problem.trim() || busy}>
                Send problem report
              </PillButton>
            </form>
          )}
        </>
      )}
    </article>
  )
}
