// Delivery history (Stage 4) — past deliveries from live tables.
// A delivery counts as past when its assignment is completed, or when
// the latest delivery_event is delivered or failed. Search and filter
// run over the loaded rows.

import { useMemo, useState } from 'react'
import { HouseArt } from '../../components/FlatArt'
import { useLiveData } from '../../hooks/useLiveData'
import { loadAssignments } from '../../lib/driverData'
import { formatDateTime, money } from '../../lib/format'
import { useDriver } from '../../state/driver'
import LoadingScreen from '../../components/LoadingScreen'

type HistoryFilter = 'all' | 'delivered' | 'failed' | 'completed' | 'cancelled'

function outcomeOf(item: {
  assignment: { status: string }
  delivery: { status: string } | null
  latestEvent: { status_after: string | null } | null
}): HistoryFilter | null {
  // Stage 12 fix (F7): a cancelled delivery belongs in history.
  // The delivery row carries status 'cancelled' (and, once migration
  // 0014 is applied, the assignment is cancelled too). Either signal
  // counts — before 0014 the assignment can still read 'accepted'
  // while the delivery is already cancelled (live test DLV-20261202-
  // 32ZA), so the delivery status is checked first.
  if (
    item.delivery?.status === 'cancelled' ||
    item.assignment.status === 'cancelled'
  )
    return 'cancelled'
  if (item.latestEvent?.status_after === 'delivered') return 'delivered'
  if (item.latestEvent?.status_after === 'failed') return 'failed'
  if (item.assignment.status === 'completed') return 'completed'
  return null
}

export default function History() {
  const { driverId } = useDriver()
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<HistoryFilter>('all')

  const { data, loading, error, refresh } = useLiveData(
    async () => {
      if (!driverId) throw new Error('You need to sign in.')
      return loadAssignments(driverId)
    },
    [driverId],
    'Could not load your delivery history. Try again.',
  )

  const past = useMemo(() => {
    if (!data) return []
    return data
      .map((item) => ({ item, outcome: outcomeOf(item) }))
      .filter((row) => row.outcome !== null)
      .filter((row) => filter === 'all' || row.outcome === filter)
      .filter((row) => {
        const q = query.trim().toLowerCase()
        if (!q) return true
        const d = row.item.delivery
        return (
          (d?.reference_number ?? '').toLowerCase().includes(q) ||
          (d?.pickup_address ?? '').toLowerCase().includes(q) ||
          (d?.destination_address ?? '').toLowerCase().includes(q)
        )
      })
  }, [data, filter, query])

  if (loading) {
    return (
      <section>
        <h2 className="section-title">Delivery history</h2>
        <p className="empty"><LoadingScreen size="sm" /></p>
      </section>
    )
  }

  if (error || !data) {
    return (
      <section>
        <h2 className="section-title">Delivery history</h2>
        <p className="error">{error || 'Could not load your history.'}</p>
        <button className="link" onClick={() => void refresh()}>
          Try again
        </button>
      </section>
    )
  }

  return (
    <section>
      <h2 className="section-title">Delivery history</h2>
      <div className="search-row">
        <label className="field search-field">
          <span>Search</span>
          <input
            type="search"
            placeholder="Reference, pickup or destination…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <label className="field search-field">
          <span>Show</span>
          <select
            value={filter}
            onChange={(e) => setFilter(e.target.value as HistoryFilter)}
          >
            <option value="all">All past deliveries</option>
            <option value="delivered">Delivered</option>
            <option value="failed">Failed</option>
            <option value="completed">Completed</option>
            <option value="cancelled">Cancelled</option>
          </select>
        </label>
      </div>

      {past.map(({ item, outcome }) => (
        <article className="card trip-done" key={item.assignment.id}>
          <div className="offer-top">
            <span>
              Delivery{' '}
              {item.delivery?.reference_number ?? 'details unavailable'} •{' '}
              {item.latestEvent
                ? formatDateTime(item.latestEvent.created_at)
                : formatDateTime(item.assignment.assigned_at)}
            </span>
            <strong>
              {item.delivery
                ? money(item.delivery.driver_compensation)
                : '—'}
            </strong>
          </div>
          <p className="offer-store">
            {item.delivery?.destination_address ?? '—'}
          </p>
          <p className="offer-meta">
            From {item.delivery?.pickup_address ?? '—'}
          </p>
          <p className="offer-meta">
            {outcome === 'delivered' && 'Delivered'}
            {outcome === 'failed' && 'Failed'}
            {outcome === 'completed' && 'Completed'}
            {outcome === 'cancelled' && 'Cancelled'}
            {item.delivery
              ? ` • ${item.items.length} item${item.items.length === 1 ? '' : 's'}`
              : ''}
          </p>
        </article>
      ))}
      {past.length === 0 && (
        <div className="empty-state">
          {data.length === 0 && <HouseArt />}
          <p>
            {data.length === 0
              ? 'No deliveries yet — completed deliveries will appear here once dispatch assigns one and you finish it.'
              : 'Nothing matches that search or filter.'}
          </p>
        </div>
      )}
    </section>
  )
}
