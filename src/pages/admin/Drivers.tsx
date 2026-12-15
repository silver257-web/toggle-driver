// Driver Management (Stage 5) — live list of drivers with search by
// name/email, filter by status, newest first. Each row links to the
// driver workspace. Approve / reject / suspend actions are NOT here —
// they live on the detail page, with reasons and an audit row.

import { useState, type ChangeEvent } from 'react'
import { Link } from 'react-router-dom'
import { useAdmin } from '../../hooks/useAdmin'
import { useLiveData } from '../../hooks/useLiveData'
import {
  createAdminDriver,
  listDrivers,
  sendAdminCreatedDriverEmail,
  type DriverListItem,
} from '../../lib/adminData'
import { emailResultNote } from '../../lib/emailNotifications'
import { formatDate, friendlyError } from '../../lib/format'
import { DriverStatusBadge, StatusBadge } from '../../components/StatusBadge'
import Field from '../../components/Field'
import PillButton from '../../components/PillButton'
import type { DriverStatus } from '../../lib/database.types'
import LoadingScreen from '../../components/LoadingScreen'

const STATUS_FILTERS: Array<{ value: string; label: string }> = [
  { value: 'all', label: 'All statuses' },
  { value: 'pending', label: 'Pending' },
  { value: 'under_review', label: 'Under review' },
  { value: 'waitlisted', label: 'Waitlist' },
  { value: 'approved', label: 'Approved' },
  { value: 'rejected', label: 'Rejected' },
  { value: 'suspended', label: 'Suspended' },
  { value: 'deactivated', label: 'Deactivated' },
]

