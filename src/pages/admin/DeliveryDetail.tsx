// Delivery detail (Stage 6) — one delivery for an admin: pickup and
// destination, items, schedule and pay, read-only assignment info,
// status actions, edit form, and the audit trail.
//
// Assignment is READ-ONLY here: assigning and reassigning happen in
// Dispatch (Stage 7). Status actions only ever offer a move the
// database transition map allows; cancel always needs a reason.

import { useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { useAdmin } from '../../hooks/useAdmin'
import { useLiveData } from '../../hooks/useLiveData'
import {
  auditValueText,
  deliveryStatusLabel,
} from '../../lib/adminData'
import {
  cancelDelivery,
  changeDeliveryStatus,
  isTerminalDeliveryStatus,
  loadDelivery,
  updateDelivery,
  type DeliveryDetail as DeliveryDetailData,
  type DeliveryFormInput,
} from '../../lib/deliveryData'
import { formatDateTime, friendlyError, money } from '../../lib/format'
import { DeliveryStatusBadge } from '../../components/StatusBadge'
import DeliveryFormFields, {
  deliveryToFormInput,
} from '../../components/DeliveryForm'
import Field from '../../components/Field'
import MapView from '../../components/MapView'
import PillButton from '../../components/PillButton'
import type { DeliveryStatus } from '../../lib/database.types'
import LoadingScreen from '../../components/LoadingScreen'

const PRIORITY_LABELS: Record<string, string> = {
  standard: 'Standard',
  express: 'Express',
  urgent: 'Urgent',
}

function assignmentStatusLabel(status: string): string {
  return status.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())
}

type PendingAction = 'dispatch' | 'cancel' | null

