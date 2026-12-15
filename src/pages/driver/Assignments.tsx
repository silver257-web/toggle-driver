// Assignments (Stage 4) — the driver's assigned deliveries from
// live tables: delivery_assignments joined (in code) to deliveries,
// delivery_items and delivery_events.
//
// * Offered assignments: accept / decline updates the assignment row.
// * Accepted assignments: the workflow stepper inserts delivery_events
//   rows. deliveries.status is never touched from here.
// * Proof photos upload to the private proof-of-delivery bucket.
// * A problem opens a support ticket linked by delivery reference.

import { useState } from 'react'
import AssignmentCard from '../../components/AssignmentCard'
import { StorefrontArt } from '../../components/FlatArt'
import { useLiveData } from '../../hooks/useLiveData'
import {
  loadAssignments,
  logDeliveryEvent,
  reportAssignmentProblem,
  respondToAssignment,
  uploadProofOfDelivery,
  type AssignmentWithDelivery,
} from '../../lib/driverData'
import type { DeliveryStatus } from '../../lib/database.types'
import { friendlyError } from '../../lib/format'
import { useDriver } from '../../state/driver'
import LoadingScreen from '../../components/LoadingScreen'

export default function Assignments() {
  const { userId, driverId, flash } = useDriver()
  const [busy, setBusy] = useState(false)

  const { data, loading, error, refresh } = useLiveData(
    async () => {
      if (!driverId) throw new Error('You need to sign in.')
      return loadAssignments(driverId)
    },
    [driverId],
    'Could not load your assignments. Try again.',
  )

  async function run(action: () => Promise<unknown>, okMessage: string) {
    setBusy(true)
    try {
      await action()
      flash(okMessage)
      await refresh()
    } catch (err) {
      flash(friendlyError(err, 'Could not save that. Try again.'))
    } finally {
      setBusy(false)
    }
  }

  function handleRespond(assignmentId: string, response: 'accepted' | 'declined') {
    void run(
      () => respondToAssignment(assignmentId, response),
      response === 'accepted'
        ? 'Assignment accepted — it is now in progress.'
        : 'Assignment declined.',
    )
  }

  function handleAdvance(item: AssignmentWithDelivery, nextStatus: DeliveryStatus) {
    if (!driverId) return
    void run(
      () =>
        logDeliveryEvent({
          deliveryId: item.assignment.delivery_id,
          assignmentId: item.assignment.id,
          driverId,
          statusAfter: nextStatus,
          note:
            nextStatus === 'failed'
              ? 'Driver reported the delivery as failed.'
              : null,
        }),
      nextStatus === 'failed'
        ? 'Delivery marked as failed. Support has been notified through your progress log.'
        : 'Progress saved.',
    )
  }

  function handleReportProblem(item: AssignmentWithDelivery, problem: string) {
    if (!driverId || !userId || !item.delivery) return
    void run(
      () =>
        reportAssignmentProblem(
          driverId,
          userId,
          item.delivery?.reference_number ?? 'unknown',
          problem,
        ),
      'Problem reported — see the Support page for replies.',
    )
  }

  async function handleUploadProof(
    item: AssignmentWithDelivery,
    file: File,
    stage: 'picked_up' | 'delivered',
  ): Promise<string | null> {
    if (!userId || !driverId) return null
    const { viewUrl } = await uploadProofOfDelivery(
      userId,
      driverId,
      item.assignment.delivery_id,
      item.assignment.id,
      file,
      stage === 'picked_up' ? 'Pickup photo' : 'Delivery photo',
    )
    flash('Photo saved.')
    return viewUrl
  }

  if (loading) {
    return (
      <section>
        <h2 className="section-title">Assignments</h2>
        <p className="empty"><LoadingScreen size="sm" /></p>
      </section>
    )
  }

  if (error || !data) {
    return (
      <section>
        <h2 className="section-title">Assignments</h2>
        <p className="error">{error || 'Could not load your assignments.'}</p>
        <button className="link" onClick={() => void refresh()}>
          Try again
        </button>
      </section>
    )
  }

  const offered = data.filter(
    (a) =>
      a.assignment.status === 'offered' &&
      a.delivery?.status !== 'cancelled',
  )
  const active = data.filter(
    (a) =>
      a.assignment.status === 'accepted' &&
      a.delivery?.status !== 'cancelled' &&
      a.latestEvent?.status_after !== 'delivered' &&
      a.latestEvent?.status_after !== 'failed',
  )
  const finished = data.filter(
    (a) =>
      a.assignment.status === 'completed' ||
      a.latestEvent?.status_after === 'delivered' ||
      a.latestEvent?.status_after === 'failed',
  )
  const declined = data.filter(
    (a) =>
      a.assignment.status === 'declined' ||
      a.assignment.status === 'cancelled' ||
      a.assignment.status === 'reassigned',
  )

  const cardProps = {
    onRespond: handleRespond,
    onAdvance: handleAdvance,
    onReportProblem: handleReportProblem,
    onUploadProof: handleUploadProof,
    busy,
  }

  return (
    <section>
      <h2 className="section-title">Offers waiting for you</h2>
      {offered.map((item) => (
        <AssignmentCard key={item.assignment.id} item={item} {...cardProps} />
      ))}
      {offered.length === 0 && (
        <div className="empty-state">
          <StorefrontArt />
          <p>
            No deliveries waiting for an answer. New assignments will
            appear here once dispatch assigns one to you.
          </p>
        </div>
      )}

      <h2 className="section-title">In progress</h2>
      {active.map((item) => (
        <AssignmentCard key={item.assignment.id} item={item} {...cardProps} />
      ))}
      {active.length === 0 && (
        <p className="empty">No deliveries in progress.</p>
      )}

      <h2 className="section-title">Finished</h2>
      {finished.map((item) => (
        <AssignmentCard key={item.assignment.id} item={item} {...cardProps} />
      ))}
      {finished.length === 0 && (
        <p className="empty">No finished deliveries yet.</p>
      )}

      {declined.length > 0 && (
        <>
          <h2 className="section-title">Declined or reassigned</h2>
          {declined.map((item) => (
            <AssignmentCard
              key={item.assignment.id}
              item={item}
              {...cardProps}
            />
          ))}
        </>
      )}
    </section>
  )
}
