// Notifications (Stage 10) — targeted in-app notifications, admin
// side.
//
// Send a notification to individual approved drivers or to all
// approved drivers, optionally linked to an offer, and list what was
// sent with each recipient's read state exactly as the driver side
// records it (is_read / read_at). A sent notification can be
// withdrawn — drivers stop seeing it.
//
// IN-APP FIRST, EMAIL COPY SECOND. After the in-app rows are saved,
// a copy is sent by email (Mailjet — see docs/BACKEND.md, "Email
// notifications (Mailjet)"). The in-app notification is the source
// of truth: an email failure never fails the send and is never
// reported as sent. No text message is sent.
//
// Sending and withdrawing need the notifications.manage permission.
// That permission is UI / data-layer only: the database insert policy
// checks is_admin(), not the permission (see src/lib/offersData.ts
// and docs/BACKEND.md), so an admin without it never sees the
// controls here, but the permission is not enforced in the database.

import { useState, type FormEvent } from 'react'
import { useAdmin } from '../../hooks/useAdmin'
import { useLiveData } from '../../hooks/useLiveData'
import {
  listNotifications,
  listOffers,
  loadTargetableDrivers,
  sendNotification,
  withdrawNotification,
  type NotificationWithRecipient,
} from '../../lib/offersData'
import { displayName, type DriverListItem } from '../../lib/adminData'
import { emailResultNote } from '../../lib/emailNotifications'
import { formatDateTime, friendlyError, timeAgo } from '../../lib/format'
import Field from '../../components/Field'
import PillButton from '../../components/PillButton'
import DriverPicker from '../../components/DriverPicker'
import shoppingIcon from '../../assets/icon-shopping-delivery.svg'
import LoadingScreen from '../../components/LoadingScreen'

