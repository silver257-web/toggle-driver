// Payout detail — one per-delivery payout with its transaction
// ledger and its actions.
//
// The ledger is the payout_transactions record, oldest first.
// Actions are two-step confirms (see Dispatch.tsx). Approving and
// marking paid out need payouts.approve (Super Admin only); refunds
// and reversals need payouts.process. No real money moves here: a
// payout marked paid out is a record that the money was sent — the
// sending itself happens outside this page.
//
// A payout that cannot be paid is marked failed and RETURNS to
// under review with the failure reason stored — there is no failed
// payout state. Only the three states (under review, processing,
// paid out) exist.
//
// The delivery this payout pays for is shown from its linked
// earnings rows, and the driver's bank details as the bank name plus
// the last 4 digits of the account number only — the full account
// number and the routing number are never shown.

import { useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { useAdmin } from '../../hooks/useAdmin'
import { useLiveData } from '../../hooks/useLiveData'
import {
  approvePayout,
  fromCents,
  loadPayoutDetail,
  markPayoutFailed,
  markPayoutPaidOut,
  parseMoneyInput,
  refundPayout,
  reversePayout,
  type PayoutDetail as PayoutDetailData,
} from '../../lib/financeData'
import { formatDateTime, friendlyError, money } from '../../lib/format'
import { maskAccountNumber } from '../../lib/driverProfile'
import { StatusBadge } from '../../components/StatusBadge'
import Field from '../../components/Field'
import PillButton from '../../components/PillButton'
import LoadingScreen from '../../components/LoadingScreen'
import {
  explorerTxUrl,
  isValidStellarAddress,
  savedStellarAddress,
  sendStellarPayout,
  type StellarAssetCode,
} from '../../lib/stellar'

const TRANSACTION_LABELS: Record<string, string> = {
  created: 'Created',
  paid: 'Paid out',
  failed: 'Failed',
  refunded: 'Refunded',
  reversed: 'Reversed',
}

function transactionLabel(type: string): string {
  return TRANSACTION_LABELS[type] ?? type
}

function payoutTone(
  displayStatus: string,
): 'approved' | 'rejected' | 'pending' | 'neutral' {
  if (['Paid out', 'Refunded', 'Reversed'].includes(displayStatus)) return 'approved'
  if (displayStatus === 'Under review' || displayStatus === 'Processing') return 'pending'
  return 'neutral'
}

type ActionKey = 'approve' | 'paidOut' | 'failed' | 'refund' | 'reverse'

const ACTION_LABELS: Record<ActionKey, string> = {
  approve: 'Approve payout',
  paidOut: 'Mark paid out',
  failed: 'Mark failed',
  refund: 'Record refund',
  reverse: 'Record reversal',
}

export default function PayoutDetail() {
  const { id } = useParams<{ id: string }>()
  const payoutId = id ?? ''
  const { hasPermission } = useAdmin()
  const canApprove = hasPermission('payouts.approve')
  const canProcess = hasPermission('payouts.process')

  const [action, setAction] = useState<ActionKey | null>(null)
  const [reason, setReason] = useState('')
  const [refundAmount, setRefundAmount] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [formError, setFormError] = useState('')
  const [stellarAddress, setStellarAddress] = useState(savedStellarAddress())
  const [stellarAsset, setStellarAsset] = useState<StellarAssetCode>('USDC')
  const [stellarBusy, setStellarBusy] = useState(false)

  const { data, loading, error, refresh } = useLiveData<PayoutDetailData>(
    () => loadPayoutDetail(id ?? ''),
    [id],
    'Could not load this payout. Try again.',
  )

  if (!id) {
    return (
      <section>
        <h1>Payout</h1>
        <p className="error">No payout was selected.</p>
        <Link to="/admin/earnings">Back to Earnings &amp; Payouts</Link>
      </section>
    )
  }

  function startAction(next: ActionKey) {
    setAction(next)
    setReason('')
    setRefundAmount('')
    setFormError('')
    setMessage('')
  }

  async function runAction() {
    if (!action || !data) return
    if (
      (action === 'failed' || action === 'refund' || action === 'reverse') &&
      !reason.trim()
    ) {
      setFormError('A reason is required for this action.')
      return
    }
    let refundCents = 0
    if (action === 'refund') {
      const parsed = parseMoneyInput(refundAmount)
      if (parsed === null || parsed <= 0) {
        setFormError('Enter a refund amount greater than $0.00.')
        return
      }
      refundCents = parsed
    }
    setBusy(true)
    setFormError('')
    setMessage('')
    try {
      switch (action) {
        case 'approve':
          await approvePayout(payoutId)
          setMessage('Payout approved — it is now processing.')
          break
        case 'paidOut':
          await markPayoutPaidOut(payoutId)
          setMessage('Payout marked paid out.')
          break
        case 'failed':
          await markPayoutFailed(payoutId, reason)
          setMessage(
            'Payout marked failed and returned to under review with the reason recorded. It can be approved again once the problem is fixed.',
          )
          break
        case 'refund':
          await refundPayout(payoutId, refundCents, reason)
          setMessage(
            `Refund of ${money(fromCents(refundCents))} recorded. That amount is added back to the driver’s available balance.`,
          )
          break
        case 'reverse':
          await reversePayout(payoutId, reason)
          setMessage(
            'Reversal recorded for the remaining amount. That amount is added back to the driver’s available balance.',
          )
          break
      }
      setAction(null)
      await refresh()
    } catch (err) {
      setFormError(
        friendlyError(err, 'Could not save that change. Try again.'),
      )
      await refresh()
    } finally {
      setBusy(false)
    }
  }

  return (
    <section>
      <p>
        <Link to="/admin/earnings">← Earnings &amp; Payouts</Link>
      </p>
      <h1>Payout</h1>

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

          <div className="card kv-panel">
            <p>
              <strong>{money(data.payout.amount)}</strong>{' '}
              <StatusBadge
                label={data.displayStatus}
                tone={payoutTone(data.displayStatus)}
              />
            </p>
            <dl className="kv">
              <div>
                <dt>Driver</dt>
                <dd>{data.driverName}</dd>
              </div>
              <div>
                <dt>Delivery</dt>
                <dd>
                  {data.deliveryReference && data.deliveryId ? (
                    <Link to={`/admin/deliveries/${data.deliveryId}`}>
                      {data.deliveryReference}
                    </Link>
                  ) : (
                    'No delivery linked — contact support'
                  )}
                </dd>
              </div>
              <div>
                <dt>Paid to</dt>
                <dd>
                  {data.bankName && data.accountLast4
                    ? `${data.bankName} ${maskAccountNumber(data.accountLast4)}`
                    : 'No payment details on file yet — the driver adds them from their Profile.'}
                </dd>
              </div>
              <div>
                <dt>Driver’s available balance now</dt>
                <dd>{money(fromCents(data.availableCents))}</dd>
              </div>
              <div>
                <dt>Created</dt>
                <dd>{formatDateTime(data.payout.created_at)}</dd>
              </div>
              <div>
                <dt>Processed by</dt>
                <dd>{data.processedByName ?? '—'}</dd>
              </div>
              <div>
                <dt>Processed at</dt>
                <dd>{formatDateTime(data.payout.processed_at)}</dd>
              </div>
              {data.payout.failure_reason && (
                <div>
                  <dt>Failure reason</dt>
                  <dd>{data.payout.failure_reason}</dd>
                </div>
              )}
              {(data.refundedCents > 0 || data.reversedCents > 0) && (
                <>
                  <div>
                    <dt>Refunded</dt>
                    <dd>{money(fromCents(data.refundedCents))}</dd>
                  </div>
                  <div>
                    <dt>Reversed</dt>
                    <dd>{money(fromCents(data.reversedCents))}</dd>
                  </div>
                </>
              )}
            </dl>
            <p className="field-hint">
              Only the bank name and the last 4 digits of the account
              number are shown here — the full account number and the
              routing number are never displayed. Payouts can be sent on Stellar below; bank payouts remain records.
            </p>
          </div>

          <h2 className="section-title">Ledger</h2>
          {data.transactions.length === 0 && (
            <p className="empty">No ledger entries yet.</p>
          )}
          {data.transactions.length > 0 && (
            <table className="admin-table">
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Type</th>
                  <th>Amount</th>
                  <th>Reference</th>
                </tr>
              </thead>
              <tbody>
                {data.transactions.map((tx) => (
                  <tr key={tx.id}>
                    <td>{formatDateTime(tx.created_at)}</td>
                    <td>{transactionLabel(tx.transaction_type)}</td>
                    <td>{money(tx.amount)}</td>
                    <td>
                    {tx.reference?.startsWith('stellar:testnet:') ? (
                      <a
                        href={explorerTxUrl(tx.reference.split(':').pop() ?? '')}
                        target="_blank"
                        rel="noreferrer"
                      >
                        Stellar tx ↗
                      </a>
                    ) : (
                      (tx.reference ?? '—')
                    )}
                  </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}


          <h2 className="section-title">Pay with Stellar</h2>
          <div className="card">
            <p className="field-hint">
              Send this payout in XLM or USDC on Stellar testnet from
              your Freighter wallet. The transaction hash is recorded
              on the ledger and linked to the explorer. Payout must be
              Processing (approved) first.
            </p>
            <Field
              label="Driver Stellar address"
              value={stellarAddress}
              onChange={(e) => setStellarAddress(e.target.value)}
              placeholder="G..."
            />
            <label className="field-hint" style={{ display: 'block', margin: '8px 0' }}>
              Asset:{' '}
              <select
                value={stellarAsset}
                onChange={(e) => setStellarAsset(e.target.value as StellarAssetCode)}
              >
                <option value="USDC">USDC</option>
                <option value="XLM">XLM</option>
              </select>{' '}
              Amount: {data.payout.amount} {stellarAsset} (testnet)
            </label>
            <PillButton
              disabled={
                stellarBusy ||
                data.payout.status !== 'processing' ||
                !isValidStellarAddress(stellarAddress)
              }
              onClick={() => {
                void (async () => {
                  setStellarBusy(true)
                  setFormError('')
                  setMessage('')
                  try {
                    const result = await sendStellarPayout({
                      destination: stellarAddress,
                      amount: data.payout.amount,
                      asset: stellarAsset,
                    })
                    await markPayoutPaidOut(payoutId, {
                      hash: result.hash,
                      asset: result.asset,
                      destination: result.to,
                    })
                    setMessage(
                      `Paid ${result.amount} ${result.asset} on Stellar testnet. Tx ${result.hash}`,
                    )
                    await refresh()
                  } catch (err) {
                    setFormError(
                      friendlyError(err, 'Stellar payment failed. Check Freighter is on Testnet and funded.'),
                    )
                  } finally {
                    setStellarBusy(false)
                  }
                })()
              }}
            >
              {stellarBusy ? 'Sending…' : 'Pay driver with Stellar'}
            </PillButton>
            {data.payout.status !== 'processing' && (
              <p className="field-hint">Approve the payout first (Under review → Processing).</p>
            )}
          </div>

          <h2 className="section-title">Actions</h2>
          {!canApprove && !canProcess && (
            <p className="empty">
              Payout actions need the payouts.approve or payouts.process
              permission. You can view this payout, but the actions are
              not available to you. Ask a Super Admin to grant them to
              your role.
            </p>
          )}
          {canApprove && !canProcess && (
            <p className="empty">
              You can approve payouts and mark them paid out. Refunds
              and reversals need the payouts.process permission, which
              your role does not have.
            </p>
          )}
          {!canApprove && canProcess && (
            <p className="empty">
              Approving a payout and marking it paid out needs the
              payouts.approve permission (Super Admin only). You can
              record refunds and reversals on paid out payouts below.
            </p>
          )}
          {(canApprove || canProcess) && !action && (
            <div className="offer-actions">
              {canApprove && data.payout.status === 'under_review' && (
                <PillButton
                  variant="outline-light"
                  onClick={() => startAction('approve')}
                >
                  Approve payout
                </PillButton>
              )}
              {canApprove && data.payout.status === 'processing' && (
                <>
                  <PillButton onClick={() => startAction('paidOut')}>
                    Mark paid out
                  </PillButton>
                  <PillButton
                    variant="outline-light"
                    onClick={() => startAction('failed')}
                  >
                    Mark failed
                  </PillButton>
                </>
              )}
              {canProcess && data.payout.status === 'paid_out' && (
                <>
                  <PillButton
                    variant="outline-light"
                    onClick={() => startAction('refund')}
                  >
                    Record refund
                  </PillButton>
                  <PillButton
                    variant="outline-light"
                    onClick={() => startAction('reverse')}
                  >
                    Record reversal
                  </PillButton>
                </>
              )}
              {data.payout.status === 'under_review' && !canApprove && (
                <p className="empty">
                  This payout is under review — a Super Admin approves
                  it.
                </p>
              )}
              {data.payout.status === 'processing' && !canApprove && (
                <p className="empty">
                  This payout is processing — a Super Admin marks it
                  paid out.
                </p>
              )}
            </div>
          )}

          {(canApprove || canProcess) && action && (
            <div className="card">
              <p>
                <strong>{ACTION_LABELS[action]}</strong> — payout of{' '}
                {money(data.payout.amount)} for {data.driverName}?
              </p>
              {action === 'refund' && (
                <>
                  <Field
                    label="Refund amount"
                    value={refundAmount}
                    onChange={(e) => setRefundAmount(e.target.value)}
                    placeholder="10.00"
                    inputMode="decimal"
                    disabled={busy}
                  />
                  <p className="field-hint">
                    At most{' '}
                    {money(
                      fromCents(
                        Math.round(data.payout.amount * 100) -
                          data.refundedCents -
                          data.reversedCents,
                      ),
                    )}{' '}
                    is left to refund on this payout.
                  </p>
                </>
              )}
              {action === 'reverse' && (
                <p className="field-hint">
                  A reversal returns the whole remaining amount —{' '}
                  {money(
                    fromCents(
                      Math.round(data.payout.amount * 100) -
                        data.refundedCents -
                        data.reversedCents,
                    ),
                  )}{' '}
                  — to the driver’s available balance.
                </p>
              )}
              {(action === 'failed' ||
                action === 'refund' ||
                action === 'reverse') && (
                <Field
                  label="Reason (required)"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder={
                    action === 'failed'
                      ? 'Why could this payout not be paid?'
                      : action === 'refund'
                        ? 'Why is this money being refunded?'
                        : 'Why is this payout being reversed?'
                  }
                  disabled={busy}
                />
              )}
              {action === 'failed' && (
                <p className="field-hint">
                  Marking a payout failed returns it to under review —
                  there is no failed payout state. The failure reason
                  is stored on the payout, and a 'failed' ledger entry
                  is written. It can be approved again once the
                  problem is fixed.
                </p>
              )}
              {action === 'paidOut' && (
                <p className="field-hint">
                  Marking a payout paid out records that the money was
                  sent to {data.bankName ?? 'the driver’s bank account'}
                  {data.accountLast4
                    ? ` ${maskAccountNumber(data.accountLast4)}`
                    : ''}. No money is sent from this page.
                </p>
              )}
              {action === 'approve' && (
                <p className="field-hint">
                  Approving moves this payout from under review to
                  processing. A Super Admin then marks it paid out
                  once the money has been sent.
                </p>
              )}
              <div className="offer-actions">
                <PillButton disabled={busy} onClick={() => void runAction()}>
                  Confirm {ACTION_LABELS[action].toLowerCase()}
                </PillButton>
                <button
                  type="button"
                  className="btn btn-ghost btn-inline"
                  disabled={busy}
                  onClick={() => setAction(null)}
                >
                  Back
                </button>
              </div>
            </div>
          )}
        </>
      )}
    </section>
  )
}
