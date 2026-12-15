// KYC hub — "Sign Up" (2026-12-08).
// The current step's card with START, "Coming up next..." with the
// remaining steps, green check + "Completed" on every done step
// (Step 1 included, Ann 2026-12-11), locked steps dimmed and not
// clickable. The hamburger and help buttons are visual only (the
// real app's drawer/help are out of scope).
//
// A submitted (done) step cannot be edited (Ann, 2026-12-11):
// its card is not clickable. Step 4 stays openable until the
// final SUBMIT inside it, and when a review sends the
// application back (canEditDone) done steps reopen for editing.
// The route gate still bounces under-review drivers from
// /driver/kyc after the final submission.

import { KYC_STEPS, type KycHubProps } from './types'
import { KycIcon } from './KycIcons'

export default function KycHub({
  steps,
  canEditDone,
  reviewNote,
  reviewState,
  onOpenStep,
}: KycHubProps) {
  const stateById = new Map(steps.map((s) => [s.id, s.state]))
  // The first locked step is where "Coming up next..." goes.
  const firstLockedId = steps.find((s) => s.state === 'locked')?.id ?? null

  return (
    <div className="kyc-screen">
      <header className="kyc-head">
        <button
          type="button"
          className="kyc-head-btn"
          aria-label="Menu"
          title="Menu"
        >
          <KycIcon name="menu" />
        </button>
        <h1 className="kyc-head-title">Sign Up</h1>
        <button
          type="button"
          className="kyc-head-btn"
          aria-label="Help"
          title="Help"
        >
          <KycIcon name="help" />
        </button>
      </header>

      {reviewState && reviewNote && (
        <div className="kyc-hub-note" role="note">
          <p className="kyc-review-title">
            {reviewState === 'needs_info'
              ? 'We need more information'
              : 'Application not approved'}
          </p>
          <p className="kyc-review-text">{reviewNote}</p>
        </div>
      )}

      {KYC_STEPS.map((step) => {
        const state = stateById.get(step.id) ?? 'locked'
        const label =
          step.id === firstLockedId ? (
            <p key={`next-${step.id}`} className="kyc-next-label">
              Coming up next...
            </p>
          ) : null

        const card = (
          <>
            <div className="kyc-card-icon">
              <KycIcon name={step.icon} />
            </div>
            <p className="kyc-step-no">Step {step.id} of 4</p>
            <p className="kyc-step-name">{step.title}</p>
            <p className="kyc-step-desc">{step.desc}</p>
            {state === 'current' && (
              <button
                type="button"
                className="kyc-btn"
                onClick={() => onOpenStep(step.id)}
              >
                START
              </button>
            )}
          </>
        )

        if (state === 'done') {
          const doneCard = (
            <>
              <span className="kyc-done-check">
                <KycIcon name="check" />
              </span>
              <span>
                <p className="kyc-step-no">Step {step.id} of 4</p>
                <p className="kyc-step-name">{step.title}</p>
                <p className="kyc-step-desc">{step.desc}</p>
                <p className="kyc-done-label">Completed</p>
              </span>
            </>
          )
          // Submitted steps are locked: only Step 4 (until its
          // final SUBMIT) and steps a review sent back open.
          const openable = step.id === 4 || canEditDone
          return (
            <div key={step.id}>
              {openable ? (
                <button
                  type="button"
                  className="kyc-card kyc-card-done"
                  onClick={() => onOpenStep(step.id)}
                  aria-label={`${step.title}, completed — open to review`}
                >
                  {doneCard}
                </button>
              ) : (
                <div
                  className="kyc-card kyc-card-done"
                  aria-label={`${step.title}, completed`}
                >
                  {doneCard}
                </div>
              )}
              {label}
            </div>
          )
        }

        if (state === 'locked') {
          return (
            <div key={step.id}>
              {label}
              <div
                className="kyc-card kyc-card-locked"
                aria-label={`${step.title}, locked`}
              >
                <p className="kyc-step-no">Step {step.id}</p>
                <p className="kyc-step-name">{step.title}</p>
                <p className="kyc-step-desc">{step.desc}</p>
              </div>
            </div>
          )
        }

        // Current step.
        return (
          <div key={step.id}>
            <div className="kyc-card kyc-card-current">{card}</div>
            {label}
          </div>
        )
      })}
    </div>
  )
}