export default function Notifications() {
  const { hasPermission } = useAdmin()
  const canSend = hasPermission('notifications.manage')
  const [search, setSearch] = useState('')
  const [readFilter, setReadFilter] = useState('all')

  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [allApproved, setAllApproved] = useState(true)
  const [selected, setSelected] = useState<string[]>([])
  const [relatedOfferId, setRelatedOfferId] = useState('')
  const [busy, setBusy] = useState(false)
  const [formError, setFormError] = useState('')
  const [notice, setNotice] = useState('')

  const { data, loading, error, refresh } = useLiveData<
    NotificationWithRecipient[]
  >(
    () => listNotifications({ search, read: readFilter }),
    [search, readFilter],
    'Could not load notifications. Try again.',
  )
  const { data: drivers } = useLiveData<DriverListItem[]>(
    () => loadTargetableDrivers(),
    [],
    'Could not load drivers. Try again.',
  )
  const { data: offers } = useLiveData(
    () => listOffers(),
    [],
    'Could not load offers. Try again.',
  )

  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setFormError('')
    setNotice('')
    try {
      const result = await sendNotification({
        title,
        body,
        driverIds: selected,
        allApproved,
        relatedOfferId: relatedOfferId || null,
      })
      setNotice(
        `Sent to ${result.sent} driver${result.sent === 1 ? '' : 's'}. They will see it in the app.${emailResultNote(result.email)}`,
      )
      setTitle('')
      setBody('')
      setSelected([])
      setRelatedOfferId('')
      await refresh()
    } catch (err) {
      setFormError(
        friendlyError(err, 'Could not send this notification. Try again.'),
      )
    } finally {
      setBusy(false)
    }
  }

  async function withdraw(id: string) {
    setBusy(true)
    setFormError('')
    setNotice('')
    try {
      await withdrawNotification(id)
      setNotice('Notification withdrawn. Drivers can no longer see it.')
      await refresh()
    } catch (err) {
      setFormError(
        friendlyError(err, 'Could not withdraw that notification. Try again.'),
      )
    } finally {
      setBusy(false)
    }
  }

  if (loading) {
    return (
      <section>
        <h1>Notifications</h1>
        <p className="empty"><LoadingScreen size="sm" /></p>
      </section>
    )
  }

  if (error || !data) {
    return (
      <section>
        <h1>Notifications</h1>
        <p className="error">{error || 'Could not load notifications.'}</p>
        <button className="link" onClick={() => void refresh()}>
          Try again
        </button>
      </section>
    )
  }

  return (
    <section>
      <img src={shoppingIcon} alt="" width={72} height={72} />
      <h1>Notifications</h1>
      <p className="page-intro">
        Send in-app notifications to approved drivers. They appear in
        the driver&apos;s notifications list in the app, and a copy is
        also sent by email when email is set up.
      </p>

      {!canSend && (
        <p className="empty">
          Sending notifications needs the notifications.manage
          permission. You can view sent notifications here, but you
          cannot send or withdraw them — ask a Super Admin to grant it
          to your role.
        </p>
      )}

      {canSend && (
        <form className="card" onSubmit={submit}>
          <h3>Send a notification</h3>
          <Field
            label="Title"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Your next delivery window is open"
            required
          />
          <label className="field">
            <span>Message</span>
            <textarea
              value={body}
              onChange={(e) => setBody(e.target.value)}
              rows={3}
              placeholder="What drivers need to know."
            />
          </label>
          <label className="field">
            <span>Linked offer (optional)</span>
            <select
              value={relatedOfferId}
              onChange={(e) => setRelatedOfferId(e.target.value)}
            >
              <option value="">No linked offer</option>
              {(offers ?? []).map((item) => (
                <option key={item.offer.id} value={item.offer.id}>
                  {item.offer.title} ({item.offer.status})
                </option>
              ))}
            </select>
          </label>
          <DriverPicker
            drivers={drivers ?? []}
            selected={selected}
            allApproved={allApproved}
            onToggle={(id) =>
              setSelected((prev) =>
                prev.includes(id)
                  ? prev.filter((x) => x !== id)
                  : [...prev, id],
              )
            }
            onToggleAll={setAllApproved}
          />
          {formError && <p className="error">{formError}</p>}
          {notice && <p className="empty">{notice}</p>}
          <PillButton type="submit" disabled={busy}>
            {busy ? 'Sending…' : 'Send notification'}
          </PillButton>
        </form>
      )}

      <h2 className="section-title">Sent notifications</h2>
      <div className="search-row">
        <label className="field search-field">
          <span>Search by title, message, driver or offer</span>
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
        <label className="field">
          <span>Show</span>
          <select
            value={readFilter}
            onChange={(e) => setReadFilter(e.target.value)}
          >
            <option value="all">All</option>
            <option value="read">Read</option>
            <option value="unread">Unread</option>
          </select>
        </label>
      </div>

      {data.length === 0 && (
        <p className="empty">
          No notifications sent yet. Send the first one above.
        </p>
      )}
      {data.map((item) => (
        <article
          key={item.notification.id}
          className={`card notif ${item.notification.is_read ? '' : 'unread'}`}
        >
          <strong>{item.notification.title}</strong>
          {item.notification.body && <p>{item.notification.body}</p>}
          <span className="notif-time">
            To {displayName(item.recipient, 'Unknown')} —{' '}
            {item.recipient?.email ?? 'No email on file'} •{' '}
            {item.notification.is_read
              ? `Read ${item.notification.read_at ? timeAgo(item.notification.read_at) : ''}`
              : 'Unread'}{' '}
            • Sent {timeAgo(item.notification.created_at)}
            {item.offerTitle ? ` • About offer: ${item.offerTitle}` : ''}
          </span>
          {canSend && (
            <p>
              <button
                className="link"
                disabled={busy}
                onClick={() => void withdraw(item.notification.id)}
              >
                Withdraw
              </button>
            </p>
          )}
        </article>
      ))}
      {notice && <p className="empty">{notice}</p>}
      {formError && <p className="error">{formError}</p>}
    </section>
  )
}