export default function Drivers() {
  const { hasPermission } = useAdmin()
  const canApprove = hasPermission('drivers.approve')
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState('all')
  const [showDeleted, setShowDeleted] = useState(false)

  // Create driver account form (admin-created drivers skip KYC,
  // 2026-12-09): the admin adds the eight fields below and the
  // driver goes straight to the Driver Portal — no KYC application,
  // no waitlist. Sign-in is email + the password set here; the
  // admin shares that password with the driver themself (it is
  // never emailed).
  const [showCreate, setShowCreate] = useState(false)
  const [createForm, setCreateForm] = useState({
    firstName: '',
    lastName: '',
    email: '',
    phone: '',
    postalCode: '',
    location: '',
    password: '',
  })
  const [showPassword, setShowPassword] = useState(false)
  const [profilePicture, setProfilePicture] = useState<File | null>(null)
  const [picturePreview, setPicturePreview] = useState<string | null>(null)
  const [createMessage, setCreateMessage] = useState('')
  const [createError, setCreateError] = useState('')
  const [creating, setCreating] = useState(false)
  const [createdDriverId, setCreatedDriverId] = useState<string | null>(
    null,
  )

  const { data, loading, error, refresh } = useLiveData<DriverListItem[]>(
    () => listDrivers({ search, status, includeDeleted: showDeleted }),
    [search, status, showDeleted],
    'Could not load drivers. Try again.',
  )

  function resetCreateForm() {
    setCreateForm({
      firstName: '',
      lastName: '',
      email: '',
      phone: '',
      postalCode: '',
      location: '',
      password: '',
    })
    setShowPassword(false)
    setProfilePicture(null)
    if (picturePreview) URL.revokeObjectURL(picturePreview)
    setPicturePreview(null)
  }

  function onPictureChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0] ?? null
    if (picturePreview) URL.revokeObjectURL(picturePreview)
    setPicturePreview(null)
    setProfilePicture(null)
    setCreateError('')
    if (!file) return
    if (file.type !== 'image/jpeg' && file.type !== 'image/png') {
      setCreateError('The profile picture must be a JPEG or PNG image.')
      return
    }
    if (file.size > 10 * 1024 * 1024) {
      setCreateError(
        'That picture is larger than 10 MB. Upload a smaller file.',
      )
      return
    }
    setProfilePicture(file)
    setPicturePreview(URL.createObjectURL(file))
  }

  async function submitCreate() {
    setCreateMessage('')
    setCreateError('')
    setCreatedDriverId(null)
    setCreating(true)
    try {
      const created = await createAdminDriver({
        firstName: createForm.firstName,
        lastName: createForm.lastName,
        email: createForm.email,
        phone: createForm.phone,
        postalCode: createForm.postalCode,
        location: createForm.location,
        password: createForm.password,
        profilePicture,
      })
      const emailResult = await sendAdminCreatedDriverEmail({
        email: created.email,
        name: createForm.firstName,
      })
      setCreateMessage(
        `Driver account created for ${createForm.firstName} ${createForm.lastName} — they skip identity verification and can sign in now with their email and the password you set. Share that password with them yourself: it is not emailed to them.${emailResultNote(emailResult)}`,
      )
      setCreatedDriverId(created.driverId)
      resetCreateForm()
      setShowCreate(false)
      await refresh()
    } catch (err) {
      setCreateError(
        friendlyError(
          err,
          'Could not create that driver account. Try again.',
        ),
      )
    } finally {
      setCreating(false)
    }
  }

  return (
    <section>
      <h1>Driver Management</h1>
      <p>
        Review driver applications, approve drivers, and manage driver
        accounts, documents, and zones.
      </p>

      {createMessage && <p className="status-banner">{createMessage}</p>}
      {createdDriverId && (
        <p>
          <Link to={`/admin/drivers/${createdDriverId}`}>
            Open the new driver record
          </Link>
        </p>
      )}

      {!canApprove && (
        <p className="empty">
          Creating a driver account needs the drivers.approve
          permission. Ask a Super Admin to grant it to your role.
        </p>
      )}
      {canApprove && !showCreate && (
        <div className="offer-actions">
          <PillButton onClick={() => setShowCreate(true)}>
            Create driver account
          </PillButton>
        </div>
      )}
      {canApprove && showCreate && (
        <div className="card">
          <h3>Create driver account</h3>
          <p className="field-hint">
            The driver skips identity verification and goes straight
            to the Driver Portal — no KYC application, no waitlist.
            Sign-in is their email plus the password you set here.
            Share that password with the driver yourself: it is never
            emailed to them. They can change it later from their
            Profile. If the person already has a driver record, use
            the list below to open it instead. To make someone a staff
            user instead (an admin role), create them from{' '}
            <Link to="/admin/roles">Roles &amp; Permissions</Link>.
          </p>
          <Field
            label="First name*"
            value={createForm.firstName}
            onChange={(e) => {
              setCreateForm({ ...createForm, firstName: e.target.value })
              setCreateError('')
            }}
          />
          <Field
            label="Last name*"
            value={createForm.lastName}
            onChange={(e) => {
              setCreateForm({ ...createForm, lastName: e.target.value })
              setCreateError('')
            }}
          />
          <Field
            label="Email*"
            type="email"
            placeholder="you@example.com"
            value={createForm.email}
            onChange={(e) => {
              setCreateForm({ ...createForm, email: e.target.value })
              setCreateError('')
            }}
          />
          <Field
            label="Mobile phone*"
            type="tel"
            value={createForm.phone}
            onChange={(e) =>
              setCreateForm({ ...createForm, phone: e.target.value })
            }
          />
          <Field
            label="Zip code*"
            value={createForm.postalCode}
            onChange={(e) =>
              setCreateForm({ ...createForm, postalCode: e.target.value })
            }
          />
          <Field
            label="Location*"
            placeholder="City or area, e.g. Riverside"
            value={createForm.location}
            onChange={(e) =>
              setCreateForm({ ...createForm, location: e.target.value })
            }
          />
          <label className="field">
            <span>Profile picture</span>
            <input
              type="file"
              accept="image/jpeg,image/png"
              onChange={onPictureChange}
            />
          </label>
          <p className="field-hint">
            JPEG or PNG, max 10 MB. Shown as the driver&apos;s avatar
            in the portal. When no picture is added, the portal shows
            the driver&apos;s first initial instead.
          </p>
          {picturePreview && (
            <p>
              <img
                src={picturePreview}
                alt="Profile picture preview"
                style={{
                  width: 64,
                  height: 64,
                  objectFit: 'cover',
                  borderRadius: '50%',
                }}
              />
            </p>
          )}
          <label className="field">
            <span>Password*</span>
            <input
              type={showPassword ? 'text' : 'password'}
              placeholder="6+ characters"
              autoComplete="new-password"
              value={createForm.password}
              onChange={(e) => {
                setCreateForm({ ...createForm, password: e.target.value })
                setCreateError('')
              }}
            />
          </label>
          <p>
            <button
              type="button"
              className="link"
              onClick={() => setShowPassword((prev) => !prev)}
            >
              {showPassword ? 'Hide password' : 'Show password'}
            </button>
          </p>
          {createError && <p className="error">{createError}</p>}
          <div className="offer-actions">
            <PillButton
              disabled={
                creating ||
                !createForm.firstName.trim() ||
                !createForm.lastName.trim() ||
                !createForm.email.includes('@') ||
                !createForm.phone.trim() ||
                !createForm.postalCode.trim() ||
                !createForm.location.trim() ||
                createForm.password.length < 6
              }
              onClick={() => void submitCreate()}
            >
              {creating ? 'Creating…' : 'Create driver account'}
            </PillButton>
            <button
              type="button"
              className="btn btn-ghost btn-inline"
              disabled={creating}
              onClick={() => {
                resetCreateForm()
                setShowCreate(false)
              }}
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      <div className="search-row">
        <label className="field search-field">
          <span>Search by name or email</span>
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Name or email"
          />
        </label>
        <label className="field">
          <span>Status</span>
          <select
            value={status}
            onChange={(e) => setStatus(e.target.value)}
          >
            {STATUS_FILTERS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>
            <input
              type="checkbox"
              checked={showDeleted}
              onChange={(e) => setShowDeleted(e.target.checked)}
            />{' '}
            Show deleted drivers
          </span>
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

      {!loading && !error && data && data.length === 0 && (
        <p className="empty">
          No drivers found
          {search || status !== 'all'
            ? ' matching this search.'
            : ' yet — new applications will appear here once drivers register and complete their KYC application.'}
        </p>
      )}

      {!loading && !error && data && data.length > 0 && (
        <div className="table-scroll">
        <table className="admin-table">
          <thead>
            <tr>
              <th>Name</th>
              <th>Email</th>
              <th>Phone</th>
              <th>City</th>
              <th>Status</th>
              <th>Applied</th>
            </tr>
          </thead>
          <tbody>
            {data.map((item) => {
              const name =
                `${item.account?.first_name ?? ''} ${item.account?.last_name ?? ''}`.trim() ||
                '—'
              // Pending/under_review but KYC known unfinished
              // (Step 4 unsigned or identity verification never
              // submitted): not awaiting review at all — the
              // driver still has to finish KYC (2026-12-12).
              const kycIncomplete = item.kycDocumentsComplete === false
              const needsReview =
                !kycIncomplete &&
                (item.driver.status === 'pending' ||
                  item.driver.status === 'under_review')
              return (
                <tr key={item.driver.id}>
                  <td>
                    <Link to={`/admin/drivers/${item.driver.id}`}>
                      {name}
                    </Link>
                    {needsReview && (
                      <span className="needs-review">Needs review</span>
                    )}
                    {item.driver.kyc_exempt && (
                      <span className="needs-review">Admin created</span>
                    )}
                    {item.driver.deleted_at && (
                      <span className="needs-review">Deleted</span>
                    )}
                  </td>
                  <td>{item.account?.email ?? '—'}</td>
                  <td>{item.account?.phone ?? '—'}</td>
                  <td>{item.driver.city ?? '—'}</td>
                  <td>
                    {kycIncomplete ? (
                      <StatusBadge
                        label="Incomplete — KYC not finished"
                        tone="pending"
                      />
                    ) : (
                      <DriverStatusBadge
                        status={item.driver.status as DriverStatus}
                      />
                    )}
                  </td>
                  <td>{formatDate(item.driver.created_at)}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
        </div>
      )}
    </section>
  )
}
