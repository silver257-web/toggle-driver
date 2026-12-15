// Application status message — driver home page.
//
// Replaces the old Application status page (removed 2026-12-05):
// after a driver completes the KYC form, this card on Home tells
// them where their application stands — but ONLY when they are
// waiting or must act. An approved driver sees nothing here: they
// go straight into the full portal.
//
// Cases:
// - 'waitlisted' (KYC approved, on the waitlist — migration
//   0022): the waitlist page from the sample Ann sent (2026-12-08)
//   — "Your status", "Waitlist", "You're parked here for now.
//   We'll notify you as soon as a spot opens." and the car at the
//   Pickup sign. Nothing for the driver to do.
// - 'underReview' + still waiting (under_review / submitted):
//   the review page from the sample Ann sent (2026-12-08) —
//   ID-card illustration, "We're reviewing your info...", the two
//   paragraphs verbatim — plus the admin's custom message when one
//   was written. Nothing for the driver to do.
// - 'underReview' + profile rejected / suspended / deactivated:
//   "Your application was not approved", the reason, the admin's
//   message, and a link to support.
// - 'needsKyc' + KYC rejected / needs_info: "More information
//   needed", the admin's message (or the review note when no
//   message was written), and a button back to the KYC form at
//   the identity step.
// - anything else (form unfinished, accepted, no summary): nothing.
//   The unfinished-form banner on Home covers the first; an
//   accepted driver just uses the portal.

import { Link, useNavigate } from 'react-router-dom'
import KycReviewIllustration from './KycReviewIllustration'
import waitlistIllustration from '../assets/waitlist-illustration.png'
import PillButton from './PillButton'
import { driverAccess, type ApplicationSummary } from '../lib/driverProfile'
import { KYC_STATUS_LABEL } from '../lib/kycData'

export default function ApplicationStatusCard({
  summary,
}: {
  summary: ApplicationSummary | null
}) {
  const navigate = useNavigate()
  if (!summary) return null

  const access = driverAccess(summary)
  // An approved driver goes straight into the portal — no message.
  if (access === 'accepted') return null

  // From the summary the gate already loaded — the card renders
  // complete on first paint, message included.
  const adminMessage = summary.kycAdminMessage
  const reviewNote = summary.kycReviewNote

  if (access === 'needsKyc') {
    // Only the KYC review states get a card here: a driver whose
    // form is simply unfinished sees the "not finished yet" banner
    // on Home instead.
    if (
      summary.kycStatus !== 'rejected' &&
      summary.kycStatus !== 'needs_info'
    ) {
      return null
    }
    const message = adminMessage ?? reviewNote
    return (
      <div className="card application-message">
        <h3>More information needed</h3>
        <p className="status-line">
          Status:{' '}
          <strong className="status-review">
            {KYC_STATUS_LABEL[summary.kycStatus]}
          </strong>
        </p>
        <p className="page-intro">
          Your identity verification needs something more before we can
          accept your application.
        </p>
        {message && (
          <>
            <p className="admin-message-label">
              Message from Toggle Driver
            </p>
            <p className="admin-message-text">{message}</p>
          </>
        )}
        <PillButton
          type="button"
          onClick={() =>
            navigate('/driver/kyc', { state: { step: 6 } })
          }
        >
          Update your identity verification
        </PillButton>
      </div>
    )
  }

  // Waitlist — the KYC was approved, but the driver is parked
  // here until a Super Admin approves them from the waitlist.
  // Matches the sample Ann sent (the real Toggle Driver waitlist
  // page): small "Your status" label, big "Waitlist" heading, the
  // one line of text verbatim, and the car at the Pickup sign
  // below — Ann's exact illustration, cropped from her screenshot
  // (2026-12-08), not a redraw. Exact words, nothing added.
  if (access === 'waitlisted') {
    return (
      <div className="waitlist">
        <p className="waitlist-label">Your status</p>
        <h2>Waitlist</h2>
        <p>
          You&rsquo;re parked here for now. We&rsquo;ll notify you as
          soon as a spot opens.
        </p>
        <img
          className="waitlist-illustration"
          src={waitlistIllustration}
          alt="Car parked at a Pickup sign"
        />
      </div>
    )
  }

  // Under review — the application is in and waiting on the admin.
  const rejected =
    summary.status === 'rejected' ||
    summary.status === 'suspended' ||
    summary.status === 'deactivated'
  if (rejected) {
    const reason = summary.rejectionReason ?? summary.suspensionReason
    return (
      <div className="card application-message">
        <h3>Your application was not approved</h3>
        <p className="status-line">
          Status:{' '}
          <strong className="status-rejected">{summary.label}</strong>
        </p>
        {reason && <p className="page-intro">Reason given: {reason}</p>}
        {adminMessage && (
          <>
            <p className="admin-message-label">
              Message from Toggle Driver
            </p>
            <p className="admin-message-text">{adminMessage}</p>
          </>
        )}
        <p className="page-intro">
          If you think this is a mistake,{' '}
          <Link to="/driver/support">contact support</Link>.
        </p>
      </div>
    )
  }

  // Under review — the application is in and waiting on the admin.
  // Redesign (2026-12-08): matches the sample Ann sent (the real
  // Toggle Driver review page) — illustration, heading and the two
  // paragraphs verbatim. The admin's custom message is kept below
  // them when one was written, so that channel still reaches the
  // driver; the rejected and needs-info states are untouched.
  return (
    <div className="kyc-review">
      <KycReviewIllustration />
      <h2>We&rsquo;re reviewing your info...</h2>
      <p>Your submission doesn&rsquo;t guarantee eligibility for Toggle Driver&trade;.</p>
      <p>
        We&rsquo;ll send you an email when we&rsquo;re done reviewing your
        submission.
      </p>
      {adminMessage && (
        <>
          <p className="admin-message-label">Message from Toggle Driver</p>
          <p className="admin-message-text">{adminMessage}</p>
        </>
      )}
    </div>
  )
}
