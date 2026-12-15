// Delivery Management (Stage 6) — live list of deliveries with
// search by reference / address / contact name, filter by status,
// priority and created date, newest first. Each row links to the
// delivery detail page. Creating a delivery needs the
// deliveries.manage permission; the button is only shown to admins
// who have it.

import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useAdmin } from '../../hooks/useAdmin'
import { useLiveData } from '../../hooks/useLiveData'
import {
  listDeliveries,
  type DeliveryListItem,
} from '../../lib/deliveryData'
import { deliveryStatusLabel } from '../../lib/adminData'
import { formatDate, money } from '../../lib/format'
import { DeliveryStatusBadge } from '../../components/StatusBadge'
import type { DeliveryStatus } from '../../lib/database.types'
import LoadingScreen from '../../components/LoadingScreen'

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

const PRIORITY_LABELS: Record<string, string> = {
  standard: 'Standard',
  express: 'Express',
  urgent: 'Urgent',
}

export default function Deliveries() {
  const { hasPermission } = useAdmin()
  const canManage = hasPermission('deliveries.manage')

  const [search, setSearch] = useState('')
  const [status, setStatus] = useState('all')
  const [priority, setPriority] = useState('all')
  const [date, setDate] = useState('')

  const { data, loading, error, refresh } = useLiveData<DeliveryListItem[]>(
    () => listDeliveries({ search, status, priority, date }),
    [search, status, priority, date],
    'Could not load deliveries. Try again.',
  )

  const filtered = search !== '' || status !== 'all' || priority !== 'all' || date !== ''

  // Status counts for the deliveries currently shown, computed from
  // the loaded page.
  const statusCounts = new Map<string, number>()
  for (const item of data ?? []) {
    statusCounts.set(
      item.delivery.status,
      (statusCounts.get(item.delivery.status) ?? 0) + 1,
    )
  }
  const countsLine = ALL_STATUSES.filter((s) => statusCounts.has(s))
    .map((s) => `${deliveryStatusLabel(s)} (${statusCounts.get(s)})`)
    .join(' · ')

  return (
    <section>
      <h1>Delivery Management</h1>
      <p>
        Create and manage delivery jobs, review their status, and see
        completed deliveries.
      </p>

      {canManage ? (
        <p>
          <Link className="btn btn-inline" to="/admin/deliveries/new">
            New delivery
          </Link>
        </p>
      ) : (
        <p className="empty">
          Creating deliveries needs the deliveries.manage permission. Ask
          a Super Admin to grant it to your role.
        </p>
      )}

      <div className="search-row">
        <label className="field search-field">
          <span>Search deliveries</span>
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Reference, address or name"
          />
        </label>
        <label className="field">
          <span>Status</span>
          <select value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="all">All statuses</option>
            {ALL_STATUSES.map((s) => (
              <option key={s} value={s}>
                {deliveryStatusLabel(s)}
              </option>
            ))}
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
        <label className="field">
          <span>Created date</span>
          <input
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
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

      {!loading && !error && data && data.length === 0 && (
        <p className="empty">
          {filtered
            ? 'No deliveries match this search.'
            : 'No deliveries yet — create the first delivery to start the dispatch queue.'}
        </p>
      )}

      {!loading && !error && data && data.length > 0 && (
        <>
          {countsLine && <p className="offer-meta">{countsLine}</p>}
          <div className="table-scroll">
          <table className="admin-table">
            <thead>
              <tr>
                <th>Reference</th>
                <th>Pickup</th>
                <th>Destination</th>
                <th>Priority</th>
                <th className="num">Fee</th>
                <th className="num">Driver pay</th>
                <th>Status</th>
                <th>Created</th>
              </tr>
            </thead>
            <tbody>
              {data.map((item) => {
                const d = item.delivery
                return (
                  <tr key={d.id}>
                    <td className="nowrap">
                      <Link to={`/admin/deliveries/${d.id}`}>
                        {d.reference_number}
                      </Link>
                      {item.itemCount > 0 && (
                        <span className="admin-sub">
                          {item.itemCount}{' '}
                          {item.itemCount === 1 ? 'item' : 'items'}
                        </span>
                      )}
                    </td>
                    <td>
                      {d.pickup_address}
                      {d.pickup_contact_name && (
                        <span className="admin-sub">
                          {d.pickup_contact_name}
                        </span>
                      )}
                    </td>
                    <td>
                      {d.destination_address}
                      {d.destination_contact_name && (
                        <span className="admin-sub">
                          {d.destination_contact_name}
                        </span>
                      )}
                    </td>
                    <td>{PRIORITY_LABELS[d.priority] ?? d.priority}</td>
                    <td className="num">{money(d.delivery_fee)}</td>
                    <td className="num">{money(d.driver_compensation)}</td>
                    <td>
                      <DeliveryStatusBadge status={d.status} />
                    </td>
                    <td className="nowrap">{formatDate(d.created_at)}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          </div>
        </>
      )}
    </section>
  )
}
