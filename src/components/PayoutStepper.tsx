// PayoutStepper — the payout's progress as a horizontal step
// tracker, like the Walmart Toggle app's order-status bar: a line
// with a dot per stage, completed stages filled blue, the current
// stage a blue ring, upcoming stages grey, the stage name under
// each dot.
//
// The three stages match the payout states: Under review →
// Processing → Paid out. The display status comes from the ledger
// (displayPayoutStatus), so a payout that was paid out and then
// fully refunded + reversed reports 'Reversed' — that is NOT a
// forward step, so it gets a plain notice instead of a stepper
// that would lie about where the money is.

const STAGES = ['Under review', 'Processing', 'Paid out'] as const

const STAGE_INDEX: Record<string, number> = {
  'Under review': 0,
  Processing: 1,
  'Paid out': 2,
}

const NON_FORWARD_NOTE: Record<string, string> = {
  Reversed: 'this payout was reversed and the money was returned.',
  Refunded: 'this payout was refunded.',
  'Partially refunded':
    'part of this payout was refunded — see the ledger below for the amounts.',
  'Partially reversed':
    'part of this payout was reversed — see the ledger below for the amounts.',
}

export default function PayoutStepper({
  displayStatus,
}: {
  displayStatus: string
}) {
  const current = STAGE_INDEX[displayStatus]

  // Reversed / refunded payouts never completed the forward steps,
  // so show the outcome in words rather than a misleading tracker.
  if (current === undefined) {
    return (
      <div className="payout-stepper-note" role="status">
        <strong>{displayStatus}</strong> —{' '}
        {NON_FORWARD_NOTE[displayStatus] ??
          'this payout did not complete the usual steps — see the ledger below.'}
      </div>
    )
  }

  return (
    <div
      className="payout-stepper"
      role="list"
      aria-label={`Payout status: ${displayStatus}`}
    >
      <div className="payout-stepper-track" aria-hidden="true">
        <div
          className="payout-stepper-fill"
          style={{ width: `${(current / (STAGES.length - 1)) * 100}%` }}
        />
      </div>
      {STAGES.map((stage, i) => (
        <div
          key={stage}
          role="listitem"
          aria-current={i === current ? 'step' : undefined}
          className={`payout-step${
            i < current ? ' done' : i === current ? ' current' : ''
          }`}
        >
          <span className="payout-step-dot" aria-hidden="true" />
          <span className="payout-step-label">{stage}</span>
        </div>
      ))}
    </div>
  )
}
