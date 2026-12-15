// Earnings & Payouts (Stage 9, reworked to the per-delivery payout
// model) — the financial system.
//
// Four tabs: Earnings, Adjustments, Payouts, and Record earnings.
// Summary cards at the top come from live driver balances. Lists
// stay visible to any admin; each write form is hidden with a plain
// note when the admin lacks its permission.
//
// Payouts are PER DELIVERY: a payout is created only by approving a
// delivered delivery from its proof-review page (TrackingDetail),
// with the amount taken from that delivery's recorded earnings. It
// starts under review; a Super Admin approves it (→ processing) and
// marks it paid out. There is no new-payout form here and no payout
// is ever created from a driver's available balance.
//
// No real money moves anywhere on this page: payouts here are
// records only — no money is sent from this page. A payout provider
// integration is a later step. Each driver's bank / payment details
// (entered at onboarding) are shown on the payout detail page as the
// bank name plus the last 4 digits of the account number only.

import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useAdmin } from '../../hooks/useAdmin'
import { useLiveData } from '../../hooks/useLiveData'
import {
  addAdjustment,
  downloadCsv,
  earningTypeLabel,
  fromCents,
  listAdjustments,
  listEarnings,
  listEarningsForDriver,
  listPayouts,
  listUnrecordedDeliveries,
  loadDriverBalances,
  parseMoneyInput,
  recordDeliveryEarnings,
  type AdjustmentWithDriver,
  type DriverBalance,
  type EarningWithDriver,
  type PayoutWithDriver,
  type UnrecordedDelivery,
} from '../../lib/financeData'
import { formatDate, formatDateTime, friendlyError, money } from '../../lib/format'
import { StatusBadge } from '../../components/StatusBadge'
import Field from '../../components/Field'
import PillButton from '../../components/PillButton'
import LoadingScreen from '../../components/LoadingScreen'

type TabKey = 'earnings' | 'adjustments' | 'payouts' | 'record'

const TABS: Array<{ key: TabKey; label: string }> = [
  { key: 'earnings', label: 'Earnings' },
  { key: 'adjustments', label: 'Adjustments' },
  { key: 'payouts', label: 'Payouts' },
  { key: 'record', label: 'Record earnings' },
]

function payoutTone(
  displayStatus: string,
): 'approved' | 'rejected' | 'pending' | 'neutral' {
  if (['Paid out', 'Refunded', 'Reversed'].includes(displayStatus)) return 'approved'
  if (displayStatus === 'Under review' || displayStatus === 'Processing') return 'pending'
  return 'neutral'
}

/** Blank or "0" means no amount; anything else must parse. */
function parseOptionalMoney(raw: string): number | null {
  const trimmed = raw.trim()
  if (!trimmed) return 0
  if (/^0+(\.0{1,2})?$/.test(trimmed)) return 0
  return parseMoneyInput(trimmed)
}

function csvName(base: string, from: string, to: string): string {
  if (from || to) return `${base}-${from || 'start'}-to-${to || 'end'}.csv`
  return `${base}.csv`
}

// --------------------------------------------------------- earnings tab ---

