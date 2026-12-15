// Payouts section — shown inside the Earnings page, below the
// earnings content. The driver portal has one "Earnings" tab only
// (the old standalone Payouts page was merged here 2026-12-05).
//
// READ-ONLY from payouts and payout_transactions. There is no
// driver write policy on either table, and this section never
// attempts one.
//
// Payouts are PER DELIVERY: approving a delivered delivery creates
// its payout, which starts under review; a Super Admin approves it
// (→ processing) and marks it paid out once the money has been
// sent. A payout that cannot be paid returns to under review with
// the reason recorded — there are only the three states (under
// review, processing, paid out).
//
// Each payout shows the delivery it pays for (resolved through its
// linked earnings rows), its amount, its ledger, and its progress
// on the step tracker. The driver's bank / payment details are
// entered at onboarding and changed from the Profile page — they
// are shown there as the bank name plus the last 4 digits of the
// account number only.

import { Link } from 'react-router-dom'
import PayoutStepper from './PayoutStepper'
import { formatDateTime, money } from '../lib/format'
import type { PayoutWithTransactions } from '../lib/driverData'

function PayoutCard({ item }: { item: PayoutWithTransactions }) {
  const { payout, transactions } = item
  return (
    <article className="card trip-done">
      <div className="offer-top">
        <span>
          {/* The DISPLAY status, derived from the ledger — a fully
              refunded + reversed payout shows Reversed, not Paid
              out, and a failed-then-paid payout shows Paid out.
              The stored status is never shown here. */}
          {item.displayStatus} • {formatDateTime(payout.created_at)}
        </span>
        <strong>{money(payout.amount)}</strong>
      </div>
      <PayoutStepper displayStatus={item.displayStatus} />
      <p className="offer-meta">
        Delivery:{' '}
        {item.deliveryReference ?? 'No delivery linked — contact support'}
      </p>
      {payout.failure_reason && (
        <p className="offer-meta">Reason: {payout.failure_reason}</p>
      )}
      {transactions.length > 0 && (
        <dl className="ledger">
          {transactions.map((tx) => (
            <div key={tx.id}>
              <dt>
                {tx.transaction_type}
                {tx.reference ? ` • ${tx.reference}` : ''}
              </dt>
              <dd>{money(tx.amount)}</dd>
            </div>
          ))}
        </dl>
      )}
    </article>
  )
}

export default function PayoutsSection({
  payouts,
}: {
  payouts: PayoutWithTransactions[]
}) {
  return (
    <>
      <h2 className="section-title" id="payouts">
        Payouts
      </h2>
      <p className="page-intro">
        Payouts are per delivery: each delivered delivery you complete
        is approved by the operations team, which creates its payout.
        A payout is under review, then processing once approved, then
        paid out once the money has been sent to your bank account.
      </p>
      {payouts.length === 0 && (
        <p className="empty">
          No payouts yet — paid out deliveries will appear here once
          the operations team approves and pays your first delivery.
        </p>
      )}
      {payouts.map((item) => (
        <PayoutCard key={item.payout.id} item={item} />
      ))}
      <p className="fine-print">
        Your payment details (where your payouts are sent) are on your{' '}
        <Link to="/driver/profile">Profile</Link> — bank name plus the
        last 4 digits of your account number are shown there.
      </p>
    </>
  )
}
