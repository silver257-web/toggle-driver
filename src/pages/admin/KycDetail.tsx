// Identity verification review (KYC) — one driver's SSN, licence
// photos, ID photo, video, vehicle, insurance and bank details,
// side by side, for a human decision.
//
// The full SSN is only ever shown to a Super Admin: loadKycForDriver
// returns it only when the caller holds kyc.approve, and everyone
// else sees the last 4 digits. Decisions (approve / reject / request
// more info) need kyc.approve; kyc.view is read-only.
//
// The video link is a short-lived signed URL (60 seconds) — the page
// says so and offers a refresh button. A person reviews this video —
// no automatic face matching is used.
//
// While migration 0017 is not applied yet, the page says plainly
// that identity verification is not set up yet instead of failing.

import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useAdmin } from '../../hooks/useAdmin'
import { useLiveData } from '../../hooks/useLiveData'
import {
  kycStatusLabel,
  kycStatusTone,
  loadDriverWorkspace,
  loadKycSummary,
  type KycSummary,
} from '../../lib/adminData'
import {
  kycVideoViewUrl,
  maskSsn,
  reviewKyc,
  sendKycDecisionEmail,
  setKycAdminMessage,
  type KycDecision,
} from '../../lib/kycData'
import { KYC_DOCUMENTS } from '../../lib/kycDocuments'
import { emailResultNote } from '../../lib/emailNotifications'
import { formatDateTime, friendlyError } from '../../lib/format'
import { maskAccountNumber } from '../../lib/driverProfile'
import { StatusBadge } from '../../components/StatusBadge'
import Field from '../../components/Field'
import PillButton from '../../components/PillButton'
import LoadingScreen from '../../components/LoadingScreen'

const DECISIONS: Array<{
  decision: KycDecision
  label: string
  needsReason: boolean
}> = [
  { decision: 'approved', label: 'Approve', needsReason: false },
  { decision: 'rejected', label: 'Reject', needsReason: true },
  {
    decision: 'needs_info',
    label: 'Request more info',
    needsReason: true,
  },
]

interface KycDetailData {
  kyc: KycSummary
  driverName: string
  driverEmail: string | null
}

