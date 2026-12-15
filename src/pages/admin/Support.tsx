// Support (Stage 11) — admin list of driver support tickets.
//
// Tickets are the exact rows the driver side writes
// (src/lib/driverData.ts): subject, category, ticket_status, and a
// message thread in support_messages. A delivery-linked problem is
// recorded in the subject/body — there is no delivery link on the
// ticket. Reading tickets needs no permission (any admin may read
// them); replying, changing status and assigning need
// support.manage, which is enforced in the data layer.

import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { useAdmin } from '../../hooks/useAdmin'
import { useLiveData } from '../../hooks/useLiveData'
import {
  listAdminTickets,
  ticketCategoryLabel,
  ticketStatusLabel,
  ticketStatusTone,
  TICKET_STATUSES,
  type AdminTicketItem,
} from '../../lib/supportData'
import {
  listContactMessages,
  markContactMessageRead,
  markContactMessageResolved,
} from '../../lib/contactData'
import type { ContactMessageRow } from '../../lib/database.types'
import { isMissingTableError } from '../../lib/driverProfile'
import { formatDateTime, friendlyError } from '../../lib/format'
import { StatusBadge } from '../../components/StatusBadge'
import Field from '../../components/Field'
import LoadingScreen from '../../components/LoadingScreen'

export default function Support() {
  const { hasPermission } = useAdmin()
  const canManage = hasPermission('support.manage')
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState('all')

  const { data, loading, error, refresh } = useLiveData<AdminTicketItem[]>(
    () => listAdminTickets({ search, status }),
    [search, status],
    'Could not load support tickets. Try again.',
  )

  const items = data ?? []
  const openCount = items.filter((i) => i.ticket.status === 'open').length
  const inProgressCount = items.filter(
    (i) => i.ticket.status === 'in_progress',
  ).length

  return (
    <section>
      <h1>Support</h1>
      <p className="page-intro">
        Answer driver support requests. Open a ticket to read the full
        conversation, reply to the driver, change its status, or assign
        it to a member of the support team.
      </p>

      {!canManage && (
        <p className="empty">
          You can read tickets here, but replying, changing a ticket’s
          status and assigning tickets need the support.manage
          permission. Ask a Super Admin to grant it to your role.
        </p>
      )}

      <div className="stat-row">
        <div className="stat">
          <strong>{items.length}</strong>
          <span>Tickets shown</span>
        </div>
        <div className="stat">
          <strong>{openCount}</strong>
          <span>Open</span>
        </div>
        <div className="stat">
          <strong>{inProgressCount}</strong>
          <span>In progress</span>
        </div>
      </div>

      <div className="inline-form">
        <Field
          label="Search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Subject, driver name or email…"
        />
        <label className="field">
          <span>Status</span>
          <select value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="all">All statuses</option>
            {TICKET_STATUSES.map((s) => (
              <option key={s} value={s}>
                {ticketStatusLabel(s)}
              </option>
            ))}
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
          {search || status !== 'all'
            ? 'No tickets match that search.'
            : 'No support tickets yet — when a driver opens a ticket it will appear here.'}
        </p>
      )}

      {!loading && !error && items.length > 0 && (
        <div className="table-scroll">
        <table className="admin-table">
          <thead>
            <tr>
              <th>Subject</th>
              <th>Driver</th>
              <th>Category</th>
              <th>Status</th>
              <th>Assigned to</th>
              <th>Messages</th>
              <th>Updated</th>
            </tr>
          </thead>
          <tbody>
            {items.map((item) => (
              <tr key={item.ticket.id}>
                <td>
                  <Link to={`/admin/support/${item.ticket.id}`}>
                    {item.ticket.subject}
                  </Link>
                </td>
                <td>
                  <Link to={`/admin/drivers/${item.driverProfileId}`}>
                    {item.driverName}
                  </Link>
                  {item.driverEmail && (
                    <>
                      <br />
                      <span className="offer-meta">
                        {item.driverEmail}
                      </span>
                    </>
                  )}
                </td>
                <td>{ticketCategoryLabel(item.ticket.category)}</td>
                <td>
                  <StatusBadge
                    label={ticketStatusLabel(item.ticket.status)}
                    tone={ticketStatusTone(item.ticket.status)}
                  />
                </td>
                <td>{item.assigneeName ?? 'Unassigned'}</td>
                <td>{item.messageCount}</td>
                <td className="nowrap">
                  {formatDateTime(
                    item.lastMessageAt ?? item.ticket.updated_at,
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>
      )}

      <ContactMessages canManage={canManage} />
    </section>
  )
}

// ------------------------------------------------------- contact messages --

// Contact messages (Stage 12 fix, F1) — messages sent through the
// public Contact form, newest first. Triage needs support.manage
// (checked in the data layer). Until migration 0009 is applied the
// contact_messages table does not exist: the section then says so
// plainly instead of crashing or pretending the inbox is empty.

function ContactMessages({ canManage }: { canManage: boolean }) {
  const [busyId, setBusyId] = useState<string | null>(null)
  const [actionError, setActionError] = useState('')
  // Local load state (not useLiveData): the missing-table case is
  // told apart from a real failure by the raw error, and useLiveData
  // replaces raw errors with a fallback message before the page can
  // see them.
  const [messages, setMessages] = useState<ContactMessageRow[] | null>(
    null,
  )
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<unknown>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setLoadError(null)
    try {
      setMessages(await listContactMessages())
    } catch (err) {
      setMessages(null)
      setLoadError(err)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  async function runAction(
    work: () => Promise<unknown>,
    failureFallback: string,
  ) {
    setActionError('')
    try {
      await work()
      await load()
    } catch (err) {
      setActionError(friendlyError(err, failureFallback))
    }
  }

  return (
    <>
      <h2 className="section-title">Contact messages</h2>
      <p className="page-intro">
        Messages sent through the public Contact form. Mark a message
        read once you have seen it, and resolved once you have dealt
        with it.
      </p>
      {!canManage && (
        <p className="empty">
          Reading and triaging contact messages needs the
          support.manage permission. Ask a Super Admin to grant it to
          your role.
        </p>
      )}
      {actionError && <p className="error">{actionError}</p>}
      {loading && <p className="empty"><LoadingScreen size="sm" /></p>}
      {!loading && loadError !== null && (
        <>
          {isMissingTableError(loadError) ? (
            <p className="empty">
              Contact messages are not set up yet — the contact inbox
              has not been applied. Messages sent through the Contact
              form will appear here once it is.
            </p>
          ) : (
            <>
              <p className="error">
                {friendlyError(
                  loadError,
                  'Could not load contact messages. Try again.',
                )}
              </p>
              <button className="link" onClick={() => void load()}>
                Try again
              </button>
            </>
          )}
        </>
      )}
      {!loading && loadError === null && messages && messages.length === 0 && (
        <p className="empty">
          No contact messages yet — messages sent through the Contact
          form will appear here.
        </p>
      )}
      {!loading && loadError === null && messages && messages.length > 0 && (
        <div className="table-scroll">
          <table className="admin-table">
            <thead>
              <tr>
                <th>From</th>
                <th>Message</th>
                <th>Received</th>
                <th>Status</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {messages.map((message) => (
                <tr key={message.id}>
                  <td>
                    {message.name}
                    <span className="admin-sub">{message.email}</span>
                  </td>
                  <td>{message.message}</td>
                  <td>{formatDateTime(message.created_at)}</td>
                  <td>
                    {message.resolved_at
                      ? 'Resolved'
                      : message.is_read
                        ? 'Read'
                        : 'Unread'}
                  </td>
                  <td>
                    <div className="offer-actions">
                      {!message.is_read && (
                        <button
                          type="button"
                          className="btn btn-ghost btn-inline"
                          disabled={!canManage || busyId === message.id}
                          onClick={() => {
                            setBusyId(message.id)
                            void runAction(
                              () => markContactMessageRead(message.id),
                              'Could not mark that message read. Try again.',
                            ).finally(() => setBusyId(null))
                          }}
                        >
                          Mark read
                        </button>
                      )}
                      {!message.resolved_at && (
                        <button
                          type="button"
                          className="btn btn-ghost btn-inline"
                          disabled={!canManage || busyId === message.id}
                          onClick={() => {
                            setBusyId(message.id)
                            void runAction(
                              () => markContactMessageResolved(message.id),
                              'Could not mark that message resolved. Try again.',
                            ).finally(() => setBusyId(null))
                          }}
                        >
                          Mark resolved
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  )
}
