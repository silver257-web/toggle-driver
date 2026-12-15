// Driver workspace (Stage 5) — one driver's full record for an admin:
// application and contact details, documents with review, vehicles,
// availability, deliveries and assignments, earnings and payouts,
// offers, notifications, support tickets, and the audit trail.
//
// All data is live. Nothing here impersonates the driver — there is no
// "sign in as driver" or "view as driver" action anywhere. Re-uploading
// a document is the driver's job; the admin only reviews. Delivery
// management is Stage 6, earnings management Stage 9, offers Stage 10
// and support replies Stage 11 — those sections are read-only here.

import { useEffect, useState } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom'
import { useAdmin } from '../../hooks/useAdmin'
import { useLiveData } from '../../hooks/useLiveData'
import {
  approveFromWaitlist,
  auditValueText,
  deleteDriverAccount,
  deliveryStatusLabel,
  documentStatusLabel,
  documentTypeLabel,
  kycStatusLabel,
  kycStatusTone,
  loadDriverWorkspace,
  loadKycSummary,
  restoreDriverAccount,
  reviewDocument,
  reviewDriver,
  sendWaitlistRemovalEmail,
  signedDocumentUrl,
  updateDriverContact,
  type DriverReviewAction,
  type DriverWorkspace,
  type KycSummary,
} from '../../lib/adminData'
import {
  emailResultNote,
  isEmailSendResult,
} from '../../lib/emailNotifications'
import {
  formatDateOnly,
  formatDateTime,
  friendlyError,
  money,
} from '../../lib/format'
import { DriverStatusBadge, StatusBadge } from '../../components/StatusBadge'
import Field from '../../components/Field'
import PillButton from '../../components/PillButton'
import StateCityFields from '../../components/StateCityFields'
import { DRIVER_DOCUMENTS_BUCKET, driverProfilePictureUrl } from '../../lib/driverProfile'
import LoadingScreen from '../../components/LoadingScreen'

const ACTIONS_FOR_STATUS: Record<
  string,
  Array<{ action: DriverReviewAction; label: string; needsReason: boolean }>
> = {
  pending: [{ action: 'reject', label: 'Reject', needsReason: true }],
  under_review: [{ action: 'reject', label: 'Reject', needsReason: true }],
  approved: [
    { action: 'suspend', label: 'Suspend', needsReason: true },
    { action: 'deactivate', label: 'Deactivate', needsReason: true },
  ],
  rejected: [{ action: 'deactivate', label: 'Deactivate', needsReason: true }],
  suspended: [
    { action: 'reactivate', label: 'Reactivate', needsReason: false },
    { action: 'deactivate', label: 'Deactivate', needsReason: true },
  ],
  deactivated: [],
}

