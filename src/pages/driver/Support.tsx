// Support (Stage 4) — tickets from support_tickets /
// support_messages. Drivers create their own tickets and reply on
// them (sender_id = their auth user id). Ticket status is managed by
// support staff, never from here.
//
// Note: the schema has no support-attachment storage, so tickets
// cannot carry file attachments yet — that needs a bucket/table in a
// later stage (see docs/BACKEND.md). Describe the problem in the
// message instead.

import { useState, type FormEvent } from 'react'
import PillButton from '../../components/PillButton'
import { useLiveData } from '../../hooks/useLiveData'
import {
  createSupportTicket,
  loadSupportTickets,
  sendSupportMessage,
} from '../../lib/driverData'
import { formatDateTime, friendlyError } from '../../lib/format'
import { useDriver } from '../../state/driver'
import LoadingScreen from '../../components/LoadingScreen'

const CATEGORIES = [
  { value: 'delivery', label: 'Delivery' },
  { value: 'payout', label: 'Payout' },
  { value: 'account', label: 'Account' },
  { value: 'documents', label: 'Documents' },
  { value: 'other', label: 'Other' },
] as const

const STATUS_LABEL: Record<string, string> = {
  open: 'Open',
  in_progress: 'In progress',
  waiting_on_driver: 'Waiting on you',
  resolved: 'Resolved',
  closed: 'Closed',
}

export default function Support() {
  const { userId, driverId, flash } = useDriver()
  const [subject, setSubject] = useState('')
  const [category, setCategory] = useState<string>('delivery')
  const [body, setBody] = useState('')
  const [creating, setCreating] = useState(false)
  const [openTicket, setOpenTicket] = useState<string | null>(null)
  const [reply, setReply] = useState('')
  const [replying, setReplying] = useState(false)

  const { data, loading, error, refresh } = useLiveData(
    async () => {
      if (!driverId) throw new Error('You need to sign in.')
      return loadSupportTickets(driverId)
    },
    [driverId],
    'Could not load your support tickets. Try again.',
  )

  async function submitTicket(e: FormEvent) {
    e.preventDefault()
    if (!driverId || !userId) return
    if (!subject.trim() || !body.trim()) return
    setCreating(true)
    try {
      await createSupportTicket(driverId, userId, {
        subject: subject.trim(),
        category,
        body: body.trim(),
      })
      setSubject('')
      setBody('')
      setCategory('delivery')
      flash('Ticket created — support will reply here.')
      await refresh()
    } catch (err) {
      flash(friendlyError(err, 'Could not create the ticket. Try again.'))
    } finally {
      setCreating(false)
    }
  }

  async function submitReply(e: FormEvent, ticketId: string) {
    e.preventDefault()
    if (!userId || !reply.trim()) return
    setReplying(true)
    try {
      await sendSupportMessage(ticketId, userId, reply.trim())
      setReply('')
      await refresh()
    } catch (err) {
      flash(friendlyError(err, 'Could not send your reply. Try again.'))
    } finally {
      setReplying(false)
    }
  }

  return (
    <section>
      <h2 className="section-title">Support</h2>
      <p className="page-intro">
        Need help with a delivery, a payout, or your account? Open a
        ticket and our support team will reply here.
      </p>

      <form onSubmit={submitTicket} className="card onboarding-form">
        <h3>New ticket</h3>
        <label className="field">
          <span>Subject*</span>
          <input
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
            placeholder="What do you need help with?"
          />
        </label>
        <label className="field">
          <span>Category</span>
          <select
            value={category}
            onChange={(e) => setCategory(e.target.value)}
          >
            {CATEGORIES.map((c) => (
              <option key={c.value} value={c.value}>
                {c.label}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Describe the problem*</span>
          <textarea
            rows={4}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            placeholder="Give as much detail as you can — delivery reference, date, what happened…"
          />
        </label>
        <PillButton
          type="submit"
          disabled={creating || !subject.trim() || !body.trim()}
        >
          {creating ? 'Sending…' : 'Open ticket'}
        </PillButton>
      </form>

      <h2 className="section-title">Your tickets</h2>
      {loading && <p className="empty"><LoadingScreen size="sm" /></p>}
      {error && (
        <p className="error">
          {error}{' '}
          <button className="link" onClick={() => void refresh()}>
            Try again
          </button>
        </p>
      )}
      {data?.map(({ ticket, messages }) => {
        const isOpen = openTicket === ticket.id
        return (
          <article className="card" key={ticket.id}>
            <div className="offer-top">
              <span>
                {STATUS_LABEL[ticket.status] ?? ticket.status} •{' '}
                {ticket.category ?? 'General'}
              </span>
              <span>{formatDateTime(ticket.updated_at)}</span>
            </div>
            <h3>{ticket.subject}</h3>
            <p className="offer-meta">
              Opened {formatDateTime(ticket.created_at)} •{' '}
              {messages.length} message{messages.length === 1 ? '' : 's'}
            </p>
            <div className="offer-actions">
              <PillButton
                variant="ghost"
                onClick={() => setOpenTicket(isOpen ? null : ticket.id)}
              >
                {isOpen ? 'Hide conversation' : 'View conversation'}
              </PillButton>
            </div>
            {isOpen && (
              <>
                <div className="divider" />
                <div className="thread">
                  {messages.map((msg) => (
                    <div
                      key={msg.id}
                      className={`msg ${msg.sender_id === userId ? 'own' : ''}`}
                    >
                      <p>{msg.body}</p>
                      <span className="notif-time">
                        {msg.sender_id === userId ? 'You' : 'Support'} •{' '}
                        {formatDateTime(msg.created_at)}
                      </span>
                    </div>
                  ))}
                  {messages.length === 0 && (
                    <p className="empty">No messages yet.</p>
                  )}
                </div>
                <form
                  onSubmit={(e) => void submitReply(e, ticket.id)}
                  className="inline-form"
                >
                  <label className="field">
                    <span>Reply</span>
                    <textarea
                      rows={3}
                      value={reply}
                      onChange={(e) => setReply(e.target.value)}
                      placeholder="Write your reply…"
                    />
                  </label>
                  <PillButton
                    type="submit"
                    disabled={replying || !reply.trim()}
                  >
                    {replying ? 'Sending…' : 'Send reply'}
                  </PillButton>
                </form>
              </>
            )}
          </article>
        )
      })}
      {data && data.length === 0 && !loading && (
        <p className="empty">
          No tickets yet — your support history will appear here.
        </p>
      )}
    </section>
  )
}