export default function DeliveryDetail() {
  const { id } = useParams<{ id: string }>()
  const { hasPermission } = useAdmin()
  const canManage = hasPermission('deliveries.manage')

  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [formError, setFormError] = useState('')

  // Edit form
  const [editing, setEditing] = useState(false)
  const [form, setForm] = useState<DeliveryFormInput | null>(null)

  // Status action form
  const [pendingAction, setPendingAction] = useState<PendingAction>(null)
  const [cancelReason, setCancelReason] = useState('')

  const { data, loading, error, refresh } = useLiveData<DeliveryDetailData>(
    async () => {
      if (!id) throw new Error('No delivery selected.')
      return loadDelivery(id)
    },
    [id],
    'Could not load this delivery. Try again.',
  )

  async function runAction(
    work: () => Promise<unknown>,
    successMessage: string,
    reloadOnError = false,
  ): Promise<boolean> {
    setBusy(true)
    setFormError('')
    setMessage('')
    try {
      await work()
      setMessage(successMessage)
      await refresh()
      return true
    } catch (err) {
      setFormError(
        friendlyError(err, 'Could not save that change. Try again.'),
      )
      // When a save partly succeeded (for example the delivery details
      // saved but the items list did not), reload so the page shows
      // the true state instead of the attempted one.
      if (reloadOnError) await refresh()
      return false
    } finally {
      setBusy(false)
    }
  }

  function startEdit(detail: DeliveryDetailData) {
    setForm(deliveryToFormInput(detail.delivery, detail.items))
    setEditing(true)
    setFormError('')
  }

  if (loading) {
    return (
      <section>
        <h1>Delivery</h1>
        <p className="empty"><LoadingScreen size="sm" /></p>
      </section>
    )
  }

  if (error || !data) {
    return (
      <section>
        <h1>Delivery</h1>
        <p className="error">{error || 'Could not load this delivery.'}</p>
        <button className="link" onClick={() => void refresh()}>
          Try again
        </button>
      </section>
    )
  }

  const { delivery } = data
  const isTerminal = isTerminalDeliveryStatus(delivery.status)
  const canCancel = [
    'pending',
    'awaiting_assignment',
    'assigned',
    'accepted',
    'en_route_to_pickup',
    'arrived_at_pickup',
  ].includes(delivery.status)
  const canDispatch = delivery.status === 'pending'
  const inProgress = [
    'picked_up',
    'in_transit',
    'arrived_at_destination',
  ].includes(delivery.status)

  return (
    <section>
      <h1>{delivery.reference_number}</h1>
      <p>
        <DeliveryStatusBadge status={delivery.status} />{' '}
        {PRIORITY_LABELS[delivery.priority] ?? delivery.priority} priority
      </p>
      <p className="offer-meta">
        <Link to={`/admin/tracking/${delivery.id}`}>
          View tracking timeline
        </Link>
      </p>
      <p className="offer-meta">
        Created {formatDateTime(delivery.created_at)}
        {data.createdByName ? ` • Created by ${data.createdByName}` : ''}
      </p>

      <MapView
        pickup={{ label: 'Pickup', address: delivery.pickup_address }}
        destination={{
          label: 'Destination',
          address: delivery.destination_address,
        }}
        height={280}
      />

      {message && <p className="status-banner">{message}</p>}
      {formError && <p className="error">{formError}</p>}

      <h2 className="section-title">Delivery actions</h2>
      {!canManage && (
        <p className="empty">
          You do not have the deliveries.manage permission, so delivery
          actions are not available to you. Ask a Super Admin to grant
          it to your role.
        </p>
      )}
      {canManage && isTerminal && (
        <p className="empty">
          This delivery is {deliveryStatusLabel(delivery.status).toLowerCase()}{' '}
          and closed. No further actions are available.
        </p>
      )}
      {canManage && inProgress && (
        <p className="empty">
          This delivery is in progress — no admin status actions are
          available from here. The driver records progress on the
          delivery, and it can be completed or marked failed from there.
        </p>
      )}
      {canManage && !isTerminal && !inProgress && (
        <div className="card">
          <div className="offer-actions">
            {canDispatch && (
              <button
                type="button"
                className={`btn btn-inline${pendingAction === 'dispatch' ? '' : ' btn-ghost'}`}
                disabled={busy}
                onClick={() => {
                  setPendingAction('dispatch')
                  setFormError('')
                }}
              >
                Send to dispatch queue
              </button>
            )}
            {canCancel && (
              <button
                type="button"
                className={`btn btn-inline${pendingAction === 'cancel' ? '' : ' btn-ghost'}`}
                disabled={busy}
                onClick={() => {
                  setPendingAction('cancel')
                  setCancelReason('')
                  setFormError('')
                }}
              >
                Cancel delivery
              </button>
            )}
          </div>
          {pendingAction === 'dispatch' && (
            <div className="inline-form">
              <p>
                Send this delivery to the dispatch queue? Dispatch will
                then assign it to a driver (Stage 7).
              </p>
              <div className="offer-actions">
                <PillButton
                  disabled={busy}
                  onClick={() => {
                    if (!id) return
                    void runAction(
                      () =>
                        changeDeliveryStatus(
                          id,
                          'awaiting_assignment' as DeliveryStatus,
                          null,
                        ),
                      'Delivery sent to the dispatch queue. The action has been recorded in the audit log.',
                    ).then((ok) => {
                      if (ok) setPendingAction(null)
                    })
                  }}
                >
                  Confirm send to dispatch
                </PillButton>
                <button
                  type="button"
                  className="btn btn-ghost btn-inline"
                  disabled={busy}
                  onClick={() => setPendingAction(null)}
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
          {pendingAction === 'cancel' && (
            <div className="inline-form">
              <p>
                Cancel this delivery — a reason is required and is
                recorded in the audit log.
              </p>
              <Field
                label="Reason"
                value={cancelReason}
                onChange={(e) => setCancelReason(e.target.value)}
                placeholder="Why is this delivery cancelled?"
              />
              <div className="offer-actions">
                <PillButton
                  disabled={busy || !cancelReason.trim()}
                  onClick={() => {
                    if (!id) return
                    void runAction(
                      () => cancelDelivery(id, cancelReason),
                      'Delivery cancelled. The action has been recorded in the audit log.',
                    ).then((ok) => {
                      if (ok) setPendingAction(null)
                    })
                  }}
                >
                  Confirm cancel
                </PillButton>
                <button
                  type="button"
                  className="btn btn-ghost btn-inline"
                  disabled={busy}
                  onClick={() => setPendingAction(null)}
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {!editing && (
        <>
          <h2 className="section-title">Pickup</h2>
          <div className="card">
            <dl className="kv">
              <div>
                <dt>Address</dt>
                <dd>{delivery.pickup_address}</dd>
              </div>
              <div>
                <dt>Contact</dt>
                <dd>{delivery.pickup_contact_name ?? '—'}</dd>
              </div>
              <div>
                <dt>Phone</dt>
                <dd>{delivery.pickup_contact_phone ?? '—'}</dd>
              </div>
              <div>
                <dt>Instructions</dt>
                <dd>{delivery.pickup_instructions ?? '—'}</dd>
              </div>
            </dl>
          </div>

          <h2 className="section-title">Destination</h2>
          <div className="card">
            <dl className="kv">
              <div>
                <dt>Address</dt>
                <dd>{delivery.destination_address}</dd>
              </div>
              <div>
                <dt>Contact</dt>
                <dd>{delivery.destination_contact_name ?? '—'}</dd>
              </div>
              <div>
                <dt>Phone</dt>
                <dd>{delivery.destination_contact_phone ?? '—'}</dd>
              </div>
              <div>
                <dt>Instructions</dt>
                <dd>{delivery.delivery_instructions ?? '—'}</dd>
              </div>
            </dl>
          </div>

          <h2 className="section-title">Items</h2>
          {data.items.length === 0 && (
            <p className="empty">No items on this delivery.</p>
          )}
          {data.items.length > 0 && (
            <table className="admin-table">
              <thead>
                <tr>
                  <th>Description</th>
                  <th>Quantity</th>
                  <th>Special handling</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((item) => (
                  <tr key={item.id}>
                    <td>{item.description}</td>
                    <td>{item.quantity}</td>
                    <td>{item.special_handling ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          <h2 className="section-title">Schedule &amp; pay</h2>
          <div className="card">
            <dl className="kv">
              <div>
                <dt>Priority</dt>
                <dd>{PRIORITY_LABELS[delivery.priority] ?? delivery.priority}</dd>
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
              <div>
                <dt>Special handling</dt>
                <dd>{delivery.special_handling ?? '—'}</dd>
              </div>
              <div>
                <dt>Admin notes</dt>
                <dd>{delivery.admin_notes ?? '—'}</dd>
              </div>
            </dl>
          </div>
        </>
      )}

      {canManage && !editing && (
        <div className="offer-actions">
          <button
            type="button"
            className="btn btn-ghost btn-inline"
            onClick={() => startEdit(data)}
          >
            Edit delivery
          </button>
        </div>
      )}

      {editing && form && (
        <>
          <h2 className="section-title">Edit delivery</h2>
          <DeliveryFormFields
            value={form}
            onChange={setForm}
            disabled={busy}
          />
          <div className="offer-actions">
            <PillButton
              disabled={busy}
              onClick={() => {
                if (!id) return
                void runAction(
                  () => updateDelivery(id, form),
                  'Delivery saved. The change has been recorded in the audit log.',
                  true,
                ).then((ok) => {
                  if (ok) setEditing(false)
                })
              }}
            >
              Save delivery
            </PillButton>
            <button
              type="button"
              className="btn btn-ghost btn-inline"
              disabled={busy}
              onClick={() => {
                setEditing(false)
                setForm(null)
              }}
            >
              Cancel
            </button>
          </div>
        </>
      )}

      <h2 className="section-title">Assignment</h2>
      {data.assignments.length === 0 && (
        <p className="empty">
          Not assigned yet — assign it from{' '}
          <Link to="/admin/dispatch">Dispatch</Link>.
        </p>
      )}
      {data.assignments.map((item) => (
        <p key={item.assignment.id} className="offer-meta">
          {item.driverName}
          {item.driverEmail ? ` (${item.driverEmail})` : ''} • Assignment{' '}
          {assignmentStatusLabel(item.assignment.status)} •{' '}
          {formatDateTime(item.assignment.assigned_at)}
        </p>
      ))}
      {data.assignments.length > 0 && (
        <p className="field-hint">
          Assignment is managed in{' '}
          <Link to="/admin/dispatch">Dispatch</Link> — it is shown here
          for reference only. Open Dispatch to assign or reassign this
          delivery.
        </p>
      )}

      <h2 className="section-title">Audit trail</h2>
      {data.audit.length === 0 && (
        <p className="empty">
          No audit rows for this delivery yet — actions taken on this
          delivery will appear here.
        </p>
      )}
      {data.audit.map((row) => (
        <p key={row.log.id} className="offer-meta">
          {row.log.action} — {row.actorName} •{' '}
          {auditValueText(row.log.previous_value)} →{' '}
          {auditValueText(row.log.new_value)}
          {row.log.reason ? ` • ${row.log.reason}` : ''} •{' '}
          {formatDateTime(row.log.created_at)}
        </p>
      ))}
    </section>
  )
}
