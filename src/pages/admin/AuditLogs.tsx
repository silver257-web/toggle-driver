// Audit Logs (Stage 5) — read-only table of audit_logs, newest first.
// Filters: text search (action / target / reason / actor), filter by
// action type, date-from / date-to. Shows the first 100 matching rows.

import { useState } from 'react'
import { useLiveData } from '../../hooks/useLiveData'
import {
  auditValueText,
  loadAuditActionNames,
  loadAuditLogs,
  type AuditLogWithActor,
} from '../../lib/adminData'
import { formatDateTime } from '../../lib/format'
import LoadingScreen from '../../components/LoadingScreen'

export default function AuditLogs() {
  const [search, setSearch] = useState('')
  const [action, setAction] = useState('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')

  const { data, loading, error, refresh } = useLiveData<{
    rows: AuditLogWithActor[]
    actions: string[]
  }>(
    async () => {
      const [rows, actions] = await Promise.all([
        loadAuditLogs({
          search: search || undefined,
          action: action || undefined,
          from: from || undefined,
          to: to || undefined,
        }),
        loadAuditActionNames(),
      ])
      return { rows, actions }
    },
    [search, action, from, to],
    'Could not load audit logs. Try again.',
  )

  return (
    <section>
      <h1>Audit Logs</h1>
      <p>
        A full audit log of admin actions across the platform. Audit rows
        are append-only — they cannot be edited or deleted.
      </p>

      <div className="search-row">
        <label className="field search-field">
          <span>Search action, target, reason or actor</span>
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search"
          />
        </label>
        <label className="field">
          <span>Action</span>
          <select value={action} onChange={(e) => setAction(e.target.value)}>
            <option value="">All actions</option>
            {(data?.actions ?? []).map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>From</span>
          <input
            type="date"
            value={from}
            onChange={(e) => setFrom(e.target.value)}
          />
        </label>
        <label className="field">
          <span>To</span>
          <input
            type="date"
            value={to}
            onChange={(e) => setTo(e.target.value)}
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

      {!loading && !error && data && data.rows.length === 0 && (
        <p className="empty">
          No audit rows yet — admin actions will appear here once they are
          recorded.
        </p>
      )}

      {!loading && !error && data && data.rows.length > 0 && (
        <>
          <div className="table-scroll">
          <table className="admin-table">
            <thead>
              <tr>
                <th>Time</th>
                <th>Actor</th>
                <th>Action</th>
                <th>Target</th>
                <th>Change</th>
                <th>Reason</th>
              </tr>
            </thead>
            <tbody>
              {data.rows.map((row) => (
                <tr key={row.log.id}>
                  <td>{formatDateTime(row.log.created_at)}</td>
                  <td>
                    {row.actorName}
                    {row.actorEmail ? (
                      <span className="admin-sub">{row.actorEmail}</span>
                    ) : null}
                  </td>
                  <td>{row.log.action}</td>
                  <td>
                    {row.log.target_type ?? '—'}
                    {row.log.target_id ? (
                      <span className="admin-sub">
                        {row.log.target_id.slice(0, 8)}…
                      </span>
                    ) : null}
                  </td>
                  <td>
                    {auditValueText(row.log.previous_value)} →{' '}
                    {auditValueText(row.log.new_value)}
                  </td>
                  <td>{row.log.reason ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
          <p className="field-hint">
            Showing the first 100 matching rows, newest first.
          </p>
        </>
      )}
    </section>
  )
}