function EarningsTab() {
  const [search, setSearch] = useState('')
  const [type, setType] = useState('all')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')

  const { data, loading, error, refresh } = useLiveData<EarningWithDriver[]>(
    () => listEarnings({ search, type, from, to }),
    [search, type, from, to],
    'Could not load earnings. Try again.',
  )
  const items = data ?? []
  const filtered = search || type !== 'all' || from || to

  function exportCsv() {
    downloadCsv(
      csvName('earnings', from, to),
      ['Date', 'Driver', 'Delivery', 'Type', 'Description', 'Amount', 'Status'],
      items.map((item) => [
        formatDateTime(item.earning.created_at),
        item.driverName,
        item.deliveryReference ?? '',
        earningTypeLabel(item.earning.earning_type),
        item.earning.description ?? '',
        item.earning.amount.toFixed(2),
        item.earning.payout_id ? 'In payout' : 'Available',
      ]),
    )
  }

  return (
    <section>
      <div className="search-row">
        <label className="field search-field">
          <span>Search by driver, delivery or description</span>
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Driver, delivery or description"
          />
        </label>
        <label className="field">
          <span>Type</span>
          <select value={type} onChange={(e) => setType(e.target.value)}>
            <option value="all">All types</option>
            <option value="delivery">Delivery pay</option>
            <option value="tip">Tip</option>
            <option value="bonus">Bonus</option>
            <option value="incentive">Incentive</option>
            <option value="adjustment">Adjustment</option>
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

      <div className="offer-actions">
        <PillButton
          variant="outline-light"
          className="btn-inline"
          disabled={loading || items.length === 0}
          onClick={exportCsv}
        >
          Export CSV
        </PillButton>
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
          {filtered
            ? 'No earnings match this search.'
            : 'No earnings recorded yet — record delivery pay from the "Record earnings" tab once a delivery is delivered.'}
        </p>
      )}

      {!loading && !error && items.length > 0 && (
        <>
          <p className="field-hint">
            Showing the {items.length} most recent earnings
            {filtered ? ' matching these filters' : ''}.
          </p>
          <div className="table-scroll">
          <table className="admin-table">
            <thead>
              <tr>
                <th>Date</th>
                <th>Driver</th>
                <th>Delivery</th>
                <th>Type</th>
                <th>Description</th>
                <th className="num">Amount</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.earning.id}>
                  <td className="nowrap">{formatDateTime(item.earning.created_at)}</td>
                  <td>{item.driverName}</td>
                  <td>
                    {item.deliveryReference && item.earning.delivery_id ? (
                      <Link
                        to={`/admin/deliveries/${item.earning.delivery_id}`}
                      >
                        {item.deliveryReference}
                      </Link>
                    ) : (
                      '—'
                    )}
                  </td>
                  <td>{earningTypeLabel(item.earning.earning_type)}</td>
                  <td>{item.earning.description ?? '—'}</td>
                  <td className="num">{money(item.earning.amount)}</td>
                  <td>
                    {item.earning.payout_id ? 'In payout' : 'Available'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        </>
      )}
    </section>
  )
}

// ------------------------------------------------------ adjustments tab ---