export default function DriverDetail() {
  const { id } = useParams<{ id: string }>()
  const { hasPermission } = useAdmin()
  const canApprove = hasPermission('drivers.approve')

  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [formError, setFormError] = useState('')

  // Driver review action form
  const [pendingAction, setPendingAction] =
    useState<DriverReviewAction | null>(null)
  const [reason, setReason] = useState('')

  // Waitlist approval form (migration 0022): a waitlisted driver
  // is approved from the waitlist, which is what opens the portal.
  const [confirmingWaitlist, setConfirmingWaitlist] = useState(false)

  // Document review form (one document at a time)
  const [reviewDocId, setReviewDocId] = useState<string | null>(null)
  const [reviewApprove, setReviewApprove] = useState(true)
  const [reviewNote, setReviewNote] = useState('')

  // Contact edit form
  const [editingContact, setEditingContact] = useState(false)

  // Delete / restore form (Stage 12 fix, F3)
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  const [deleteReason, setDeleteReason] = useState('')
  const [deleteHard, setDeleteHard] = useState(false)

  // Profile picture (migration 0025): short-lived signed URL,
  // resolved best-effort — a failure leaves the picture hidden
  // rather than failing the page.
  const [pictureUrl, setPictureUrl] = useState<string | null>(null)
  const [contact, setContact] = useState({
    firstName: '',
    lastName: '',
    phone: '',
    addressLine1: '',
    addressLine2: '',
    city: '',
    state: '',
    postalCode: '',
    licenceNumber: '',
    licenceExpiry: '',
  })

  const { data, loading, error, refresh } = useLiveData<DriverWorkspace>(
    async () => {
      if (!id) throw new Error('No driver selected.')
      return loadDriverWorkspace(id)
    },
    [id],
    'Could not load this driver. Try again.',
  )

  // Identity verification (KYC) for this driver — loaded separately
  // from the workspace because it degrades on its own: while
  // migration 0017 is unapplied it reports available: false and the
  // page says so plainly instead of failing.
  const {
    data: kycSummary,
    loading: kycLoading,
    error: kycError,
    refresh: refreshKyc,
  } = useLiveData<KycSummary>(
    async () => {
      if (!id) throw new Error('No driver selected.')
      return loadKycSummary(id)
    },
    [id],
    'Could not load this driver’s identity verification. Try again.',
  )

  /**
   * Run an admin action and report the result. When the work
   * returns an email result (an action that also emails the
   * driver, such as approving from the waitlist), the email
   * outcome is appended to the success message — the email is
   * best-effort, so a failed email never blocks the action and
   * is never reported as sent.
   */
  async function runAction(
    work: () => Promise<unknown>,
    successMessage: string,
    opts?: { refreshAfter?: boolean },
  ): Promise<unknown> {
    setBusy(true)
    setFormError('')
    setMessage('')
    try {
      const result = await work()
      setMessage(
        successMessage +
          (isEmailSendResult(result) ? emailResultNote(result) : ''),
      )
      if (opts?.refreshAfter !== false) {
        await refresh()
      }
      return result
    } catch (err) {
      setFormError(
        friendlyError(err, 'Could not save that change. Try again.'),
      )
      return undefined
    } finally {
      setBusy(false)
    }
  }

  // A notice carried over from the KYC review page (an approval
  // navigates here straight away): show it once as the status
  // message, then clear it so a refresh does not repeat it.
  const location = useLocation()
  const navigate = useNavigate()
  useEffect(() => {
    const notice = (
      location.state as { notice?: string } | null
    )?.notice
    if (notice) {
      setMessage(notice)
      window.history.replaceState({}, '')
    }
    // Run once on mount: the notice is consumed, not watched.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Resolve the profile picture URL when the driver record loads
  // (migration 0025). Runs before the early returns below so the
  // hook order stays stable.
  const picturePath = data?.driver.profile_picture_path ?? null
  useEffect(() => {
    if (!picturePath) {
      setPictureUrl(null)
      return
    }
    let cancelled = false
    void driverProfilePictureUrl(picturePath).then((url) => {
      if (!cancelled) setPictureUrl(url)
    })
    return () => {
      cancelled = true
    }
  }, [picturePath])

  function startContactEdit(workspace: DriverWorkspace) {
    setContact({
      firstName: workspace.account?.first_name ?? '',
      lastName: workspace.account?.last_name ?? '',
      phone: workspace.account?.phone ?? '',
      addressLine1: workspace.driver.address_line1 ?? '',
      addressLine2: workspace.driver.address_line2 ?? '',
      city: workspace.driver.city ?? '',
      state: workspace.driver.state ?? '',
      postalCode: workspace.driver.postal_code ?? '',
      licenceNumber: workspace.driver.licence_number ?? '',
      licenceExpiry: workspace.driver.licence_expiry
        ? workspace.driver.licence_expiry.slice(0, 10)
        : '',
    })
    setEditingContact(true)
  }

  if (loading) {
    return (
      <section>
        <h1>Driver</h1>
        <p className="empty"><LoadingScreen size="sm" /></p>
      </section>
    )
  }

  if (error || !data) {
    return (
      <section>
        <h1>Driver</h1>
        <p className="error">{error || 'Could not load this driver.'}</p>
        <button className="link" onClick={() => void refresh()}>
          Try again
        </button>
      </section>
    )
  }

  const { driver, account } = data
  const name =
    `${account?.first_name ?? ''} ${account?.last_name ?? ''}`.trim() ||
    account?.email ||
    'Driver'
  const actions = ACTIONS_FOR_STATUS[driver.status] ?? []
  const isWaitlisted = driver.status === 'waitlisted'
  const selectedAction = actions.find((a) => a.action === pendingAction)

  return (
    <section>
      <h1>{name}</h1>
      <p className="offer-meta">
        {account?.email ?? '—'} • {account?.phone ?? 'No phone on file'}
      </p>
      <p>
        <DriverStatusBadge status={driver.status} />
      </p>
      {driver.kyc_exempt && (
        <p className="offer-meta">
          Created by a Super Admin — this driver skipped identity
          verification and went straight to the Driver Portal.
        </p>
      )}
      {pictureUrl && (
        <p>
          <img
            src={pictureUrl}
            alt={`Profile picture of ${name}`}
            style={{
              width: 64,
              height: 64,
              objectFit: 'cover',
              borderRadius: '50%',
            }}
          />
        </p>
      )}
      <p className="offer-meta">
        Applied {formatDateTime(driver.created_at)}
        {driver.approved_at
          ? ` • Approved ${formatDateTime(driver.approved_at)}`
          : ''}
        {data.approvedByName ? ` • Approved by ${data.approvedByName}` : ''}
      </p>
      {driver.status === 'rejected' && driver.rejection_reason && (
        <p className="error">Rejection reason: {driver.rejection_reason}</p>
      )}
      {driver.status === 'suspended' && driver.suspension_reason && (
        <p className="error">
          Suspension reason: {driver.suspension_reason}
        </p>
      )}

      {message && <p className="status-banner">{message}</p>}
      {formError && <p className="error">{formError}</p>}

      <h2 className="section-title">Driver actions</h2>
      {!canApprove && (
        <p className="empty">
          You do not have the drivers.approve permission, so driver
          actions are not available to you. Ask a Super Admin to grant it
          to your role.
        </p>
      )}
      {canApprove && actions.length === 0 && !isWaitlisted && (
        <p className="empty">
          This driver is deactivated. No further actions are available.
        </p>
      )}
      {canApprove && isWaitlisted && (
        <div className="card">
          <p className="offer-meta">
            This driver&apos;s identity verification was approved, so
            they are on the waitlist — they see the waitlist page, not
            the portal. Approving them from the waitlist gives them
            portal access. The decision is recorded in the audit log.
          </p>
          {!confirmingWaitlist && (
            <div className="offer-actions">
              <PillButton
                disabled={busy}
                onClick={() => {
                  setConfirmingWaitlist(true)
                  setFormError('')
                }}
              >
                Approve from waitlist
              </PillButton>
            </div>
          )}
          {confirmingWaitlist && (
            <div className="inline-form">
              <p>
                Approve {name} from the waitlist? They will be able to
                use the Driver Portal straight away.
              </p>
              <div className="offer-actions">
                <PillButton
                  disabled={busy}
                  onClick={() => {
                    if (!id) return
                    // The waitlist page promises the driver a
                    // notification when a spot opens — send it now
                    // that the approval is saved. Best-effort: the
                    // email outcome is reported next to the
                    // success message and never blocks the approval.
                    void runAction(
                      async () => {
                        await approveFromWaitlist(id)
                        return sendWaitlistRemovalEmail({
                          email: account?.email ?? null,
                          name,
                        })
                      },
                      'Driver approved from the waitlist. They can now use the Driver Portal.',
                    ).then(() => setConfirmingWaitlist(false))
                  }}
                >
                  Confirm approve from waitlist
                </PillButton>
                <button
                  type="button"
                  className="btn btn-ghost btn-inline"
                  disabled={busy}
                  onClick={() => setConfirmingWaitlist(false)}
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
        </div>
      )}
      {canApprove && actions.length > 0 && (
        <div className="card">
          {(driver.status === 'pending' ||
            driver.status === 'under_review' ||
            driver.status === 'rejected') && (
            <p className="empty">
              Approving this driver happens on their identity
              verification review — approving the KYC puts the
              driver on the waitlist.{' '}
              <Link to={`/admin/kyc/${id}`}>
                Open identity verification review
              </Link>
            </p>
          )}
          <div className="offer-actions">
            {actions.map((a) => (
              <button
                key={a.action}
                type="button"
                className={`btn btn-inline${pendingAction === a.action ? '' : ' btn-ghost'}`}
                disabled={busy}
                onClick={() => {
                  setPendingAction(a.action)
                  setReason('')
                  setFormError('')
                }}
              >
                {a.label}
              </button>
            ))}
          </div>
          {selectedAction && (
            <div className="inline-form">
              <p>
                {selectedAction.label} this driver
                {selectedAction.needsReason
                  ? ' — a reason is required and is recorded in the audit log.'
                  : '.'}
              </p>
              {selectedAction.needsReason && (
                <Field
                  label="Reason"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="Why is this happening?"
                />
              )}
              <div className="offer-actions">
                <PillButton
                  disabled={
                    busy || (selectedAction.needsReason && !reason.trim())
                  }
                  onClick={() => {
                    if (!id) return
                    const action = selectedAction.action
                    void runAction(
                      () => reviewDriver(id, action, reason || null),
                      `Driver ${action === 'reject' ? 'rejected' : action === 'suspend' ? 'suspended' : action === 'reactivate' ? 'reactivated' : 'deactivated'}. The action has been recorded in the audit log.`,
                    ).then(() => setPendingAction(null))
                  }}
                >
                  Confirm {selectedAction.label}
                </PillButton>
                <button
                  type="button"
                  className="btn btn-ghost btn-inline"
                  disabled={busy}
                  onClick={() => setPendingAction(null)}
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Stage 12 fix (F3) — delete / restore a driver record. The
          data layer enforces drivers.approve; the buttons below are
          only the UI gating. A soft delete keeps the row and all of
          its history and removes the driver from the active list; a
          hard delete removes the record entirely and is only possible
          when the driver has no linked history. Neither removes the
          login itself — that is done in the Supabase dashboard
          (Authentication → Users → delete the user). */}
      <h2 className="section-title">Delete driver account</h2>
      {!canApprove && (
        <p className="empty">
          Deleting a driver record needs the drivers.approve
          permission. Ask a Super Admin to grant it to your role.
        </p>
      )}
      {canApprove && driver.deleted_at && (
        <div className="card">
          <p>
            This driver record was deleted
            {driver.deleted_at
              ? ` on ${formatDateTime(driver.deleted_at)}`
              : ''}
            . The record and its history are kept — restoring it
            returns the driver to review so they can be approved again.
          </p>
          <div className="offer-actions">
            <PillButton
              disabled={busy}
              onClick={() => {
                if (!id) return
                void runAction(
                  () => restoreDriverAccount(id),
                  'Driver record restored. The driver is back under review.',
                )
              }}
            >
              Restore driver record
            </PillButton>
          </div>
        </div>
      )}
      {canApprove && !driver.deleted_at && !confirmingDelete && (
        <div className="card">
          <p className="offer-meta">
            Deleting removes this driver from the active list. A soft
            delete keeps the record and all of its history (deliveries,
            earnings, payouts, tickets, offers); a hard delete removes
            the record entirely and is only possible when the driver
            has no linked history. The login itself is removed
            separately in the Supabase dashboard.
          </p>
          <div className="offer-actions">
            <button
              type="button"
              className="btn btn-ghost btn-inline"
              disabled={busy}
              onClick={() => {
                setConfirmingDelete(true)
                setDeleteReason('')
                setDeleteHard(false)
                setFormError('')
              }}
            >
              Delete driver account
            </button>
          </div>
        </div>
      )}
      {canApprove && !driver.deleted_at && confirmingDelete && (
        <div className="card">
          <p>
            <strong>Delete {name}?</strong> This driver’s record
            {deleteHard
              ? ' will be removed entirely (hard delete).'
              : ' will be removed from the active list, but the record and its history are kept (soft delete).'}
          </p>
          <Field
            label="Reason (required)"
            value={deleteReason}
            onChange={(e) => setDeleteReason(e.target.value)}
            placeholder="Why is this driver record being deleted?"
          />
          <label className="field">
            <span>
              <input
                type="checkbox"
                checked={deleteHard}
                onChange={(e) => setDeleteHard(e.target.checked)}
              />{' '}
              Hard delete — remove the record entirely (only possible
              when the driver has no assignments, earnings, payouts,
              tickets or offer responses)
            </span>
          </label>
          <p className="field-hint">
            The driver’s login is not removed by this — delete the user
            in the Supabase dashboard (Authentication → Users) to
            remove the login itself.
          </p>
          <div className="offer-actions">
            <PillButton
              disabled={busy || !deleteReason.trim()}
              onClick={() => {
                if (!id) return
                void runAction(
                  () =>
                    deleteDriverAccount(id, deleteReason, deleteHard),
                  deleteHard
                    ? 'Driver record deleted.'
                    : 'Driver record deleted (soft delete). The record and its history are kept.',
                  // A hard delete removes the row, so refreshing this
                  // page would refetch a deleted record and fail —
                  // go back to the list instead. A soft delete keeps
                  // the row, so refresh the page to show it.
                  { refreshAfter: false },
                ).then(async (result) => {
                  setConfirmingDelete(false)
                  if (result === undefined) return
                  if (
                    (result as { hardDeleted?: boolean }).hardDeleted
                  ) {
                    navigate('/admin/drivers')
                  } else {
                    await refresh()
                  }
                })
              }}
            >
              Confirm delete
            </PillButton>
            <button
              type="button"
              className="btn btn-ghost btn-inline"
              disabled={busy}
              onClick={() => setConfirmingDelete(false)}
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      <h2 className="section-title">Contact &amp; licence</h2>
      {!editingContact ? (
        <div className="card">
          <dl className="kv">
            <div>
              <dt>Name</dt>
              <dd>{name}</dd>
            </div>
            <div>
              <dt>Email</dt>
              <dd>{account?.email ?? '—'}</dd>
            </div>
            <div>
              <dt>Phone</dt>
              <dd>{account?.phone ?? '—'}</dd>
            </div>
            <div>
              <dt>Address</dt>
              <dd>
                {[
                  driver.address_line1,
                  driver.address_line2,
                  driver.city,
                  driver.state,
                  driver.postal_code,
                ]
                  .filter(Boolean)
                  .join(', ') || '—'}
              </dd>
            </div>
            <div>
              <dt>Date of birth</dt>
              <dd>{formatDateOnly(driver.date_of_birth)}</dd>
            </div>
            <div>
              <dt>Licence number</dt>
              <dd>{driver.licence_number ?? '—'}</dd>
            </div>
            <div>
              <dt>Licence expiry</dt>
              <dd>{formatDateOnly(driver.licence_expiry)}</dd>
            </div>
            <div>
              <dt>Background check</dt>
              <dd>{driver.background_check_status ?? '—'}</dd>
            </div>
          </dl>
          <div className="offer-actions">
            {canApprove ? (
              <button
                type="button"
                className="btn btn-ghost btn-inline"
                onClick={() => startContactEdit(data)}
              >
                Edit contact details
              </button>
            ) : (
              <p className="empty">
                Editing driver contact details needs the
                drivers.approve permission.
              </p>
            )}
          </div>
          <p className="field-hint">
            Status fields are never edited here — use the driver actions
            above.
          </p>
        </div>
      ) : (
        <div className="card">
          <Field
            label="First name"
            value={contact.firstName}
            onChange={(e) =>
              setContact({ ...contact, firstName: e.target.value })
            }
          />
          <Field
            label="Last name"
            value={contact.lastName}
            onChange={(e) =>
              setContact({ ...contact, lastName: e.target.value })
            }
          />
          <Field
            label="Phone"
            value={contact.phone}
            onChange={(e) =>
              setContact({ ...contact, phone: e.target.value })
            }
          />
          <Field
            label="Address line 1"
            value={contact.addressLine1}
            onChange={(e) =>
              setContact({ ...contact, addressLine1: e.target.value })
            }
          />
          <Field
            label="Address line 2"
            value={contact.addressLine2}
            onChange={(e) =>
              setContact({ ...contact, addressLine2: e.target.value })
            }
          />
          <StateCityFields
            idPrefix="admin-driver"
            state={contact.state}
            city={contact.city}
            onStateChange={(value) =>
              setContact((prev) => ({ ...prev, state: value }))
            }
            onCityChange={(value) =>
              setContact((prev) => ({ ...prev, city: value }))
            }
          />
          <Field
            label="Postal code"
            value={contact.postalCode}
            onChange={(e) =>
              setContact({ ...contact, postalCode: e.target.value })
            }
          />
          <Field
            label="Licence number"
            value={contact.licenceNumber}
            onChange={(e) =>
              setContact({ ...contact, licenceNumber: e.target.value })
            }
          />
          <Field
            label="Licence expiry"
            type="date"
            value={contact.licenceExpiry}
            onChange={(e) =>
              setContact({ ...contact, licenceExpiry: e.target.value })
            }
          />
          <div className="offer-actions">
            <PillButton
              disabled={busy || !contact.firstName.trim() || !contact.lastName.trim()}
              onClick={() => {
                if (!id) return
                void runAction(
                  () =>
                    updateDriverContact(id, {
                      firstName: contact.firstName,
                      lastName: contact.lastName,
                      phone: contact.phone || null,
                      addressLine1: contact.addressLine1 || null,
                      addressLine2: contact.addressLine2 || null,
                      city: contact.city || null,
                      state: contact.state || null,
                      postalCode: contact.postalCode || null,
                      licenceNumber: contact.licenceNumber || null,
                      licenceExpiry: contact.licenceExpiry || null,
                    }),
                  'Contact details saved.',
                ).then(() => setEditingContact(false))
              }}
            >
              Save contact details
            </PillButton>
            <button
              type="button"
              className="btn btn-ghost btn-inline"
              disabled={busy}
              onClick={() => setEditingContact(false)}
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      <h2 className="section-title">Documents</h2>
      {data.documents.length === 0 && (
        <p className="empty">
          No documents uploaded yet. Re-uploading is the driver&apos;s job —
          documents appear here once they upload them.
        </p>
      )}
      {data.documents.map((doc) => (
        <div className="card" key={doc.id}>
          <h3>{documentTypeLabel(doc.document_type)}</h3>
          <p className="offer-meta">
            {doc.file_name ?? 'Unnamed file'} • Uploaded{' '}
            {formatDateTime(doc.created_at)}
            {doc.expires_at ? ` • Expires ${formatDateOnly(doc.expires_at)}` : ''}
          </p>
          <p>
            <StatusBadge
              label={documentStatusLabel(doc.status)}
              tone={
                doc.status === 'approved'
                  ? 'approved'
                  : doc.status === 'rejected'
                    ? 'rejected'
                    : doc.status === 'pending' || doc.status === 'under_review'
                      ? 'pending'
                      : 'neutral'
              }
            />
          </p>
          {doc.review_note && (
            <p className="offer-meta">Review note: {doc.review_note}</p>
          )}
          <div className="offer-actions">
            <button
              type="button"
              className="btn btn-ghost btn-inline"
              disabled={busy}
              onClick={() => {
                void signedDocumentUrl(
                  doc.storage_bucket || DRIVER_DOCUMENTS_BUCKET,
                  doc.storage_path,
                ).then((url) => {
                  if (url) window.open(url, '_blank', 'noopener')
                  else
                    setFormError(
                      'Could not open that document. Try again.',
                    )
                })
              }}
            >
              View
            </button>
            {canApprove && doc.status !== 'approved' && (
              <button
                type="button"
                className="btn btn-inline"
                disabled={busy}
                onClick={() => {
                  setReviewDocId(doc.id)
                  setReviewApprove(true)
                  setReviewNote('')
                  setFormError('')
                }}
              >
                Approve
              </button>
            )}
            {canApprove && doc.status !== 'rejected' && (
              <button
                type="button"
                className="btn btn-ghost btn-inline"
                disabled={busy}
                onClick={() => {
                  setReviewDocId(doc.id)
                  setReviewApprove(false)
                  setReviewNote('')
                  setFormError('')
                }}
              >
                Reject
              </button>
            )}
          </div>
          {reviewDocId === doc.id && (
            <div className="inline-form">
              <p>
                {reviewApprove
                  ? 'Approve this document.'
                  : 'Reject this document — a note is required.'}
              </p>
              <Field
                label={reviewApprove ? 'Note (optional)' : 'Note'}
                value={reviewNote}
                onChange={(e) => setReviewNote(e.target.value)}
                placeholder={
                  reviewApprove
                    ? 'Optional note for the record'
                    : 'Why is this document rejected?'
                }
              />
              <div className="offer-actions">
                <PillButton
                  disabled={
                    busy || (!reviewApprove && !reviewNote.trim())
                  }
                  onClick={() => {
                    void runAction(
                      () =>
                        reviewDocument(
                          doc.id,
                          reviewApprove,
                          reviewNote || null,
                        ),
                      reviewApprove
                        ? 'Document approved.'
                        : 'Document rejected.',
                    ).then(() => setReviewDocId(null))
                  }}
                >
                  Confirm {reviewApprove ? 'approve' : 'reject'}
                </PillButton>
                <button
                  type="button"
                  className="btn btn-ghost btn-inline"
                  disabled={busy}
                  onClick={() => setReviewDocId(null)}
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
        </div>
      ))}

      <h2 className="section-title">Identity verification</h2>
      {kycLoading && <p className="empty"><LoadingScreen size="sm" /></p>}
      {!kycLoading && kycError && (
        <>
          <p className="error">{kycError}</p>
          <button className="link" onClick={() => void refreshKyc()}>
            Try again
          </button>
        </>
      )}
      {!kycLoading && !kycError && kycSummary && !kycSummary.available && (
        <p className="empty">
          Identity verification is not set up yet — migration 0017 has
          not been applied to the database.
        </p>
      )}
      {!kycLoading &&
        !kycError &&
        kycSummary?.available &&
        !kycSummary.review && (
          <p className="empty">
            No identity verification submitted yet. The driver submits
            their SSN, ID photo and video in the Identity verification
            step of their KYC application.
          </p>
        )}
      {!kycLoading && !kycError && kycSummary?.review && (
        <div className="card">
          <p>
            <StatusBadge
              label={kycStatusLabel(kycSummary.review.status)}
              tone={kycStatusTone(kycSummary.review.status)}
            />
          </p>
          <dl className="kv">
            <div>
              <dt>Submitted</dt>
              <dd>
                {kycSummary.review.submitted_at
                  ? formatDateTime(kycSummary.review.submitted_at)
                  : '—'}
              </dd>
            </div>
            {kycSummary.review.review_note && (
              <div>
                <dt>Review note</dt>
                <dd>{kycSummary.review.review_note}</dd>
              </div>
            )}
            <div>
              <dt>ID photo</dt>
              <dd>
                {kycSummary.review.idPhotoUrl ? (
                  <a
                    href={kycSummary.review.idPhotoUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    View ID photo
                  </a>
                ) : (
                  'Not submitted yet'
                )}
              </dd>
            </div>
            <div>
              <dt>Video</dt>
              <dd>
                {kycSummary.review.videoUrl ? (
                  <a
                    href={kycSummary.review.videoUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    Watch video
                  </a>
                ) : (
                  'Not submitted yet'
                )}
              </dd>
            </div>
          </dl>
          <p className="field-hint">
            The video link expires after 60 seconds — open the review
            page to refresh it. A person reviews this video — no
            automatic face matching is used.
          </p>
          <div className="offer-actions">
            <Link to={`/admin/kyc/${id}`}>
              Open identity verification review
            </Link>
          </div>
        </div>
      )}

      <h2 className="section-title">Vehicles</h2>
      {data.vehicles.length === 0 && (
        <p className="empty">No vehicles on file.</p>
      )}
      {data.vehicles.map((vehicle) => (
        <p key={vehicle.id} className="offer-meta">
          {vehicle.year} {vehicle.make} {vehicle.model} •{' '}
          {vehicle.vehicle_type} • {vehicle.colour ?? '—'} •{' '}
          {vehicle.licence_plate ?? '—'}
          {vehicle.is_primary ? ' • Primary' : ''}
          {!vehicle.is_active ? ' • Inactive' : ''}
        </p>
      ))}

      <h2 className="section-title">Availability</h2>
      {!data.availability && (
        <p className="empty">No availability set.</p>
      )}
      {data.availability && (
        <p className="offer-meta">
          {data.availability.is_online ? 'Online' : 'Offline'}
          {data.availability.service_area
            ? ` • Service area: ${data.availability.service_area}`
            : ''}
          {data.availability.available_from
            ? ` • From ${formatDateTime(data.availability.available_from)}`
            : ''}
          {data.availability.available_until
            ? ` • Until ${formatDateTime(data.availability.available_until)}`
            : ''}
        </p>
      )}

      <h2 className="section-title">Deliveries &amp; assignments</h2>
      {data.assignments.length === 0 && (
        <p className="empty">No deliveries assigned yet.</p>
      )}
      {data.assignments.map((item) => (
        <p key={item.assignment.id} className="offer-meta">
          {item.delivery
            ? `${item.delivery.reference_number} — ${deliveryStatusLabel(item.delivery.status)}`
            : 'Delivery details unavailable'}{' '}
          • Assignment {item.assignment.status} •{' '}
          {formatDateTime(item.assignment.assigned_at)}
        </p>
      ))}

      <h2 className="section-title">Earnings &amp; payouts</h2>
      <p className="offer-meta">
        Total earnings: {money(data.earningsTotal)} • Adjustments:{' '}
        {money(data.adjustmentsTotal)}
      </p>
      {data.payouts.length === 0 && (
        <p className="empty">No payouts yet.</p>
      )}
      {data.payouts.map((payout) => (
        <p key={payout.id} className="offer-meta">
          <Link to={`/admin/earnings/payouts/${payout.id}`}>
            {money(payout.amount)}
          </Link>{' '}
          • {formatDateTime(payout.created_at)} — open the payout to
          see its current status.
        </p>
      ))}

      <h2 className="section-title">Offers &amp; responses</h2>
      {data.offers.length === 0 && (
        <p className="empty">
          No offers for this driver.{' '}
          <Link to="/admin/offers">Manage offers</Link> to create one.
        </p>
      )}
      {data.offers.map((item) => (
        <p key={item.offer.id} className="offer-meta">
          {item.offer.title} • {money(item.offer.incentive_amount)} •{' '}
          {item.offer.status}
          {item.response ? ` • Driver ${item.response.status}` : ' • No response yet'}
          {item.eligibilityReason
            ? ` • ${item.eligibilityReason}`
            : ''}
        </p>
      ))}

      <h2 className="section-title">Notifications sent to this driver</h2>
      {data.notifications.length === 0 && (
        <p className="empty">No notifications sent to this driver.</p>
      )}
      {data.notifications.map((notification) => (
        <p key={notification.id} className="offer-meta">
          {notification.title}
          {notification.body ? ` — ${notification.body}` : ''} •{' '}
          {notification.is_read ? 'Read' : 'Unread'} •{' '}
          {formatDateTime(notification.created_at)}
        </p>
      ))}

      <h2 className="section-title">Support tickets</h2>
      {data.tickets.length === 0 && (
        <p className="empty">No support tickets.</p>
      )}
      {data.tickets.map(({ ticket, messages }) => (
        <div className="card" key={ticket.id}>
          <h3>{ticket.subject}</h3>
          <p className="offer-meta">
            {ticket.status} • {ticket.category ?? 'No category'} •{' '}
            {formatDateTime(ticket.created_at)}
          </p>
          {messages.map((msg) => (
            <p key={msg.id} className="offer-meta">
              {msg.body} • {formatDateTime(msg.created_at)}
            </p>
          ))}
        </div>
      ))}

      <h2 className="section-title">Audit trail</h2>
      {data.audit.length === 0 && (
        <p className="empty">
          No audit rows for this driver yet — actions taken on this driver
          will appear here.
        </p>
      )}
      {data.audit.map((row) => (
        <p key={row.log.id} className="offer-meta">
          {row.log.action} — {row.actorName} •{' '}
          {auditValueText(row.log.previous_value)} →{' '}
          {auditValueText(row.log.new_value)}
          {row.log.reason ? ` • ${row.log.reason}` : ''} •{' '}
          {formatDateTime(row.log.created_at)}
        </p>
      ))}
    </section>
  )
}
