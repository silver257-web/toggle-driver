// Notifications (Stage 4) — in-app notifications from the
// notifications table. Drivers may only mark their own notifications
// read (is_read / read_at); title and body are never edited here.
//
// Structure: NotificationsView is the props-driven presentational
// view (no data hooks — the preview harness renders it with mock
// data); the default export loads the live data and wires the
// actions. Restyled 2026-12-09 from the real app's Notifications
// page (files/toggle-app-reference/21-notifications-page.jpg): blue
// header band with a back arrow + "Notifications", white list rows
// with a bold title, grey timestamp, grey body. English only, per
// Ann's standing rule — the reference's Spanish half is not shown.

import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useLiveData } from '../../hooks/useLiveData'
import {
  loadNotifications,
  markAllNotificationsRead,
  markNotificationRead,
} from '../../lib/driverData'
import type { NotificationRow } from '../../lib/database.types'
import { friendlyError, timeAgo } from '../../lib/format'
import { useDriver } from '../../state/driver'
import LoadingScreen from '../../components/LoadingScreen'

/** The blue header band, shared by the loading / error / loaded
 *  states so the page always looks the same. */
function NotifHead() {
  return (
    <div className="portal-notif-head">
      <Link to="/driver" className="portal-notif-back" aria-label="Back to Home">
        ‹
      </Link>
      <h2>Notifications</h2>
    </div>
  )
}

export interface NotificationsViewProps {
  /** In-app notifications, newest first. */
  notifications: NotificationRow[]
  busy: boolean
  onMarkOne: (id: string) => void
  onMarkAll: () => void
}

export function NotificationsView({
  notifications,
  busy,
  onMarkOne,
  onMarkAll,
}: NotificationsViewProps) {
  return (
    <section className="portal-notif">
      <NotifHead />
      {notifications.length > 0 && (
        <div className="portal-notif-actions">
          <button
            type="button"
            className="link"
            disabled={busy}
            onClick={onMarkAll}
          >
            Mark all as read
          </button>
        </div>
      )}
      {notifications.map((n) => (
        <article
          key={n.id}
          className={`portal-notif-row${n.is_read ? ' is-read' : ''}`}
        >
          <strong className="portal-notif-title">{n.title}</strong>
          <span className="portal-notif-time">{timeAgo(n.created_at)}</span>
          {n.body && <p className="portal-notif-body">{n.body}</p>}
          {!n.is_read && (
            <button
              type="button"
              className="link portal-notif-mark"
              disabled={busy}
              onClick={() => onMarkOne(n.id)}
            >
              Mark as read
            </button>
          )}
        </article>
      ))}
      {notifications.length === 0 && (
        <p className="empty">
          No notifications yet — updates about assignments, offers and
          payouts will appear here.
        </p>
      )}
    </section>
  )
}

export default function Notifications() {
  const { userId, flash, refreshUnreadCount } = useDriver()
  const [busy, setBusy] = useState(false)

  const { data, loading, error, refresh } = useLiveData(
    async () => {
      if (!userId) throw new Error('You need to sign in.')
      return loadNotifications(userId)
    },
    [userId],
    'Could not load your notifications. Try again.',
  )

  async function markOne(id: string) {
    setBusy(true)
    try {
      await markNotificationRead(id)
      refreshUnreadCount()
      await refresh()
    } catch (err) {
      flash(friendlyError(err, 'Could not mark that as read. Try again.'))
    } finally {
      setBusy(false)
    }
  }

  async function markAll() {
    if (!userId) return
    setBusy(true)
    try {
      await markAllNotificationsRead(userId)
      refreshUnreadCount()
      await refresh()
    } catch (err) {
      flash(
        friendlyError(err, 'Could not mark all as read. Try again.'),
      )
    } finally {
      setBusy(false)
    }
  }

  if (loading) {
    return (
      <section className="portal-notif">
        <NotifHead />
        <p className="empty">
          <LoadingScreen size="sm" />
        </p>
      </section>
    )
  }

  if (error || !data) {
    return (
      <section className="portal-notif">
        <NotifHead />
        <p className="error">
          {error || 'Could not load your notifications.'}
        </p>
        <button className="link" onClick={() => void refresh()}>
          Try again
        </button>
      </section>
    )
  }

  return (
    <NotificationsView
      notifications={data}
      busy={busy}
      onMarkOne={(id) => void markOne(id)}
      onMarkAll={() => void markAll()}
    />
  )
}
