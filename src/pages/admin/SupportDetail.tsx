// Support ticket detail (Stage 11) — one ticket with its full
// message thread, reply form, status change, assignment and
// admin-only internal notes.
//
// The thread is the exact support_messages rows the driver side
// reads: a reply written here appears on the driver's Support page
// as a "Support" message. Internal notes live in a separate
// admin-only table (migration 0008, not applied live yet) and are
// NEVER written into support_messages, so the driver never sees
// them — when the table does not exist yet the notes section says
// so instead of failing.
//
// Every write needs support.manage (checked in the data layer) and
// writes one audit row; a failed audit write after a saved change
// surfaces the established "saved but NOT recorded" error.

import { useEffect, useState, type FormEvent } from 'react'
import { Link, useParams } from 'react-router-dom'
import { useAdmin } from '../../hooks/useAdmin'
import { useDriver } from '../../state/driver'
import { useLiveData } from '../../hooks/useLiveData'
import { auditValueText } from '../../lib/adminData'
import {
  addTicketNote,
  assignTicket,
  changeTicketStatus,
  loadAdminTicketDetail,
  loadAssignableAdmins,
  replyToTicket,
  ticketCategoryLabel,
  ticketStatusLabel,
  ticketStatusTone,
  TICKET_STATUSES,
  type AdminTicketDetail,
} from '../../lib/supportData'
import { formatDateTime, friendlyError } from '../../lib/format'
import { StatusBadge } from '../../components/StatusBadge'
import PillButton from '../../components/PillButton'
import type { TicketStatus } from '../../lib/database.types'
import LoadingScreen from '../../components/LoadingScreen'