export default function KycDetail() {
  const { driverId } = useParams<{ driverId: string }>()
  const navigate = useNavigate()
  const { hasPermission } = useAdmin()
  const canDecide = hasPermission('kyc.approve')
  const canView = canDecide || hasPermission('kyc.view')

  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [formError, setFormError] = useState('')
  const [decision, setDecision] = useState<KycDecision | null>(null)
  const [reason, setReason] = useState('')
  // The admin's custom message for the driver (migration 0019).
  // Synced from the loaded review once per driver, so a later
  // refresh (e.g. after a decision) never clobbers text being
  // typed. Saving an empty message clears the stored one.
  const [adminMessage, setAdminMessage] = useState('')
  const [messageLoadedFor, setMessageLoadedFor] = useState<string | null>(
    null,
  )
  const [messageBusy, setMessageBusy] = useState(false)
  const [messageSaved, setMessageSaved] = useState('')
  const [videoSrc, setVideoSrc] = useState<string | null>(null)
  const [videoBusy, setVideoBusy] = useState(false)
  const [videoError, setVideoError] = useState('')

  // The review object carries no name or email (KycReview is the
  // masked driver_kyc row plus URLs), so the driver workspace is
  // loaded alongside it for the heading.
  const { data, loading, error, refresh } = useLiveData<KycDetailData>(
    async () => {
      if (!driverId) throw new Error('No driver selected.')
      const [kyc, workspace] = await Promise.all([
        loadKycSummary(driverId),
        loadDriverWorkspace(driverId),
      ])
      const account = workspace.account
      const driverName =
        `${account?.first_name ?? ''} ${account?.last_name ?? ''}`.trim() ||
        account?.email ||
        'Driver'
      return { kyc, driverName, driverEmail: account?.email ?? null }
    },
    [driverId],
    'Could not load this identity verification. Try again.',
  )

  const videoUrl = data?.kyc.review?.videoUrl ?? null
  useEffect(() => {
    setVideoSrc(videoUrl)
  }, [videoUrl])

  useEffect(() => {
    if (!driverId || messageLoadedFor === driverId) return
    setAdminMessage(data?.kyc.review?.admin_message ?? '')
    setMessageLoadedFor(driverId)
  }, [driverId, data, messageLoadedFor])

  async function refreshVideo() {
    const review = data?.kyc.review
    if (!review) return
    setVideoBusy(true)
    setVideoError('')
    try {
      if (review.video_path) {
        const url = await kycVideoViewUrl(review.video_path)
        if (url) setVideoSrc(url)
        else setVideoError('Could not refresh that video link. Try again.')
      } else {
        await refresh()
      }
    } catch (err) {
      setVideoError(
        friendlyError(err, 'Could not refresh that video link. Try again.'),
      )
    } finally {
      setVideoBusy(false)
    }
  }

  // Save the admin's custom message for the driver. It does not
  // change the review decision — it is shown to the driver on
  // their home page next to their application status.
  async function saveAdminMessage() {
    if (!driverId) return
    setMessageBusy(true)
    setFormError('')
    setMessageSaved('')
    try {
      await setKycAdminMessage(driverId, adminMessage)
      setMessageSaved(
        adminMessage.trim()
          ? 'Message saved — the driver sees it on their home page.'
          : 'Message cleared.',
      )
      await refresh()
    } catch (err) {
      setFormError(
        friendlyError(err, 'Could not save that message. Try again.'),
      )
    } finally {
      setMessageBusy(false)
    }
  }

  async function submitDecision() {
    if (!driverId || !decision) return
    setBusy(true)
    setFormError('')
    setMessage('')
    try {
      await reviewKyc(driverId, decision, reason.trim())
      // The review page promises the driver an email — send it now
      // that the decision is saved. Best-effort: a failed email
      // never blocks the decision, and the outcome is reported
      // next to the success message (for an approval, on the
      // driver page the admin is taken to).
      const emailResult = await sendKycDecisionEmail({
        email: data?.driverEmail ?? null,
        name: data?.driverName ?? 'Driver',
        decision,
        reason: reason.trim(),
        adminMessage,
      })
      const emailNote = emailResultNote(emailResult)
      if (decision === 'approved') {
        // Approving the KYC puts the driver on the waitlist
        // (migration 0022) — open their profile straight away so
        // the admin sees the result and can approve them from the
        // waitlist.
        navigate(`/admin/drivers/${driverId}`, {
          state: {
            notice: `Identity verification approved — the driver is on the waitlist.${emailNote}`,
          },
        })
        return
      }
      const label =
        decision === 'rejected'
          ? 'rejected'
          : 'sent back for more information'
      setMessage(
        `Identity verification ${label}. The decision has been recorded in the audit log.${emailNote}`,
      )
      setDecision(null)
      setReason('')
      await refresh()
    } catch (err) {
      setFormError(
        friendlyError(err, 'Could not save that decision. Try again.'),
      )
    } finally {
      setBusy(false)
    }
  }

  if (!canView) {
    return (
      <section>
        <h1>Identity verification</h1>
        <p className="empty">
          You don&apos;t have permission to review identity
          verification. Ask a Super Admin to grant it to your role.
        </p>
      </section>
    )
  }

  if (loading) {
    return (
      <section>
        <h1>Identity verification</h1>
        <p className="empty"><LoadingScreen size="sm" /></p>
      </section>
    )
  }

  if (error || !data) {
    return (
      <section>
        <h1>Identity verification</h1>
        <p className="error">
          {error || 'Could not load this identity verification.'}
        </p>
        <button className="link" onClick={() => void refresh()}>
          Try again
        </button>
      </section>
    )
  }

  if (!data.kyc.available) {
    return (
      <section>
        <h1>Identity verification</h1>
        <p className="empty">
          Identity verification is not set up yet — migration 0017 has
          not been applied to the database.
        </p>
      </section>
    )
  }

  const review = data.kyc.review
  if (!review) {
    return (
      <section>
        <h1>Identity verification — {data.driverName}</h1>
        <p className="empty">
          This driver has not submitted identity verification yet.
        </p>
        <p>
          <Link to="/admin/kyc">Back to the queue</Link>
        </p>
      </section>
    )
  }

  const selectedDecision = DECISIONS.find((d) => d.decision === decision)

  return (
    <section>
      <h1>
        Identity verification — {data.driverName}
      </h1>
      <p className="offer-meta">
        {data.driverEmail ?? '—'} •{' '}
        <Link to={`/admin/drivers/${driverId}`}>
          Open driver record
        </Link>{' '}
        • <Link to="/admin/kyc">Back to the queue</Link>
      </p>
      <p>
        <StatusBadge
          label={kycStatusLabel(review.status)}
          tone={kycStatusTone(review.status)}
        />
      </p>
      <p className="offer-meta">
        Submitted{' '}
        {review.submitted_at ? formatDateTime(review.submitted_at) : '—'}
        {review.reviewed_at
          ? ` • Reviewed ${formatDateTime(review.reviewed_at)}`
          : ''}
      </p>
      {review.review_note && (
        <p className="offer-meta">Review note: {review.review_note}</p>
      )}

      {message && <p className="status-banner">{message}</p>}
      {formError && <p className="error">{formError}</p>}

      <h2 className="section-title">ID photo</h2>
      {review.idPhotoUrl ? (
        <div className="card">
          <img
            src={review.idPhotoUrl}
            alt="Photo of the driver's ID"
            style={{ maxWidth: '100%' }}
          />
        </div>
      ) : (
        <p className="empty">No ID photo submitted yet.</p>
      )}

      <h2 className="section-title">Front of licence</h2>
      {review.licenceFrontPhotoUrl ? (
        <div className="card">
          <a
            href={review.licenceFrontPhotoUrl}
            target="_blank"
            rel="noopener noreferrer"
          >
            <img
              src={review.licenceFrontPhotoUrl}
              alt="Photo of the front of the driver's licence"
              style={{ maxWidth: '100%' }}
            />
          </a>
          <p className="field-hint">
            Select the photo to open it full size. The link expires
            after 60 seconds.
          </p>
        </div>
      ) : (
        <p className="empty">
          No front-of-licence photo submitted yet.
        </p>
      )}

      <h2 className="section-title">Back of licence</h2>
      {review.licenceBackPhotoUrl ? (
        <div className="card">
          <a
            href={review.licenceBackPhotoUrl}
            target="_blank"
            rel="noopener noreferrer"
          >
            <img
              src={review.licenceBackPhotoUrl}
              alt="Photo of the back of the driver's licence"
              style={{ maxWidth: '100%' }}
            />
          </a>
          <p className="field-hint">
            Select the photo to open it full size. The link expires
            after 60 seconds.
          </p>
        </div>
      ) : (
        <p className="empty">
          No back-of-licence photo submitted yet.
        </p>
      )}

      <h2 className="section-title">Verification video</h2>
      <div className="card">
        <p className="offer-meta">
          A person reviews this video — no automatic face matching is
          used. The driver was asked to look straight ahead, then left,
          then right.
        </p>
        {videoSrc ? (
          <video
            controls
            src={videoSrc}
            style={{ maxWidth: '100%' }}
          />
        ) : (
          <p className="empty">No video submitted yet.</p>
        )}
        <p className="field-hint">
          The video link expires after 60 seconds — use the refresh
          button if it stops playing.
        </p>
        {videoError && <p className="error">{videoError}</p>}
        <div className="offer-actions">
          <button
            type="button"
            className="btn btn-ghost btn-inline"
            disabled={videoBusy || !videoSrc}
            onClick={() => void refreshVideo()}
          >
            {videoBusy ? 'Refreshing…' : 'Refresh video link'}
          </button>
        </div>
      </div>

      <h2 className="section-title">Social Security number</h2>
      <div className="card">
        {review.ssn ? (
          <dl className="kv">
            <div>
              <dt>SSN</dt>
              <dd>{review.ssn}</dd>
            </div>
          </dl>
        ) : (
          <dl className="kv">
            <div>
              <dt>SSN</dt>
              <dd>
                {review.ssn_last4
                  ? maskSsn(review.ssn_last4)
                  : 'Not submitted yet'}
              </dd>
            </div>
          </dl>
        )}
        <p className="field-hint">
          {review.ssn
            ? 'The full SSN is only visible to Super Admins.'
            : 'Full SSN is only visible to Super Admins.'}
        </p>
      </div>

      <h2 className="section-title">Bank details</h2>
      <div className="card">
        <dl className="kv">
          <div>
            <dt>Bank</dt>
            <dd>
              {review.bank
                ? `${review.bank.bank_name} ${maskAccountNumber(review.bank.account_last4)}`
                : 'No payment details on file yet'}
            </dd>
          </div>
          {review.bank && (
            <div>
              <dt>Account holder</dt>
              <dd>{review.bank.account_holder_name}</dd>
            </div>
          )}
        </dl>
        <p className="field-hint">
          Bank details are shown masked only — the full account number
          is never shown here.
        </p>
      </div>

      <h2 className="section-title">Vehicle and insurance</h2>
      <div className="card">
        {review.vehicle ? (
          <dl className="kv">
            <div>
              <dt>Vehicle type</dt>
              <dd>{review.vehicle.vehicle_type}</dd>
            </div>
            <div>
              <dt>Make</dt>
              <dd>{review.vehicle.make ?? 'Not provided'}</dd>
            </div>
            <div>
              <dt>Model</dt>
              <dd>{review.vehicle.model ?? 'Not provided'}</dd>
            </div>
            <div>
              <dt>Year</dt>
              <dd>{review.vehicle.year ?? 'Not provided'}</dd>
            </div>
            <div>
              <dt>Colour</dt>
              <dd>{review.vehicle.colour ?? 'Not provided'}</dd>
            </div>
            <div>
              <dt>Licence plate</dt>
              <dd>{review.vehicle.licence_plate ?? 'Not provided'}</dd>
            </div>
          </dl>
        ) : (
          <p className="empty">No vehicle on file yet.</p>
        )}
        {review.insuranceUrl ? (
          <>
            <p>
              <a
                href={review.insuranceUrl}
                target="_blank"
                rel="noopener noreferrer"
              >
                View proof of auto insurance
                {review.insuranceFileName
                  ? ` (${review.insuranceFileName})`
                  : ''}
              </a>
            </p>
            <p className="field-hint">
              The insurance link expires after 60 seconds — the file
              may be a PDF.
            </p>
          </>
        ) : (
          <p className="empty">
            No proof of auto insurance submitted yet.
          </p>
        )}
      </div>

      <h2 className="section-title">Application details</h2>
      <div className="card">
        <dl className="kv">
          <div>
            <dt>Communications email</dt>
            <dd>{review.comms_email ?? 'Not provided'}</dd>
          </div>
          <div>
            <dt>Licence — State issued</dt>
            <dd>{review.licence_state_issued ?? 'Not provided'}</dd>
          </div>
          <div>
            <dt>Electronic signature</dt>
            <dd>{review.electronic_signature ?? 'Not provided'}</dd>
          </div>
          <div>
            <dt>Non-Disclosure agreement</dt>
            <dd>
              {review.nda_accepted
                ? `Accepted${review.nda_accepted_at ? ` — ${formatDateTime(review.nda_accepted_at)}` : ''}`
                : 'Not accepted'}
            </dd>
          </div>
        </dl>
        <p className="field-hint">
          Saved from the rebuilt application form (Step 1) — the
          communications email is where this driver asked for
          application emails, and the electronic signature is the
          name they signed the Step 4 documents with.
        </p>
      </div>

      <h2 className="section-title">Document signatures</h2>
      <div className="card">
        {Object.keys(review.document_signatures).length === 0 ? (
          <p className="empty">No documents signed yet.</p>
        ) : (
          <dl className="kv">
            {KYC_DOCUMENTS.filter(
              (doc) => review.document_signatures[doc.key],
            ).map((doc) => (
              <div key={doc.key}>
                <dt>{doc.title}</dt>
                <dd>
                  {review.document_signatures[doc.key].signature} —{' '}
                  {formatDateTime(
                    review.document_signatures[doc.key].signed_at,
                  )}
                </dd>
              </div>
            ))}
          </dl>
        )}
        <p className="field-hint">
          One signature per Step 4 document, saved when the driver
          submitted the application.
        </p>
      </div>

      <h2 className="section-title">Message to driver</h2>
      <div className="card">
        <p className="offer-meta">
          Shown to the driver on their home page next to their
          application status — use it when something needs uploading
          or updating. It stays until you change or clear it, and
          saving it does not change the review decision.
        </p>
        {canDecide ? (
          <>
            <label className="field">
              <span>Message to driver</span>
              <textarea
                value={adminMessage}
                onChange={(e) => setAdminMessage(e.target.value)}
                placeholder="e.g. Please upload a clearer photo of your licence — the one on file is too blurry to read."
                rows={3}
                maxLength={500}
              />
            </label>
            <p className="field-hint">
              Leave it empty and save to remove the message.
            </p>
            <div className="offer-actions">
              <PillButton
                disabled={messageBusy}
                onClick={() => void saveAdminMessage()}
              >
                {messageBusy ? 'Saving…' : 'Save message'}
              </PillButton>
            </div>
            {messageSaved && (
              <p className="status-banner">{messageSaved}</p>
            )}
          </>
        ) : (
          <p className="offer-meta">
            {review.admin_message
              ? `Current message: ${review.admin_message}`
              : 'No message has been written for this driver.'}
          </p>
        )}
      </div>

      <h2 className="section-title">Decision</h2>
      {!canDecide && (
        <p className="empty">
          Deciding identity verification needs the kyc.approve
          permission, which only Super Admins hold. You can review the
          details above, but you cannot approve, reject or ask for
          more information.
        </p>
      )}
      {canDecide && (
        <div className="card">
          <div className="offer-actions">
            {DECISIONS.map((d) => (
              <button
                key={d.decision}
                type="button"
                className={`btn btn-inline${decision === d.decision ? '' : ' btn-ghost'}`}
                disabled={busy}
                onClick={() => {
                  setDecision(d.decision)
                  setReason('')
                  setFormError('')
                }}
              >
                {d.label}
              </button>
            ))}
          </div>
          {selectedDecision && (
            <div className="inline-form">
              <p>
                {selectedDecision.label} this identity verification
                {selectedDecision.needsReason
                  ? ' — a reason is required and is recorded in the audit log.'
                  : '.'}
              </p>
              {selectedDecision.needsReason && (
                <Field
                  label="Reason"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder={
                    selectedDecision.decision === 'rejected'
                      ? 'Why is this identity verification rejected?'
                      : 'What more is needed?'
                  }
                />
              )}
              <div className="offer-actions">
                <PillButton
                  disabled={
                    busy ||
                    (selectedDecision.needsReason && !reason.trim())
                  }
                  onClick={() => void submitDecision()}
                >
                  Confirm {selectedDecision.label}
                </PillButton>
                <button
                  type="button"
                  className="btn btn-ghost btn-inline"
                  disabled={busy}
                  onClick={() => setDecision(null)}
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  )
}