function AdjustmentForm({
  balances,
  onDone,
}: {
  balances: DriverBalance[]
  onDone: () => void
}) {
  const [driverId, setDriverId] = useState('')
  const [earningId, setEarningId] = useState('')
  const [amount, setAmount] = useState('')
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [formError, setFormError] = useState('')

  const { data: driverEarnings } = useLiveData<EarningWithDriver[]>(
    () => (driverId ? listEarningsForDriver(driverId) : Promise.resolve([])),
    [driverId],
    'Could not load this driver’s earnings. Try again.',
  )

  async function submit() {
    const cents = parseMoneyInput(amount)
    if (cents === null) {
      setFormError(
        'Enter a valid amount, for example 12.50 — a leading minus makes it a deduction.',
      )
      return
    }
    if (!driverId) {
      setFormError('Choose a driver.')
      return
    }
    if (!reason.trim()) {
      setFormError('A reason is required for an adjustment.')
      return
    }
    setBusy(true)
    setFormError('')
    setMessage('')
    try {
      await addAdjustment({
        driverId,
        earningId: earningId || null,
        amountCents: cents,
        reason,
      })
      setMessage(
        `Adjustment of ${money(fromCents(cents))} recorded. Earnings rows are append-only — an adjustment cannot be edited or deleted afterwards.`,
      )
      setAmount('')
      setReason('')
      setEarningId('')
      onDone()
    } catch (err) {
      setFormError(
        friendlyError(err, 'Could not save that adjustment. Try again.'),
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="card">
      <h2 className="section-title">Add adjustment</h2>
      {message && <p className="status-banner">{message}</p>}
      {formError && <p className="error">{formError}</p>}
      <label className="field">
        <span>Driver</span>
        <select
          value={driverId}
          onChange={(e) => {
            setDriverId(e.target.value)
            setEarningId('')
          }}
          disabled={busy}
        >
          <option value="">Choose a driver</option>
          {balances.map((b) => (
            <option key={b.driverId} value={b.driverId}>
              {b.driverName} — available {money(fromCents(b.availableCents))}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        <span>Linked earning (optional)</span>
        <select
          value={earningId}
          onChange={(e) => setEarningId(e.target.value)}
          disabled={busy || !driverId}
        >
          <option value="">No linked earning</option>
          {(driverEarnings ?? []).map((item) => (
            <option key={item.earning.id} value={item.earning.id}>
              {formatDate(item.earning.created_at)} —{' '}
              {earningTypeLabel(item.earning.earning_type)} —{' '}
              {money(item.earning.amount)}
              {item.deliveryReference ? ` — ${item.deliveryReference}` : ''}
            </option>
          ))}
        </select>
      </label>
      <Field
        label="Amount — a leading minus makes it a deduction (for example -5.00)"
        value={amount}
        onChange={(e) => setAmount(e.target.value)}
        placeholder="12.50"
        inputMode="decimal"
        disabled={busy}
      />
      <Field
        label="Reason (required)"
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        placeholder="Why is this adjustment being made?"
        disabled={busy}
      />
      <p className="field-hint">
        A deduction can never take a driver’s available balance below
        $0.00 — it will be refused if it would. Adjustments are
        append-only: they cannot be edited or deleted.
      </p>
      <div className="offer-actions">
        <PillButton disabled={busy || !driverId} onClick={() => void submit()}>
          Save adjustment
        </PillButton>
      </div>
    </div>
  )
}

function AdjustmentsTab({ balances }: { balances: DriverBalance[] }) {
  const { hasPermission } = useAdmin()
  const canAdjust = hasPermission('earnings.adjust')
  const [search, setSearch] = useState('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')

  const { data, loading, error, refresh } = useLiveData<AdjustmentWithDriver[]>(
    () => listAdjustments({ search, from, to }),
    [search, from, to],
    'Could not load adjustments. Try again.',
  )
  const items = data ?? []
  const filtered = search || from || to

  return (
    <section>
      {!canAdjust && (
        <p className="empty">
          Adding adjustments needs the earnings.adjust permission. You can
          view the adjustments below, but the form is not available to
          you. Ask a Super Admin to grant it to your role.
        </p>
      )}
      {canAdjust && (
        <AdjustmentForm balances={balances} onDone={() => void refresh()} />
      )}

      <div className="search-row">
        <label className="field search-field">
          <span>Search by driver, reason or who recorded it</span>
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Driver, reason or recorder"
          />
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

      {!loading && !error && items.length === 0 && (
        <p className="empty">
          {filtered
            ? 'No adjustments match this search.'
            : 'No adjustments recorded yet.'}
        </p>
      )}

      {!loading && !error && items.length > 0 && (
        <div className="table-scroll">
        <table className="admin-table">
          <thead>
            <tr>
              <th>Date</th>
              <th>Driver</th>
              <th>Linked earning</th>
              <th className="num">Amount</th>
              <th>Reason</th>
              <th>Recorded by</th>
            </tr>
          </thead>
          <tbody>
            {items.map((item) => (
              <tr key={item.adjustment.id}>
                <td className="nowrap">{formatDateTime(item.adjustment.created_at)}</td>
                <td>{item.driverName}</td>
                <td>
                  {item.adjustment.earning_id
                    ? 'Linked to an earning'
                    : '—'}
                </td>
                <td className="num">
                  {item.adjustment.amount < 0 ? '−' : '+'}
                  {money(Math.abs(item.adjustment.amount))}
                </td>
                <td>{item.adjustment.reason}</td>
                <td>{item.createdByName ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>
      )}
    </section>
  )
}

// ---------------------------------------------------------- payouts tab ---

function PayoutsTab() {
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState('all')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')

  const { data, loading, error, refresh } = useLiveData<PayoutWithDriver[]>(
    () => listPayouts({ search, status, from, to }),
    [search, status, from, to],
    'Could not load payouts. Try again.',
  )
  const items = data ?? []
  const filtered = search || status !== 'all' || from || to

  function exportCsv() {
    downloadCsv(
      csvName('payouts', from, to),
      ['Date', 'Driver', 'Delivery', 'Amount', 'Status', 'Refunded', 'Reversed'],
      items.map((item) => [
        formatDateTime(item.payout.created_at),
        item.driverName,
        item.deliveryReference ?? '',
        item.payout.amount.toFixed(2),
        item.displayStatus,
        (item.refundedCents / 100).toFixed(2),
        (item.reversedCents / 100).toFixed(2),
      ]),
    )
  }

  return (
    <section>
      <p className="field-hint">
        Payouts are per delivery: approving a delivered delivery from
        its proof-review page creates its payout, starting under
        review. A Super Admin approves it and marks it paid out from
        the payout detail page. There is no payout from a driver's
        available balance — payouts are never created from here.
      </p>

      <div className="search-row">
        <label className="field search-field">
          <span>Search by driver or delivery</span>
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Driver name or delivery reference"
          />
        </label>
        <label className="field">
          <span>Status</span>
          <select value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="all">All statuses</option>
            <option value="under_review">Under review</option>
            <option value="processing">Processing</option>
            <option value="paid_out">Paid out</option>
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

      <div className="offer-actions">
        <PillButton
          variant="outline-light"
          className="btn-inline"
          disabled={loading || items.length === 0}
          onClick={exportCsv}
        >
          Export CSV
        </PillButton>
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
          {filtered
            ? 'No payouts match this search.'
            : 'No payouts created yet — approve a delivered delivery from its proof-review page to create its payout.'}
        </p>
      )}

      {!loading && !error && items.length > 0 && (
        <div className="table-scroll">
        <table className="admin-table">
          <thead>
            <tr>
              <th>Date</th>
              <th>Driver</th>
              <th>Delivery</th>
              <th className="num">Amount</th>
              <th>Status</th>
              <th>Processed by</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {items.map((item) => (
              <tr key={item.payout.id}>
                <td className="nowrap">{formatDateTime(item.payout.created_at)}</td>
                <td>
                  <Link to={`/admin/earnings/payouts/${item.payout.id}`}>
                    {item.driverName}
                  </Link>
                </td>
                <td>
                  {item.deliveryReference && item.deliveryId ? (
                    <Link to={`/admin/deliveries/${item.deliveryId}`}>
                      {item.deliveryReference}
                    </Link>
                  ) : (
                    'No delivery linked — contact support'
                  )}
                </td>
                <td className="num">{money(item.payout.amount)}</td>
                <td>
                  <StatusBadge
                    label={item.displayStatus}
                    tone={payoutTone(item.displayStatus)}
                  />
                </td>
                <td>
                  {item.processedByName ?? '—'}
                  {item.payout.processed_at && (
                    <span className="admin-sub">
                      {formatDateTime(item.payout.processed_at)}
                    </span>
                  )}
                </td>
                <td>
                  <Link
                    to={`/admin/earnings/payouts/${item.payout.id}`}
                    className="btn btn-inline btn-ghost"
                  >
                    View payout
                  </Link>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>
      )}
      <p className="field-hint">
        Under review, processing and paid out payouts all count against
        what a driver has available. A refund or reversal on a paid
        out payout adds that money back to the driver’s available
        balance.
      </p>
    </section>
  )
}

// ---------------------------------------------------- record earnings tab -

function RecordCard({
  item,
  canManage,
  onDone,
}: {
  item: UnrecordedDelivery
  canManage: boolean
  onDone: () => void
}) {
  const [tip, setTip] = useState('')
  const [incentive, setIncentive] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [formError, setFormError] = useState('')

  const canRecord = Boolean(item.driverId && item.assignmentId)

  async function submit() {
    if (!item.driverId || !item.assignmentId) return
    const tipCents = parseOptionalMoney(tip)
    const incentiveCents = parseOptionalMoney(incentive)
    if (tipCents === null) {
      setFormError('Enter a valid tip amount, or leave it blank.')
      return
    }
    if (incentiveCents === null) {
      setFormError('Enter a valid incentive amount, or leave it blank.')
      return
    }
    setBusy(true)
    setFormError('')
    setMessage('')
    try {
      await recordDeliveryEarnings({
        deliveryId: item.delivery.id,
        assignmentId: item.assignmentId,
        driverId: item.driverId,
        tipCents,
        incentiveCents,
      })
      setMessage(
        `Earnings recorded for delivery ${item.delivery.reference_number}: delivery pay ${money(item.delivery.driver_compensation)}${tipCents > 0 ? `, tip ${money(fromCents(tipCents))}` : ''}${incentiveCents > 0 ? `, incentive ${money(fromCents(incentiveCents))}` : ''}.`,
      )
      onDone()
    } catch (err) {
      setFormError(
        friendlyError(err, 'Could not record those earnings. Try again.'),
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="card">
      <p>
        <Link to={`/admin/deliveries/${item.delivery.id}`}>
          {item.delivery.reference_number}
        </Link>{' '}
        • Delivered {formatDateTime(item.delivery.created_at)}
      </p>
      <p className="offer-meta">
        {item.delivery.pickup_address} → {item.delivery.destination_address}
      </p>
      <p className="offer-meta">
        Driver: {item.driverName ?? 'No driver accepted this delivery'}
      </p>
      <p className="offer-meta">
        Delivery pay (from the delivery):{' '}
        {money(item.delivery.driver_compensation)}
      </p>
      {message && <p className="status-banner">{message}</p>}
      {formError && <p className="error">{formError}</p>}
      {!canRecord && canManage && (
        <p className="empty">
          Earnings cannot be recorded for this delivery — no driver
          accepted it, so there is no one to pay.
        </p>
      )}
      {!canManage && (
        <p className="empty">
          Recording earnings needs the earnings.manage permission, so
          the form is not shown here.
        </p>
      )}
      {canRecord && canManage && (
        <>
          <Field
            label="Tip (optional)"
            value={tip}
            onChange={(e) => setTip(e.target.value)}
            placeholder="0.00"
            inputMode="decimal"
            disabled={busy}
          />
          <Field
            label="Incentive (optional)"
            value={incentive}
            onChange={(e) => setIncentive(e.target.value)}
            placeholder="0.00"
            inputMode="decimal"
            disabled={busy}
          />
          <p className="field-hint">
            The delivery pay is taken from the delivery itself and
            cannot be changed here. Tip and incentive are added as
            separate rows when they are more than $0.00.
          </p>
          <div className="offer-actions">
            <PillButton disabled={busy} onClick={() => void submit()}>
              Record earnings
            </PillButton>
          </div>
        </>
      )}
    </div>
  )
}

function RecordTab() {
  const { hasPermission } = useAdmin()
  const canManage = hasPermission('earnings.manage')

  const { data, loading, error, refresh } = useLiveData<UnrecordedDelivery[]>(
    () => listUnrecordedDeliveries(),
    [],
    'Could not load delivered deliveries. Try again.',
  )
  const items = data ?? []

  return (
    <section>
      {!canManage && (
        <p className="empty">
          Recording earnings needs the earnings.manage permission. You
          can view the delivered deliveries below, but the record forms
          are not available to you. Ask a Super Admin to grant it to
          your role.
        </p>
      )}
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
          No delivered deliveries are waiting for earnings — every
          delivered delivery already has its earnings recorded.
        </p>
      )}

      {!loading &&
        !error &&
        items.map((item) => (
          <RecordCard
            key={item.delivery.id}
            item={item}
            canManage={canManage}
            onDone={() => void refresh()}
          />
        ))}
    </section>
  )
}

// ------------------------------------------------------------------ page ---

export default function Earnings() {
  const [tab, setTab] = useState<TabKey>('earnings')

  const { data, loading, error, refresh } = useLiveData<DriverBalance[]>(
    () => loadDriverBalances(),
    [],
    'Could not load driver balances. Try again.',
  )
  const balances = data ?? []
  const totalEarnings = balances.reduce((s, b) => s + b.earningsTotalCents, 0)
  const totalAdjustments = balances.reduce(
    (s, b) => s + b.adjustmentsTotalCents,
    0,
  )
  const totalCommitted = balances.reduce((s, b) => s + b.committedCents, 0)
  const totalAvailable = balances.reduce((s, b) => s + b.availableCents, 0)

  return (
    <section>
      <h1>Earnings &amp; Payouts</h1>
      <p>
        Driver earnings, adjustments and payouts, from the live tables.
        Payouts here are records for now — no money is sent from this
        page. A payout provider integration is a later step.
      </p>

      {loading && <p className="empty"><LoadingScreen size="sm" /></p>}
      {!loading && error && (
        <>
          <p className="error">{error}</p>
          <button className="link" onClick={() => void refresh()}>
            Try again
          </button>
        </>
      )}

      {!loading && !error && (
        <div className="admin-grid">
          <div className="card">
            <p className="summary-value">{money(fromCents(totalEarnings))}</p>
            <p className="summary-label">Total earnings (all time)</p>
          </div>
          <div className="card">
            <p className="summary-value">
              {money(fromCents(totalAdjustments))}
            </p>
            <p className="summary-label">Total adjustments</p>
          </div>
          <div className="card">
            <p className="summary-value">{money(fromCents(totalCommitted))}</p>
            <p className="summary-label">Committed in payouts</p>
          </div>
          <div className="card">
            <p className="summary-value">{money(fromCents(totalAvailable))}</p>
            <p className="summary-label">Total available across drivers</p>
          </div>
        </div>
      )}

      <div className="tab-row" role="tablist" aria-label="Earnings sections">
        {TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={tab === t.key}
            className={`tab-btn${tab === t.key ? ' active' : ''}`}
            onClick={() => setTab(t.key)}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'earnings' && <EarningsTab />}
      {tab === 'adjustments' && <AdjustmentsTab balances={balances} />}
      {tab === 'payouts' && <PayoutsTab />}
      {tab === 'record' && <RecordTab />}

      <p className="field-hint">
        Available balance for a driver = all earnings + all adjustments
        − payouts that are under review, processing or paid out +
        refunds and reversals on those payouts. Payouts are per
        delivery — approving a delivered delivery creates its payout
        under review, and a Super Admin approves it and marks it paid
        out.
      </p>
    </section>
  )
}