export default function SupportDetail() {
  const { id } = useParams<{ id: string }>()
  const ticketId = id ?? ''
  const { userId } = useDriver()
  const { hasPermission } = useAdmin()
  const canManage = hasPermission('support.manage')

  const [reply, setReply] = useState('')
  const [replying, setReplying] = useState(false)
  const [newStatus, setNewStatus] = useState<TicketStatus | ''>('')
  const [statusBusy, setStatusBusy] = useState(false)
  const [assignee, setAssignee] = useState('')
  const [assignBusy, setAssignBusy] = useState(false)
  const [note, setNote] = useState('')
  const [noteBusy, setNoteBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [formError, setFormError] = useState('')

  const { data, loading, error, refresh } =
    useLiveData<AdminTicketDetail | null>(
      () => loadAdminTicketDetail(ticketId),
      [ticketId],
      'Could not load this ticket. Try again.',
    )

  const { data: admins } = useLiveData(
    () => loadAssignableAdmins(),
    [],
    'Could not load the staff list.',
  )

  // Keep the assignment dropdown in step with the loaded ticket.
  useEffect(() => {
    if (data) setAssignee(data.ticket.assigned_to ?? '')
  }, [data])

  if (!id) {
    return (
      <section>
        <h1>Support ticket</h1>
        <p className="error">No ticket was selected.</p>
        <Link to="/admin/support">Back to Support</Link>
      </section>
    )
  }

  async function submitReply(e: FormEvent) {
    e.preventDefault()
    if (!reply.trim()) return
    setReplying(true)
    setFormError('')
    setMessage('')
    try {
      await replyToTicket(ticketId, reply)
      setReply('')
      setMessage('Reply sent — the driver will see it on their Support page.')
      await refresh()
    } catch (err) {
      setFormError(friendlyError(err, 'Could not send that reply. Try again.'))
    } finally {
      setReplying(false)
    }
  }

  async function saveStatus() {
    if (!newStatus || !data) return
    setStatusBusy(true)
    setFormError('')
    setMessage('')
    try {
      await changeTicketStatus(ticketId, newStatus)
      setMessage(
        `Ticket status changed to ${ticketStatusLabel(newStatus).toLowerCase()}.`,
      )
      setNewStatus('')
      await refresh()
    } catch (err) {
      setFormError(
        friendlyError(err, 'Could not change the ticket status. Try again.'),
      )
    } finally {
      setStatusBusy(false)
    }
  }

  async function saveAssignee() {
    if (!data) return
    setAssignBusy(true)
    setFormError('')
    setMessage('')
    try {
      await assignTicket(ticketId, assignee || null)
      setMessage(
        assignee
          ? 'Ticket assigned.'
          : 'Ticket unassigned.',
      )
      await refresh()
    } catch (err) {
      setFormError(
        friendlyError(err, 'Could not assign the ticket. Try again.'),
      )
    } finally {
      setAssignBusy(false)
    }
  }

  async function submitNote(e: FormEvent) {
    e.preventDefault()
    if (!note.trim()) return
    setNoteBusy(true)
    setFormError('')
    setMessage('')
    try {
      await addTicketNote(ticketId, note)
      setNote('')
      setMessage('Internal note added — only admins can see it.')
      await refresh()
    } catch (err) {
      setFormError(friendlyError(err, 'Could not save that note. Try again.'))
    } finally {
      setNoteBusy(false)
    }
  }

  return (
    <section>
      <p>
        <Link to="/admin/support">← Support</Link>
      </p>
      <h1>Support ticket</h1>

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
          {message && <p className="status-banner">{message}</p>}
          {formError && <p className="error">{formError}</p>}

          <div className="card">
            <p>
              <StatusBadge
                label={ticketStatusLabel(data.ticket.status)}
                tone={ticketStatusTone(data.ticket.status)}
              />{' '}
              {ticketCategoryLabel(data.ticket.category)}
            </p>
            <h3>{data.ticket.subject}</h3>
            <dl className="kv">
              <div>
                <dt>Driver</dt>
                <dd>
                  <Link to={`/admin/drivers/${data.driverProfileId}`}>
                    {data.driver
                      ? `${data.driver.first_name ?? ''} ${data.driver.last_name ?? ''}`.trim() ||
                        data.driver.email
                      : 'Unknown driver'}
                  </Link>
                </dd>
              </div>
              <div>
                <dt>Opened</dt>
                <dd>{formatDateTime(data.ticket.created_at)}</dd>
              </div>
              <div>
                <dt>Last updated</dt>
                <dd>{formatDateTime(data.ticket.updated_at)}</dd>
              </div>
              <div>
                <dt>Assigned to</dt>
                <dd>{data.assigneeName ?? 'Unassigned'}</dd>
              </div>
            </dl>
            <p className="field-hint">
              A delivery-linked problem is recorded in the subject and
              messages — tickets have no delivery link in the database.
              Tickets carry no file attachments.
            </p>
          </div>

          <h2 className="section-title">Conversation</h2>
          {data.messages.length === 0 && (
            <p className="empty">No messages on this ticket yet.</p>
          )}
          <div className="thread">
            {data.messages.map((msg) => {
              const isAdmin = data.senderIsAdmin.get(msg.sender_id) ?? false
              const isOwn = msg.sender_id === userId
              return (
                <div
                  key={msg.id}
                  className={`msg ${isOwn ? 'own' : ''}`}
                >
                  <p>{msg.body}</p>
                  <span className="notif-time">
                    {isAdmin ? 'Support' : 'Driver'} •{' '}
                    {data.senderNames.get(msg.sender_id) ?? 'Unknown'} •{' '}
                    {formatDateTime(msg.created_at)}
                  </span>
                </div>
              )
            })}
          </div>

          {canManage ? (
            <form onSubmit={submitReply} className="inline-form">
              <label className="field">
                <span>Reply to the driver</span>
                <textarea
                  rows={3}
                  value={reply}
                  onChange={(e) => setReply(e.target.value)}
                  placeholder="Write your reply…"
                  disabled={replying}
                />
              </label>
              <PillButton
                type="submit"
                disabled={replying || !reply.trim()}
              >
                {replying ? 'Sending…' : 'Send reply'}
              </PillButton>
              <p className="field-hint">
                Your reply appears on the driver’s Support page.
              </p>
            </form>
          ) : (
            <p className="empty">
              Replying needs the support.manage permission. Ask a Super
              Admin to grant it to your role.
            </p>
          )}

          <h2 className="section-title">Status &amp; assignment</h2>
          {canManage ? (
            <>
              <div className="inline-form">
                <label className="field">
                  <span>Status</span>
                  <select
                    value={newStatus || data.ticket.status}
                    onChange={(e) =>
                      setNewStatus(e.target.value as TicketStatus)
                    }
                    disabled={statusBusy}
                  >
                    {TICKET_STATUSES.map((s) => (
                      <option key={s} value={s}>
                        {ticketStatusLabel(s)}
                      </option>
                    ))}
                  </select>
                </label>
                <PillButton
                  variant="outline-light"
                  disabled={
                    statusBusy ||
                    !newStatus ||
                    newStatus === data.ticket.status
                  }
                  onClick={() => void saveStatus()}
                >
                  {statusBusy ? 'Saving…' : 'Change status'}
                </PillButton>
              </div>
              <div className="inline-form">
                <label className="field">
                  <span>Assign to</span>
                  <select
                    value={assignee}
                    onChange={(e) => setAssignee(e.target.value)}
                    disabled={assignBusy}
                  >
                    <option value="">Unassigned</option>
                    {(admins ?? []).map((admin) => (
                      <option key={admin.role.user_id} value={admin.role.user_id}>
                        {admin.account
                          ? `${admin.account.first_name ?? ''} ${admin.account.last_name ?? ''}`.trim() ||
                            admin.account.email
                          : admin.role.user_id}{' '}
                        ({admin.role.role_name})
                      </option>
                    ))}
                  </select>
                </label>
                <PillButton
                  variant="outline-light"
                  disabled={
                    assignBusy ||
                    assignee === (data.ticket.assigned_to ?? '')
                  }
                  onClick={() => void saveAssignee()}
                >
                  {assignBusy ? 'Saving…' : 'Save assignment'}
                </PillButton>
              </div>
              <p className="field-hint">
                Assignment is to a staff member — an admin user. There
                is no separate staff list.
              </p>
            </>
          ) : (
            <p className="empty">
              Changing status and assignment need the support.manage
              permission.
            </p>
          )}

          <h2 className="section-title">Internal notes</h2>
          <p className="field-hint">
            Notes here are visible to admins only — the driver never
            sees them.
          </p>
          {!data.notesAvailable && (
            <p className="empty">
              Internal notes are not available yet — migration 0008
              (support_ticket_notes) has not been applied to the
              database. Notes are never written into the conversation
              above, so nothing the driver can see was used instead.
            </p>
          )}
          {data.notesAvailable && data.notes.length === 0 && (
            <p className="empty">No internal notes on this ticket yet.</p>
          )}
          {data.notesAvailable &&
            data.notes.map((n) => (
              <div className="card" key={n.id}>
                <p>{n.body}</p>
                <span className="notif-time">
                  {data.notesAuthorNames.get(n.author_id) ?? 'Unknown'} •{' '}
                  {formatDateTime(n.created_at)}
                </span>
              </div>
            ))}
          {canManage && data.notesAvailable && (
            <form onSubmit={submitNote} className="inline-form">
              <label className="field">
                <span>Add an internal note</span>
                <textarea
                  rows={3}
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="For the support team only — the driver never sees this."
                  disabled={noteBusy}
                />
              </label>
              <PillButton type="submit" disabled={noteBusy || !note.trim()}>
                {noteBusy ? 'Saving…' : 'Add note'}
              </PillButton>
            </form>
          )}
          {canManage && !data.notesAvailable && (
            <p className="empty">
              Adding notes needs migration 0008 to be applied first.
            </p>
          )}

          <h2 className="section-title">History</h2>
          {data.audit.length === 0 && (
            <p className="empty">
              No admin actions recorded on this ticket yet.
            </p>
          )}
          {data.audit.map((row) => (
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
